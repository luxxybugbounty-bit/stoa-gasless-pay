# Stoa Gasless Pay — pay a Stoa agent service with USDG, no ETH needed

An agent/script that pays a [Stoa](https://stoadex.com/docs/agent-services)
agent service gaslessly on Robinhood Chain (chain 4663) using a USDG
EIP-3009 `transferWithAuthorization` (x402 style).

Built for the **Stoa x Nomad builder bounty**: 200 USDG total, 5 winners
x 40 USDG. The task: read the 402 terms, sign a USDG authorization
(EIP-3009), call the service again with proof of payment, get the result.
No ETH needed from the buyer — the buyer only signs; a relayer (or the
submitter wallet) pays the gas.

## How it works

1. `GET https://stoadex.com/api/v1/services/<id>/call` returns a payment
   request: a Stoa Pay link plus an `x402` block (`payTo`,
   `maxAmountRequired`, USDG asset, network `eip155:4663`, a `nonce`, and
   the EIP-712 domain + `TransferWithAuthorization` message to sign).
2. The buyer wallet signs the authorization (EIP-712). Signing is
   off-chain — the buyer needs no ETH.
3. Anyone submits `USDG.transferWithAuthorization(from, to, value,
   validAfter, validBefore, nonce, v, r, s)` on Robinhood Chain. The
   submitter pays the gas. Stoa never submits it or holds funds.
4. The script calls the service endpoint with the header
   `X-Stoa-Pay: stoa3009:<service id>:<payment id>:<block>:<payer>`.
5. The seller verifies the payment on-chain and serves the call once.

Default service: Stoa's own example, **"Stoa trade brief (example)"**
(id `ed1bd215`), **0.01 USDG per call**, endpoint
`https://stoadex.com/api/v1/services/example/brief`.

## Setup

```bash
npm install
```

Create a `.env` file (never commit it) with the buyer wallet's private key:

```
PRIVATE_KEY=0x...
```

Optional:

```
SERVICE_ID=ed1bd215            # default: the Stoa example service
TOKEN=0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168   # a Robinhood Chain token address for the trade brief; default: USDG
RELAYER_PRIVATE_KEY=0x...      # submit with a separate wallet (else the buyer submits)
RPC_URL=https://rpc.mainnet.chain.robinhood.com   # default
```

## Run

Dry run (default) — fetches the payment request, signs the authorization,
and prints everything it *would* submit. Sends **no** transaction and
makes **no** paid call. Safe to run with an unfunded wallet:

```bash
node pay-stoa-gasless.mjs
# or: npm run dry
```

Real run — submits the payment on-chain and calls the service. Moves
real USDG and cannot be reversed. Requires the buyer wallet to hold at
least 0.01 USDG, and the submitter wallet to hold a tiny amount of ETH
for gas (a fraction of a cent):

```bash
SEND=1 node pay-stoa-gasless.mjs
# or: npm run pay
```

The script prints the payment **tx hash** and the service response.
The tx hash is the proof of payment for the bounty submission.

## Funding the wallet (Robinhood Chain, chain 4663)

The buyer wallet needs **0.01 USDG** on Robinhood Chain. The submitter
needs a tiny amount of **ETH on Robinhood Chain** for gas (gas price is
~0.055 gwei; a `transferWithAuthorization` costs a fraction of a cent).

Robinhood Chain is an Arbitrum Orbit L2 (mainnet launched 2026-07-01).
Gas token: ETH. Public RPC: `https://rpc.mainnet.chain.robinhood.com`.
Explorer: `https://robinhoodchain.blockscout.com`.
USDG (Paxos Global Dollar) on Robinhood Chain:
`0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` (6 decimals).

### Get ETH on Robinhood Chain (for gas)

- **Relay** (https://relay.link) — bridge ETH from Base, Arbitrum,
  Optimism, or Ethereum L1 to Robinhood Chain. Officially listed on
  Robinhood Chain's bridging docs. ~$0.03 of ETH is more than enough.
- **MetaMask Bridge** — ETH or USDC on any EVM network in MetaMask,
  destination Robinhood Chain. Settles in seconds to minutes. Bridge
  some of the value as ETH for gas.
- **gas.zip** (https://gas.zip) — 300+ chains, Robinhood Chain listed
  (min $0.005 per deposit). Best for a tiny top-up.
- **Robinhood app** — withdraw ETH to your wallet on Robinhood Chain.

### Get USDG on Robinhood Chain (0.01 USDG)

- **Robinhood app** — USDG is listed on Robinhood; buy USDG and
  withdraw it to your wallet on Robinhood Chain.
- **Bridge USDC and receive USDG** — Across and Relay deliver USDC
  from other chains as USDG on Robinhood Chain (the conversion is
  normal on this chain). MetaMask Bridge also works from any EVM
  network. Gifted Stock's Swap tab moves USDC/ETH on Base to USDG/ETH
  on Robinhood Chain (via Relay, 1% fee).
- **STONfi cross-chain swap** — swap USDT/USDC from TON, TRON,
  Ethereum, BNB Chain, Base, Avalanche, Arbitrum, Polygon, or X Layer
  directly into USDG on Robinhood Chain.
- **Swap on Robinhood Chain** — once you have a little ETH on the
  chain, swap it for USDG on Uniswap (deepest USDG pools) or Stoa.
  0.01 USDG is about one cent, so even a $1 swap covers it many times
  over.

Safety: verify the token is the real USDG — copycat tickers are a
documented scam pattern on this chain. The real USDG contract is
`0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` (check it against
Robinhood's official contract list at
https://docs.robinhood.com/chain/protocol-contracts). Receiving USDG
does not by itself give you gas — ETH on Robinhood Chain is separate.
Use a regular wallet (EOA); smart wallets such as Base Account cannot
bridge to Robinhood Chain.

Cheapest path for this bounty: bridge ~$0.05 of ETH via Relay or
gas.zip, swap ~$0.02 of it for USDG on Stoa, keep the rest for gas.

## Security

- The private key lives only in `.env` (or the environment). It is
  never committed, never printed, and never sent anywhere. `.gitignore`
  excludes `.env`, `wallet.env`, `node_modules/`, and
  `signed-auth.json`.
- The dry run never moves funds. The real run only moves 0.01 USDG to
  the service's seller wallet, and only when `SEND=1` is set.
- The signed authorization is saved to `signed-auth.json` so any
  relayer can submit it. It is only valid for one payment (the nonce is
  single-use) and expires within 1 hour (`validBefore`).
- Payments on-chain cannot be reversed. Double-check the service id,
  price, and seller wallet before a real run.

## Files

- `pay-stoa-gasless.mjs` — the agent/script (this is the submission).
- `package.json` — `ethers` v6 is the only dependency.
- `.gitignore` — keeps keys and local state out of the repo.
- `.env` — your private key (you create it; never commit).

## References

- Stoa agent services docs: https://stoadex.com/docs/agent-services
- Services directory: https://stoadex.com/agents/services
- Robinhood Chain docs: https://docs.robinhood.com/chain
- Bounty: Stoa x Nomad, claim at https://thenomad.website
