// Create the Morse publication + receipts collection for JANUS Walrus receipts.
//
// DO NOT RUN without a funded Sui testnet key. It needs:
//   MORSE_PRIVATE_KEY  a suiprivkey1... Bech32 string for a Sui testnet
//                      wallet holding SUI (gas) and WAL (Walrus storage).
//                      Get testnet SUI at https://faucet.sui.io and swap
//                      SUI for WAL at https://stake-wal.wal.app
//   The key is read from the environment only. It is never printed, never
//   written to a file, and never committed.
//
// Run:  MORSE_PRIVATE_KEY="suiprivkey1..." bun run scripts/morse-setup.ts
//   or: MORSE_PRIVATE_KEY="suiprivkey1..." npx tsx scripts/morse-setup.ts
//
// It prints the publicationId, ownerCapId and publisherCapId. Save those
// as server environment variables (Vercel Production, or ignored
// .env.server locally):
//   MORSE_PUBLICATION_ID=<publicationId>
//   MORSE_PUBLISHER_CAP_ID=<publisherCapId>
// Keep the ownerCapId somewhere safe and private; it governs the
// publication. The publisherCapId is server-only too, it authorises writes.
//
// Adapted from https://docs.morsecms.xyz/quick-start-sdk.html
// (@arcadiasystems/morse-sdk 0.11.0, Sui testnet).

import { SuiGrpcClient } from '@mysten/sui/grpc'
import {
  KeypairAdapter,
  createCollection,
  createPublication,
  morseConfig,
} from '@arcadiasystems/morse-sdk'

const privateKey = process.env.MORSE_PRIVATE_KEY
if (!privateKey) throw new Error('Set MORSE_PRIVATE_KEY to a suiprivkey1... Bech32 string.')
if (!privateKey.startsWith('suiprivkey1')) {
  throw new Error('MORSE_PRIVATE_KEY must be a suiprivkey1... Bech32 string.')
}

async function main(): Promise<void> {
  if (!privateKey) throw new Error('Set MORSE_PRIVATE_KEY to a suiprivkey1... Bech32 string.')
  const config = morseConfig({ network: 'testnet' })
  const client = new SuiGrpcClient({ network: 'testnet', baseUrl: config.rpcUrl })
  const adapter = KeypairAdapter.fromSecretKey(privateKey, client)

  const slug = `janus-receipts-${Date.now()}`
  const pub = await createPublication(adapter, config, {
    name: 'JANUS Receipts',
    slug, // slugs are globally unique on-chain; the timestamp keeps this collision-free
  })
  console.log('Publication:', pub.publicationId)
  console.log('OwnerCap (keep private):', pub.ownerCapId)
  console.log('PublisherCap (server-only env):', pub.publisherCapId)

  await createCollection(adapter, config, {
    publicationId: pub.publicationId,
    publisherCapId: pub.publisherCapId,
    name: 'receipts',
    storageMode: 'blob',
  })
  console.log('Collection created: receipts')
  console.log('')
  console.log('Set these as server environment variables:')
  console.log('MORSE_PUBLICATION_ID=' + pub.publicationId)
  console.log('MORSE_PUBLISHER_CAP_ID=' + pub.publisherCapId)
  console.log('MORSE_COLLECTION_NAME=receipts')
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
