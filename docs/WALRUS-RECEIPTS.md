# Walrus receipts for shared purchases

When a shared purchase moves USDC on **Arc**, JANUS can publish a JSON
receipt to **Walrus through Morse** and show the Walrus link next to the
Arc transaction. Money on Arc, proof on Walrus.

Two networks, matched by the purchase chain:

| Purchase chain | JanusPurchase | Receipt stored on | Morse env |
| --- | --- | --- | --- |
| Arc Testnet 5042002 | `0xbcae6c22c0c3c2509f920613a4900065bfe00442` | Walrus Testnet | `MORSE_*` |
| Arc Mainnet 5042 | `0x0523d830dd2c8767678f35b774ce2decf4faf2a5` | Walrus Mainnet | `MORSE_MAINNET_*` |

Status, honestly:

- **Testnet is live and proven.** Purchase "walrus test"
  (`0x5fa248ffc63d62f62d17804a3f1ef13d624e593649f0917b8acf096fc12d4426`,
  0.2 USDC) was created, funded and released on Arc Testnet on
  2026-12-09, and both receipts are on Walrus Testnet: funded blob
  `dh6Ta8iqJoYhXuhDjQejcu3jb1qOLARW46rsDAGsKFg` (Morse entry 3),
  released blob `Z4RL_noSdJtwVe5sEKcfXSgLX83JjX96P4dPaw-QPZI` (entry 2).
  The code is merged to `main` and live at https://januswallet.xyz.
- **Mainnet publication exists, first mainnet receipt is pending.** The
  Morse mainnet publication `JANUS Receipts`, slug
  `janus-receipts-1797088403587`, publication ID
  `0xc41a8bfe031f4956232708b42286a5c6cf7986e8f9c1510f89404a57a7419c95`,
  collection `receipts` (blob mode), was created on Sui Mainnet on
  2026-12-12. Publishing a mainnet receipt still needs the
  `MORSE_MAINNET_*` server env vars set and a real Arc Mainnet purchase.
  No mainnet receipt has been published yet.

## How it works

```
Arc (Testnet 5042002 or Mainnet 5042)      Sui + Walrus (matching network)
  JanusPurchase create / contribute / release
        │  tx hash + purchaseId + chainId
        ▼
  POST /api/receipts  (Privy JWT, same auth as /api/purchases)
        │  1. (chainId, contract) must be a supported pair
        │  2. caller can see the purchase (organizer or invitee)
        │  3. existing (purchaseId, event) receipt returned, no duplicate
        │  4. Arc event verified on chain: getPurchase state plus the
        │     JanusPurchase event (Contributed logs for funded/contributed,
        │     the supplied tx receipt for the other events)
        │  5. receipt JSON published to Walrus via Morse, read back
        │     byte-for-byte before it is recorded
        │  6. record saved in Supabase walrus_receipts
        ▼
  Walrus receipt card in the purchase view:
  Morse entryId, blobId, Walrus link, publicationId, Sui tx link
```

The (chainId, contract) pair check is what keeps the networks apart: a
mainnet chainId with the testnet contract, or the reverse, is rejected
with 400. The Sui keys are server-only; the browser never sees them.

Events: `created`, `contributed`, `funded`, `released`, `cancelled`,
`expired`. Each is a separate receipt, keyed by (purchaseId, event).
`funded` is verified from the Contributed chain logs and accepts status
Funded (1) or Released (2) with full funding, so a funded receipt can
still be published after release; `released` requires the `Released`
event and status Released (2). The receipt JSON records the real
contribution tx hash found in the logs, the network (`arc-testnet` or
`arc-mainnet`), chainId, contract, amounts, organizer, recipient,
deadlines and Arc tx hashes.

## Files

| File | What it does |
| --- | --- |
| `server/morse.ts` | Morse SDK client, one publisher per network (`testnet` from `MORSE_*`, `mainnet` from `MORSE_MAINNET_*`). `createMorsePublisher`, `publish`, `read`, `walrusUrlFor`. Returns null for a network whose env is missing, so the API still starts. |
| `server/receipts.ts` | Receipt JSON builder, Supabase `walrus_receipts` store, `publishReceipt` (idempotent, routes to the matching network publisher), `GET/POST /api/receipts` handler. |
| `server/app.ts` | Wires the receipts store, both Morse publishers and on-chain event verification (`verifyReceiptEvent`) into `createJanusApiHandler`. Testnet reads use `https://rpc.testnet.arc.io`, mainnet reads use `https://rpc.mainnet.arc.io`. No change to `JanusPurchase.sol` or to the existing purchase routes. |
| `api/index.ts`, `server/index.ts` | Use `createJanusApiHandler` instead of `createJanusHandler`. |
| `src/lib/receipts.ts` | Browser client: `getReceipts`, `publishReceipt`, Walrus/Sui explorer URLs per network. |
| `src/components/WalrusReceiptCard.tsx` | Receipt card: entryId, blobId, Walrus link ("Verify on Walrus"), publicationId, Sui tx link. Works for testnet and mainnet purchases; honest empty state when no receipt exists. |
| `src/components/SharedPurchase.tsx` | Renders the card in the open-purchase view and publishes the `funded` / `released` receipt after a confirmed action. |
| `src/components/PurchaseActivity.tsx` | Renders the card (read-only) under each purchase. |
| `scripts/morse-setup.ts` | Creates the Morse publication + `receipts` collection. |
| `supabase/migrations/202612090001_walrus_receipts.sql` | `walrus_receipts` table, unique (purchase_id, event), service-role only. |
| `docs/WALRUS-RECEIPTS.md` | This file. |
| `samples/receipt-funded.json`, `samples/receipt-released.json` | Shape examples of a funded and a released receipt (`sample: true`, placeholder tx hashes). Not published receipts. |
| `samples/receipt-schema.json` | JSON Schema for the receipt. |

## Setup

### 1. Sui wallet (Morse / Walrus side), per network

The server wallet for each network needs SUI for gas and WAL for Walrus
storage fees. Publishing fails without WAL.

- Testnet: fund from https://faucet.sui.io, then swap some SUI for WAL
  at https://stake-wal.wal.app (the SUI to WAL exchange exists only on
  testnet).
- Mainnet: real SUI and real WAL. There is no exchange and no free
  public publisher on mainnet; buy WAL on a DEX or exchange and send it
  to the server wallet. Uploads are direct and paid in WAL.

### 2. Create the Morse publication + collection

```bash
MORSE_PRIVATE_KEY="suiprivkey1..." bun run scripts/morse-setup.ts
```

It creates publication `JANUS Receipts` (slug
`janus-receipts-<timestamp>`, slugs are globally unique) and collection
`receipts` (storageMode `blob`), then prints the IDs. Save them as
server environment variables. The key itself is never printed. Run it
once per network with that network's key.

### 3. Environment variables (server only, never `VITE_`)

```bash
# .env.server locally (ignored); Vercel for the deployed API.
# Arc Testnet purchases -> Walrus Testnet
MORSE_PRIVATE_KEY="suiprivkey1..."   # Sui testnet key, server only
MORSE_PUBLICATION_ID=0x...
MORSE_PUBLISHER_CAP_ID=0x...
MORSE_COLLECTION_NAME=receipts       # optional, default receipts
MORSE_WALRUS_EPOCHS=3                # optional, default 3
# Arc Mainnet purchases -> Walrus Mainnet
MORSE_MAINNET_PRIVATE_KEY="suiprivkey1..."   # Sui mainnet key, server only
MORSE_MAINNET_PUBLICATION_ID=0x...
MORSE_MAINNET_PUBLISHER_CAP_ID=0x...
MORSE_MAINNET_COLLECTION_NAME=receipts       # optional, default receipts
MORSE_MAINNET_WALRUS_EPOCHS=3                # optional, default 3
```

Either set can be missing: receipts for that network then answer 503
with a setup message, and everything else keeps working.

SDK deps (already in `package.json`): `@arcadiasystems/morse-sdk@~0.11.0`,
`@mysten/sui@2.38.0`, `@mysten/walrus@1.2.37`, `@mysten/seal@1.5.2`.

### 4. Supabase migration

Apply `supabase/migrations/202612090001_walrus_receipts.sql` in the
Supabase SQL editor for the same project the JANUS API uses. Without it
the receipts route answers 503 "Receipt storage is unavailable." The
same table serves both networks; a receipt's network is in its
`receipt_json` (`network`, `chainId`) and its `walrus_url`.

## Demo

### Arc Testnet (proven live)

1. Fund an Arc testnet wallet with testnet USDC from the Circle faucet
   (https://faucet.circle.com, Arc Testnet, 20 test USDC per 2 hours).
   Gas on Arc Testnet is also USDC.
2. Sign in to JANUS. The testnet purchase screen opens with the
   `?test-contract=janus-purchase` link on a Vercel preview host (or in
   local dev); mainnet is the default everywhere else. An existing
   testnet purchase also opens directly through the hash route,
   `https://januswallet.xyz/#purchase=5042002:<purchaseId>`.
3. The organizer wallet must be verified to the signed-in JANUS profile
   (Settings, Profile, Verify connected wallet, on Arc Mainnet) or the
   purchase save is refused. Participants are verified JANUS usernames
   other than the organizer's own.
4. Create a shared purchase, target 0.2 USDC, funding deadline about
   1 hour ahead, release deadline after that. Contribute the full
   amount; the purchase becomes Funded.
5. In the purchase view, press **Publish funded receipt**. The API
   verifies the contribution on Arc Testnet, publishes the receipt JSON
   to Walrus Testnet through Morse, reads it back, and saves the record.
6. As organizer, release before the release deadline, then press
   **Publish released receipt**.
7. Verify, with no app code involved:
   - Arc: the create / contribute / release transactions on
     https://explorer.testnet.arc.io.
   - Walrus: the card's Walrus link
     (`https://aggregator.walrus-testnet.walrus.space/v1/blobs/<blobId>`);
     the JSON must match the Arc state.
   - Repeat a publish: it returns the existing receipt
     (`created: false`), not a second Walrus entry.

### Arc Mainnet (proven live)

Same flow with real USDC: create the purchase in the normal Purchase
screen (mainnet is the default), contribute, publish the funded
receipt, release, publish the released receipt. Receipts land in the
mainnet publication above and verify at
`https://aggregator.walrus-mainnet.walrus.space/v1/blobs/<blobId>`.
This needs the `MORSE_MAINNET_*` env vars set on the server first, and
the server wallet funded with SUI and WAL. Amounts are real and
irreversible once released, so demo with a small target.

Proven live on 2026-12-12 with a real 0.2 USDC purchase,
"walrus mainnet"
(`0xf2408959469884176a78f078cc530a3b11b79b94922c183f599b3954e006d38b`),
created, funded and released on Arc Mainnet:

- Create:
  `0x982edbc5eebc24ceb859a30c4bd0fc0b63edb6db5f0243e562569a9ee9b59db3`
- Contribute:
  `0x2d7f54363d4fd4d405609cb71bc7af45b951c517f2d57f7eef52ec4b9f38b286`
- Release:
  `0xa6ed603f460a2aea96a8a6c13b3204c400e1a29ce19dd12998c7e54cdb8d2f61`
- Funded receipt, Morse entry 0, blob
  `36IDI73vMYPHD7guwZwEVoJ99zuZ__KpBPXCdoASPJ8`:
  https://aggregator.walrus-mainnet.walrus.space/v1/blobs/36IDI73vMYPHD7guwZwEVoJ99zuZ__KpBPXCdoASPJ8
- Released receipt, Morse entry 1, blob
  `z-M-owHjyXkZ_Lspl08n2XEU9fUp24WJbGc5ZBv0YY0`:
  https://aggregator.walrus-mainnet.walrus.space/v1/blobs/z-M-owHjyXkZ_Lspl08n2XEU9fUp24WJbGc5ZBv0YY0

Demo video: https://youtu.be/6pYf7x870f8

## Verification commands

```bash
# Types + lint + tests (run from the repo root)
bun run typecheck
bun run lint
bun run test

# Read a receipt back from Walrus without the app
curl -s "https://aggregator.walrus-testnet.walrus.space/v1/blobs/<blobId>"
curl -s "https://aggregator.walrus-mainnet.walrus.space/v1/blobs/<blobId>"
```

## Known limits (honest)

- **Walrus and Sui testnets reset periodically.** Testnet receipts are
  not permanent storage. The receipt JSON records the Arc tx hashes, so
  the money trail can still be re-verified on Arc. Mainnet receipts do
  not have this problem, subject to the storage epochs paid for.
- **Direct Walrus upload fails from serverless.** Writing blob slivers
  straight to storage nodes fails from Vercel serverless (and some
  networks) with "Too many failures while writing blob to nodes", and
  mainnet has no public publisher fallback. The working route is
  Mysten's public upload relay
  (`https://upload-relay.mainnet.walrus.space`, testnet equivalent at
  `https://upload-relay.testnet.walrus.space`) via the Walrus client's
  `uploadRelay` config, for a small tip. The mainnet receipts above
  were published through the relay.
- **Morse publish can be slow.** A publish is a Sui transaction plus a
  Walrus upload; the client waits up to 120 seconds for it. A client
  timeout followed by a retry is safe: the (purchaseId, event) check
  returns the existing receipt. The one gap is a publish that succeeds
  on Walrus but fails before the Supabase save (for example a DB
  outage): the retry then publishes a second Walrus entry. The database
  record stays canonical, and the deterministic `receiptId` lets anyone
  dedupe.
- **Single server publisher per network.** The returned Morse entryId
  comes from a pre-flight simulation; it is reliable for one publisher,
  which is the server key. Concurrent publishers could shift it; we
  confirm by reading the entry back before returning.
- **No public publisher fallback on mainnet.** Testnet publishing falls
  back to Mysten's public testnet publisher when direct upload fails.
  Mainnet has no equivalent, so a direct-upload failure is reported and
  the publish can be retried.
- **Storage epochs.** Receipts are stored for `MORSE_WALRUS_EPOCHS` /
  `MORSE_MAINNET_WALRUS_EPOCHS` epochs (default 3). Longer retention
  costs more WAL and can be raised per network.
