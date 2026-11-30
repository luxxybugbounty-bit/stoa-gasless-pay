// pay-stoa-gasless.mjs — Pay a Stoa agent service gaslessly on Robinhood Chain.
//
// Flow (x402 / EIP-3009, see https://stoadex.com/docs/agent-services):
//   1. GET the payment request for one call of a listed service.
//   2. The buyer wallet signs a USDG TransferWithAuthorization (EIP-712).
//      Signing is off-chain: the buyer needs NO ETH for gas.
//   3. Anyone submits USDG.transferWithAuthorization(...) on Robinhood
//      Chain. The submitter pays the gas (a relayer, or this script's
//      submitter wallet). Stoa never submits it or holds funds.
//   4. Call the service with header X-Stoa-Pay: stoa3009:<service>:<pay id>:<block>:<payer>
//   5. The seller verifies the payment on-chain and serves the call once.
//
// SAFETY: by default this script is a DRY RUN. It fetches the payment
// request, signs the authorization, and prints everything it WOULD
// submit — but it sends NO transaction and makes NO paid call.
// Set SEND=1 to actually submit the payment and call the service.
// A real run moves real USDG and cannot be reversed.
//
// Usage:
//   PRIVATE_KEY=0x... node pay-stoa-gasless.mjs            # dry run (default)
//   PRIVATE_KEY=0x... SEND=1 node pay-stoa-gasless.mjs     # real run (pays 0.01 USDG)
//   # or put PRIVATE_KEY=0x... in a .env file (never commit it)
//   # optional: RELAYER_PRIVATE_KEY=0x... to submit with a separate wallet
//   # optional: SERVICE_ID=ed1bd215 (default: the Stoa example service)
//   # optional: TOKEN=0x... (a Robinhood Chain token address for the trade brief; default: USDG)

import { Wallet, JsonRpcProvider, Contract, formatUnits } from 'ethers';
import fs from 'node:fs';
import path from 'node:path';

// ---------- config ----------
const SERVICE_ID = process.env.SERVICE_ID || 'ed1bd215';
const TOKEN = process.env.TOKEN || '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168'; // default: USDG on Robinhood Chain
const STOA_API = process.env.STOA_API || 'https://stoadex.com/api/v1';
const RPC_URL = process.env.RPC_URL || 'https://rpc.mainnet.chain.robinhood.com';
const CHAIN_ID = 4663;
const SEND = process.env.SEND === '1';

// Minimal USDG (Global Dollar, EIP-3009) ABI — only what we need.
const USDG_ABI = [
  'function transferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce,uint8 v,bytes32 r,bytes32 s)',
  'function balanceOf(address account) view returns (uint256)',
  'function name() view returns (string)',
  'function decimals() view returns (uint8)',
];

// ---------- tiny .env loader (no extra dependency) ----------
function loadDotEnv() {
  for (const file of ['.env', '../wallet.env']) {
    const p = path.resolve(process.cwd(), file);
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.+?)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
    }
  }
}
loadDotEnv();

const PRIVATE_KEY = process.env.PRIVATE_KEY;
if (!PRIVATE_KEY) {
  console.error('Missing PRIVATE_KEY. Set it in the environment or in a .env file.');
  console.error('Example: PRIVATE_KEY=0x... node pay-stoa-gasless.mjs');
  process.exit(1);
}
const RELAYER_PRIVATE_KEY = process.env.RELAYER_PRIVATE_KEY || null;

// ---------- helpers ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const provider = new JsonRpcProvider(RPC_URL);
  const buyer = new Wallet(PRIVATE_KEY, provider);
  console.log('Buyer wallet:', buyer.address);
  console.log('Service:', SERVICE_ID);
  console.log('Mode:', SEND ? 'REAL (SEND=1) — will submit a real payment' : 'DRY RUN — nothing will be submitted');
  console.log('');

  // 1. Payment request
  const callUrl = `${STOA_API}/services/${SERVICE_ID}/call`;
  const callRes = await fetch(callUrl);
  if (!callRes.ok) throw new Error(`GET ${callUrl} failed: HTTP ${callRes.status}`);
  const call = await callRes.json();
  const x402 = call.x402;
  if (!x402) throw new Error('No x402 block in the /call response');
  const pay = call.pay;
  const service = call.service;
  // The example service is a trade brief: it needs ?token=<a Robinhood Chain token address>.
  const serviceUrlWithToken = () => {
    const u = new URL(service.endpoint);
    u.searchParams.set('token', TOKEN);
    return u.toString();
  };
  console.log('Service:', service.name, '| price:', service.price, 'USDG');
  console.log('Seller wallet:', x402.payTo);
  console.log('Payment id:', pay.id, '| block:', pay.block);
  console.log('USDG contract:', x402.asset);
  console.log('Amount (raw, 6 decimals):', x402.maxAmountRequired);
  console.log('');

  // 2. Build and sign the EIP-3009 authorization (EIP-712).
  //    Use the domain/message exactly as Stoa returned them.
  const domain = x402.sign.domain;
  const types = {
    TransferWithAuthorization: [
      { name: 'from', type: 'address' },
      { name: 'to', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'validAfter', type: 'uint256' },
      { name: 'validBefore', type: 'uint256' },
      { name: 'nonce', type: 'bytes32' },
    ],
  };
  const now = Math.floor(Date.now() / 1000);
  const message = {
    from: buyer.address,
    to: x402.payTo,
    value: BigInt(x402.maxAmountRequired),
    validAfter: 0n,
    // At most 1 hour ahead (x402.maxTimeoutSeconds = 3600).
    validBefore: BigInt(now + 3600),
    nonce: x402.nonce,
  };
  const signature = await buyer.signTypedData(domain, types, message);
  const sig = signature.slice(2);
  const r = '0x' + sig.slice(0, 64);
  const s = '0x' + sig.slice(64, 128);
  const v = parseInt(sig.slice(128, 130), 16);
  console.log('Signed TransferWithAuthorization (EIP-712):');
  console.log('  from:        ', message.from);
  console.log('  to:          ', message.to);
  console.log('  value:       ', message.value.toString(), `(${formatUnits(message.value, 6)} USDG)`);
  console.log('  validAfter:  ', message.validAfter.toString());
  console.log('  validBefore: ', message.validBefore.toString());
  console.log('  nonce:       ', message.nonce);
  console.log('  v:', v, '| r:', r, '| s:', s);
  console.log('');

  // The X-Stoa-Pay header for the EIP-3009 payment (template from x402.header).
  const stoaPayHeader = `stoa3009:${SERVICE_ID}:${pay.id}:${pay.block}:${buyer.address}`;
  console.log('X-Stoa-Pay header:', stoaPayHeader);
  console.log('');

  // Check the buyer USDG balance (read-only).
  const usdg = new Contract(x402.asset, USDG_ABI, provider);
  const balance = await usdg.balanceOf(buyer.address);
  console.log('Buyer USDG balance:', formatUnits(balance, 6), 'USDG');
  if (balance < message.value) {
    console.log(`Insufficient USDG: need ${formatUnits(message.value, 6)} USDG.`);
    console.log('Fund the buyer wallet on Robinhood Chain (chain 4663) and re-run.');
  }
  console.log('');

  if (!SEND) {
    // ---------- DRY RUN: stop here, print what WOULD happen ----------
    console.log('=== DRY RUN ===');
    console.log('Nothing was submitted. To pay for real, run with SEND=1');
    console.log('after funding the buyer wallet with 0.01 USDG.');
    console.log('');
    console.log('What SEND=1 would do:');
    console.log('  1. Submit USDG.transferWithAuthorization(');
    console.log(`       from=${message.from}, to=${message.to}, value=${message.value},`);
    console.log(`       validAfter=0, validBefore=${message.validBefore}, nonce=${message.nonce},`);
    console.log(`       v=${v}, r=${r}, s=${s})`);
    console.log('     on Robinhood Chain (chain 4663). The submitter pays the gas.');
    console.log(`  2. Call ${serviceUrlWithToken()}`);
    console.log(`     with header X-Stoa-Pay: ${stoaPayHeader}`);
    console.log('  3. Print the service response and the payment tx hash.');
    console.log('');
    // Save the signed authorization so any relayer can submit it later.
    const authOut = {
      chainId: CHAIN_ID,
      contract: x402.asset,
      from: message.from,
      to: message.to,
      value: message.value.toString(),
      validAfter: '0',
      validBefore: message.validBefore.toString(),
      nonce: message.nonce,
      v, r, s,
      stoaPayHeader,
      serviceEndpoint: service.endpoint,
      paymentId: pay.id,
      block: pay.block,
    };
    fs.writeFileSync('signed-auth.json', JSON.stringify(authOut, null, 2));
    console.log('Signed authorization saved to signed-auth.json (safe to share with a relayer).');
    return;
  }

  // ---------- REAL RUN (SEND=1) ----------
  if (balance < message.value) {
    throw new Error('Insufficient USDG balance for a real run. Aborting.');
  }

  // Choose the submitter: a separate relayer key if provided, else the buyer.
  // The submitter pays the gas (ETH on Robinhood Chain, ~0.055 gwei).
  const submitter = RELAYER_PRIVATE_KEY
    ? new Wallet(RELAYER_PRIVATE_KEY, provider)
    : buyer;
  console.log('Submitter wallet:', submitter.address);
  const ethBal = await provider.getBalance(submitter.address);
  console.log('Submitter ETH balance:', formatUnits(ethBal, 18), 'ETH');
  if (ethBal === 0n) {
    console.error('Submitter has 0 ETH for gas. Fund it with a tiny amount of ETH');
    console.error('on Robinhood Chain (a fraction of a cent via Relay or gas.zip),');
    console.error('or set RELAYER_PRIVATE_KEY to a funded relayer wallet.');
    console.error('The signed authorization was saved to signed-auth.json.');
    fs.writeFileSync('signed-auth.json', JSON.stringify({
      chainId: CHAIN_ID, contract: x402.asset,
      from: message.from, to: message.to, value: message.value.toString(),
      validAfter: '0', validBefore: message.validBefore.toString(),
      nonce: message.nonce, v, r, s, stoaPayHeader,
      serviceEndpoint: service.endpoint, paymentId: pay.id, block: pay.block,
    }, null, 2));
    process.exit(1);
  }

  console.log('Submitting USDG.transferWithAuthorization ...');
  const usdgSender = new Contract(x402.asset, USDG_ABI, submitter);
  const tx = await usdgSender.transferWithAuthorization(
    message.from, message.to, message.value,
    message.validAfter, message.validBefore, message.nonce, v, r, s,
  );
  console.log('Tx submitted:', tx.hash);
  console.log('Waiting for confirmation ...');
  const receipt = await tx.wait(1);
  console.log('Confirmed in block', receipt.blockNumber, '| status:', receipt.status);
  if (receipt.status !== 1) throw new Error('Payment transaction reverted on-chain.');
  console.log('');
  console.log('PAYMENT TX HASH:', tx.hash);
  console.log('Explorer: https://robinhoodchain.blockscout.com/tx/' + tx.hash);
  console.log('');

  // 4. Call the service with the payment proof.
  //    The example service is a trade brief: it needs ?token=<a Robinhood Chain token address>.
  const svcUrl = serviceUrlWithToken();
  console.log('Calling the service ...');
  console.log('Service URL:', svcUrl);
  const svcRes = await fetch(svcUrl, {
    headers: { 'X-Stoa-Pay': stoaPayHeader },
  });
  const svcText = await svcRes.text();
  console.log('Service HTTP status:', svcRes.status);
  console.log('Service response:');
  console.log(svcText);
  console.log('');
  console.log('Done. Payment tx hash:', tx.hash);
}

main().catch((err) => {
  console.error('Error:', err.message || err);
  process.exit(1);
});
