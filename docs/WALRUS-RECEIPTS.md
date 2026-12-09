# Walrus receipts for shared purchases

When a shared purchase moves USDC on **Arc Testnet**, JANUS can publish a
JSON receipt to **Walrus through Morse** and show the Walrus link next to
the Arc transaction. Money on Arc, proof on Walrus. That is the Arc +
Walrus Challenge entry, built on the Januswallet purchase flow that
already exists.

Status: code is on branch `walrus-receipts`. It has **not** been tested end
to end yet. No live receipt exists. See "What is not done yet" below.

## How it works

```
Arc Testnet (chain 5042002)                Sui Testnet + Walrus Testnet
  JanusPurchase 0xbcae…0442
  create / contribute / release
        │  tx hash + purchaseId
        ▼
  POST /api/receipts  (Privy JWT, same auth as /api/purchases)
        │  1. caller can see the purchase (organizer or invitee)
        │  2. existing (purchaseId, event) receipt returned, no duplicate
        │  3. Arc tx verified on chain: receipt success + matching
        │     JanusPurchase event + on-chain getPurchase state
        │  4. receipt JSON published to Walrus via Morse, read back
        │     byte-for-byte before it is recorded
        │  5. record saved in Supabase walrus_receipts
        ▼
  Walrus receipt card in the purchase view:
  Morse entryId, blobId, Walrus link, publicationId, Sui tx link
```

Receipts are testnet only. A mainnet purchase is rejected with 400.
The Sui key is server-only; the browser never sees it.

Events: `created`, `contributed`, `funded`, `released`, `cancelled`,
`expired`. Each is a separate receipt, keyed by (purchaseId, event).
`funded` requires on-chain status Funded (1); `released` requires the
`Released` event and status Released (2).

## Files

| File | What it does |
| --- | --- |
| `server/morse.ts` | Morse SDK client (testnet). `createMorsePublisher`, `publish`, `read`, `walrusUrlFor`. Returns null when Morse env is missing, so the API still starts. |
| `server/receipts.ts` | Receipt JSON builder, Supabase `walrus_receipts` store, `publishReceipt` (idempotent), `GET/POST /api/receipts` handler. |
| `server/app.ts` | Wires the receipts store + Morse publisher + on-chain event verification (`verifyReceiptEvent`, including release) into `createJanusApiHandler`. No change to `JanusPurchase.sol` or to the existing purchase routes. |
| `api/index.ts`, `server/index.ts` | Use `createJanusApiHandler` instead of `createJanusHandler`. |
| `src/lib/receipts.ts` | Browser client: `getReceipts`, `publishReceipt`, Walrus/Sui explorer URLs. |
| `src/components/WalrusReceiptCard.tsx` | Receipt card: entryId, blobId, Walrus link ("Verify on Walrus"), publicationId, Sui tx link. Honest empty state when no receipt exists; mainnet purchases show that receipts are testnet only. |
| `src/components/SharedPurchase.tsx` | Renders the card in the open-purchase view and publishes the `funded` / `released` receipt after a confirmed testnet action. |
| `src/components/PurchaseActivity.tsx` | Renders the card (read-only) under each testnet purchase. |
| `scripts/morse-setup.ts` | Creates the Morse publication + `receipts` collection. |
| `supabase/migrations/202612090001_walrus_receipts.sql` | `walrus_receipts` table, unique (purchase_id, event), service-role only. |
| `docs/WALRUS-RECEIPTS.md` | This file. |
| `samples/receipt-funded.json`, `samples/receipt-released.json` | Shape examples of a funded and a released receipt (`sample: true`, placeholder tx hashes). Not published receipts. |
| `samples/receipt-schema.json` | JSON Schema for the receipt. |

## Setup

### 1. Sui testnet wallet (Morse / Walrus side)

A Sui testnet burner already exists for this: address
`0x64b87f24326f842e0f3a0cfd0e1d518e5ab103f9f196ac8cfdfe93add5fcfdb0`.
Its key is only in `~/workspace/janus-walrus/sui-burner/burner.key`
(chmod 600, testnet only, shred after the test). It is **not funded yet**.

1. Fund it with testnet SUI: https://faucet.sui.io
2. Swap some SUI for WAL (Walrus storage fees): https://stake-wal.wal.app
3. Check it holds both before running setup; publishing fails with
   `Insufficient WAL balance` without WAL.

### 2. Create the Morse publication + collection

```bash
MORSE_PRIVATE_KEY="suiprivkey1..." bun run scripts/morse-setup.ts
```

It creates publication `JANUS Receipts` (slug
`janus-receipts-<timestamp>`, slugs are globally unique) and collection
`receipts` (storageMode `blob`), then prints the IDs. Save them as
server environment variables. The key itself is never printed.

### 3. Environment variables (server only, never `VITE_`)

```bash
# .env.server locally (ignored); Vercel Production for the deployed API.
MORSE_PRIVATE_KEY="suiprivkey1..."   # Sui testnet burner key, server only
MORSE_PUBLICATION_ID=0x...
MORSE_PUBLISHER_CAP_ID=0x...
MORSE_COLLECTION_NAME=receipts       # optional, default receipts
MORSE_WALRUS_EPOCHS=3                # optional, default 3
```

Also install the SDK deps (added to `package.json`):

```bash
bun add @arcadiasystems/morse-sdk@~0.11.0 @mysten/sui@2.38.0 @mysten/walrus@1.2.37 @mysten/seal@1.5.2
```

### 4. Supabase migration

Apply `supabase/migrations/202612090001_walrus_receipts.sql` in the
Supabase SQL editor for the same project the JANUS API uses. Without it
the receipts route answers 503 "Receipt storage is unavailable."

## Demo (Arc Testnet, exact steps)

1. Fund an Arc testnet wallet with testnet USDC from the Circle faucet
   (https://faucet.circle.com, Arc Testnet, 20 test USDC per 2 hours).
   Gas on Arc Testnet is also USDC.
2. Sign in to JANUS, open the testnet purchase screen
   (`network=testnet`, JanusPurchase
   `0xbcae6c22c0c3c2509f920613a4900065bfe00442`).
3. Create a shared purchase, target 0.2 USDC, funding deadline ~1 hour
   ahead, release deadline ~1 day ahead. Note the purchaseId from the
   `PurchaseCreated` event.
4. Contribute 0.2 USDC from a second wallet (or the same wallet if it is
   the only contributor; the contract allows one wallet to fund it all).
   Wait for the contribution to confirm; the purchase becomes Funded.
5. In the purchase view, press **Publish funded receipt**. The API
   verifies the contribution transaction on Arc Testnet, publishes the
   receipt JSON to Walrus through Morse, reads it back, and saves the
   record. The card shows the entryId, blobId and Walrus link.
6. As organizer, release the purchase before the release deadline.
   Press **Publish released receipt**.
7. Verify, with no app code involved:
   - Arc: open the create / contribute / release transactions on
     https://explorer.testnet.arc.io and check the JanusPurchase events.
   - Walrus: open the card's Walrus link
     (`https://aggregator.walrus-testnet.walrus.space/v1/blobs/<blobId>`)
     and check the JSON matches the Arc state (purchaseId, amounts,
     status, tx hashes).
   - Morse: `morse entry read <entryId>` in the publication/collection,
     or read the entry back through the SDK (`RpcPublicationReader`).
   - Repeat a publish: it must return the existing receipt
     (`created: false`), not a second Walrus entry.

## Verification commands

```bash
# Types + lint + tests for the new server code (run from the repo root)
bun run typecheck
bun run lint
bun run test

# Morse setup (needs a funded Sui testnet key; see Setup step 2)
MORSE_PRIVATE_KEY="suiprivkey1..." bun run scripts/morse-setup.ts

# Read a receipt back from Walrus without the app
curl -s "https://aggregator.walrus-testnet.walrus.space/v1/blobs/<blobId>"
```

## Known limits (honest)

- **Not tested end to end.** No live Morse publish, no live Arc testnet
  purchase + receipt, and no deployed run have happened yet. The SDK
  calls are verified against morse-sdk 0.11.0 types, not against a live
  publish.
- **Walrus testnet resets periodically.** Stored content and object IDs
  are lost on reset; do not treat a testnet receipt as permanent. The
  receipt JSON itself records the Arc tx hashes, so the money trail can
  still be re-verified on Arc.
- **Morse publish can be slow.** A publish is a Sui transaction plus a
  Walrus upload; it can take longer than a normal API call. The route
  returns only after the Walrus read-back succeeds. A client timeout
  followed by a retry is safe: the (purchaseId, event) check returns the
  existing receipt. The one gap is a publish that succeeds on Walrus
  but fails before the Supabase save (for example a DB outage): the
  retry then publishes a second Walrus entry. The database record stays
  canonical, and the deterministic `receiptId` lets a judge dedupe.
- **Single server publisher.** The returned Morse entryId comes from a
  pre-flight simulation; it is reliable for one publisher, which is
  this server key. Concurrent publishers could shift it; we confirm by
  reading the entry back before returning.
- **Vercel timeouts.** The local dev API has a 15s request timeout;
  Vercel serverless limits apply on deployment. If a publish times out
  in production, retry from the UI; do not re-submit the Arc transaction.
- **No mainnet receipts.** By design, for this challenge.

## What is not done yet

- [ ] Fund the Sui testnet burner with SUI + WAL
- [ ] Run `scripts/morse-setup.ts` and set the `MORSE_*` env vars in Vercel
- [ ] Apply the `walrus_receipts` Supabase migration
- [ ] Live end-to-end test on Arc Testnet: create, contribute, publish
      funded receipt, release, publish released receipt, read back from
      the Walrus aggregator
- [ ] Deploy the `walrus-receipts` branch (needs user approval; nothing
      here deploys itself)
- [ ] Submit the challenge form with the live demo links before
      Dec 10, 2026 15:00 WAT
