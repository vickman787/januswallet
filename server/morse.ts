// Walrus receipts through Morse — server-side only.
//
// Two networks, selected by the purchase chain:
//   Arc Testnet (5042002) -> Sui Testnet + Walrus Testnet, MORSE_* env
//   Arc Mainnet (5042)    -> Sui Mainnet + Walrus Mainnet, MORSE_MAINNET_* env
//
// The Sui private keys never reach the browser. They live in server-only
// environment variables (Vercel Production, or ignored .env.server locally)
// and are used here, on the server, through the Morse TypeScript SDK.
//
// Verified against @arcadiasystems/morse-sdk 0.11.0:
//   addEntryFromBytes returns { digest, gasUsedMist, entryId, revisionId,
//   blobObjectId, blobId }. The entryId comes from a pre-flight simulation;
//   with a single server publisher it is reliable in practice, and we
//   confirm it by reading the entry back with RpcPublicationReader before
//   returning success.
// Docs: https://docs.morsecms.xyz/quick-start-sdk.html

export type MorseNetwork = 'testnet' | 'mainnet'

export const WALRUS_AGGREGATORS: Record<MorseNetwork, string> = {
  testnet: 'https://aggregator.walrus-testnet.walrus.space',
  mainnet: 'https://aggregator.walrus-mainnet.walrus.space',
}
export const WALRUS_TESTNET_AGGREGATOR = WALRUS_AGGREGATORS.testnet
export const MORSE_NETWORK = 'testnet' as const
export const MORSE_COLLECTION_DEFAULT = 'receipts'
/**
 * Mysten's public Walrus testnet publisher. Morse ships no canonical
 * testnet publisher (consumers wire their own); this one answers from
 * environments where the direct storage-node fanout fails, e.g. this
 * sandbox, where DefaultWalrusWriteAdapter fails twice with
 * "Too many failures while writing blob to nodes" while the publisher
 * PUT returns 200. Override with MORSE_PUBLISHER_URL.
 * Mainnet has no free public publisher: mainnet receipts always use the
 * direct upload path, paid in WAL from the server wallet, unless
 * MORSE_MAINNET_PUBLISHER_URL points at a publisher we run ourselves.
 */
export const MORSE_TESTNET_PUBLISHER_URL = 'https://publisher.walrus-testnet.walrus.space'

export function walrusUrlFor(blobId: string, network: MorseNetwork = 'testnet'): string {
  return WALRUS_AGGREGATORS[network] + '/v1/blobs/' + blobId
}

export type MorsePublishResult = {
  publicationId: string
  collectionName: string
  entryId: number
  entryName: string
  blobId: string
  blobObjectId: string
  walrusUrl: string
  /** Sui digest of the combined certify_blob + add_entry transaction. */
  suiTx: string
}

export type MorseEnv = {
  network: MorseNetwork
  privateKey: string
  publicationId: string
  publisherCapId: string
  collectionName: string
  epochs: number
  /** Public-publisher fallback URL, or null for direct upload only. */
  publisherUrl: string | null
}

/**
 * Read the Morse env for one network. Testnet uses the original MORSE_*
 * variables; mainnet uses MORSE_MAINNET_*. Returns null when that
 * network is not configured, so the other network and the rest of the
 * API keep working. Throws only when a key is present but malformed.
 */
export function readMorseEnv(
  env: NodeJS.ProcessEnv = process.env,
  network: MorseNetwork = 'testnet',
): MorseEnv | null {
  const prefix = network === 'mainnet' ? 'MORSE_MAINNET_' : 'MORSE_'
  const privateKey = env[prefix + 'PRIVATE_KEY']?.trim()
  const publicationId = env[prefix + 'PUBLICATION_ID']?.trim()
  const publisherCapId = env[prefix + 'PUBLISHER_CAP_ID']?.trim()
  if (!privateKey || !publicationId || !publisherCapId) return null
  if (!privateKey.startsWith('suiprivkey1')) {
    throw new Error(prefix + 'PRIVATE_KEY must be a suiprivkey1... Bech32 string.')
  }
  const epochsRaw = env[prefix + 'WALRUS_EPOCHS']?.trim()
  const epochs = epochsRaw ? Number(epochsRaw) : 3
  if (!Number.isSafeInteger(epochs) || epochs < 1 || epochs > 53) {
    throw new Error(prefix + 'WALRUS_EPOCHS must be a whole number between 1 and 53.')
  }
  return {
    network,
    privateKey,
    publicationId,
    publisherCapId,
    collectionName: env[prefix + 'COLLECTION_NAME']?.trim() || MORSE_COLLECTION_DEFAULT,
    epochs,
    publisherUrl: env[prefix + 'PUBLISHER_URL']?.trim() ||
      (network === 'testnet' ? MORSE_TESTNET_PUBLISHER_URL : null),
  }
}

export interface MorsePublisher {
  env: MorseEnv
  publish(entryName: string, bytes: Uint8Array): Promise<MorsePublishResult>
  read(entryId: number): Promise<Uint8Array>
}

/**
 * Build a server-side Morse publisher for one network. Returns null when
 * that network is not configured, so the JANUS API still starts and other
 * routes still work; the receipts route then answers 503 with a clear
 * setup message. Throws only when the key is present but malformed.
 *
 * Dynamic imports keep the Morse SDK (and its Sui/Walrus peers) out of the
 * server bundle until a receipt is actually published.
 */
export async function createMorsePublisher(env: MorseEnv | null): Promise<MorsePublisher | null> {
  if (!env) return null
  // Copy into a local const: narrowing of the parameter does not survive
  // the awaits below, and the closures need a non-null config.
  const cfg: MorseEnv = env
  const sdk = await import('@arcadiasystems/morse-sdk')
  const { SuiGrpcClient } = await import('@mysten/sui/grpc')
  const { Ed25519Keypair } = await import('@mysten/sui/keypairs/ed25519')
  const publicationId = sdk.toPublicationId(cfg.publicationId)
  const publisherCapId = sdk.toPublisherCapId(cfg.publisherCapId)

  const config = sdk.morseConfig({ network: cfg.network })
  const client = new SuiGrpcClient({ network: cfg.network, baseUrl: config.rpcUrl })
  const keypair = Ed25519Keypair.fromSecretKey(cfg.privateKey)
  const adapter = sdk.KeypairAdapter.fromSecretKey(cfg.privateKey, client)
  const reader = sdk.RpcPublicationReader.fromMorseConfig(config, client)
  const walrusWriter = sdk.DefaultWalrusWriteAdapter.fromConfig(
    { network: cfg.network, suiClient: client },
    keypair,
  )
  const walrusReader = sdk.HttpAggregatorReadAdapter.fromMorseConfig(config, client)

  async function publish(entryName: string, bytes: Uint8Array): Promise<MorsePublishResult> {
    // Primary path: direct storage-node fanout, one combined transaction.
    // Fallback (testnet only, where a public publisher exists): public
    // publisher upload + addEntry. The direct path fails in environments
    // that block the node fanout (this sandbox: two consecutive "Too many
    // failures while writing blob to nodes", while the publisher PUT
    // answers 200). The fallback publishes the same bytes to the same
    // publication/collection; only the upload route differs. If the direct
    // path failed after certifying the blob, that blob is orphaned (no
    // entry references it); the fallback blob is the one recorded.
    // Mainnet has no public publisher, so a direct-path failure there is
    // reported as-is; retrying is safe because publishing is idempotent
    // per (purchase, event) at the API layer.
    let entry: { entryId: number; blobId: string; blobObjectId: string; digest: string }
    try {
      const direct = await sdk.addEntryFromBytes(adapter, config, {
        walrus: walrusWriter,
        publicationId,
        publisherCapId,
        collectionName: cfg.collectionName,
        name: entryName,
        bytes,
        contentType: 'application/json',
        upload: { epochs: cfg.epochs, deletable: true },
      })
      entry = { entryId: direct.entryId, blobId: direct.blobId, blobObjectId: direct.blobObjectId, digest: direct.digest }
    } catch (directError) {
      if (!cfg.publisherUrl) {
        throw new Error(
          `Morse publish failed on ${cfg.network} (direct upload, no publisher fallback configured): ${directError instanceof Error ? directError.message : directError}`,
        )
      }
      let upload: { blobId: string; blobObjectId: string }
      let added: { entryId: number; digest: string }
      try {
        const publisherWriter = sdk.HttpPublisherWriteAdapter.fromConfig({
          publisherUrl: cfg.publisherUrl,
          ownerAddress: sdk.toSuiAddress(keypair.getPublicKey().toSuiAddress()),
        })
        upload = await publisherWriter.uploadBlob(bytes, { epochs: cfg.epochs, deletable: true })
        added = await sdk.addEntry(adapter, config, {
          publicationId,
          publisherCapId,
          collectionName: cfg.collectionName,
          name: entryName,
          blobObjectId: sdk.toBlobObjectId(upload.blobObjectId),
          contentType: 'application/json',
        })
      } catch (fallbackError) {
        throw new Error(
          `Morse publish failed on both paths. Direct: ${directError instanceof Error ? directError.message : directError}. Publisher fallback: ${fallbackError instanceof Error ? fallbackError.message : fallbackError}`,
        )
      }
      entry = { entryId: added.entryId, blobId: upload.blobId, blobObjectId: upload.blobObjectId, digest: added.digest }
    }
    // Confirm the entry the simulation promised is the entry on chain, and
    // that Walrus serves back exactly the bytes we published. A mismatch
    // here means the receipt must not be recorded as published.
    const fetched = await reader.getEntry(publicationId, cfg.collectionName, entry.entryId)
    if (fetched.name !== entryName) {
      throw new Error('Morse entry read-back did not match the published receipt name.')
    }
    const revision = fetched.revisions[0]
    if (!revision) throw new Error('Morse entry has no revision to read back.')
    const roundTripped = await walrusReader.readBlobRef(revision.blobRef)
    if (roundTripped.length !== bytes.length ||
      !roundTripped.every((value, index) => value === bytes[index])) {
      throw new Error('Walrus read-back did not match the published receipt bytes.')
    }
    return {
      publicationId: cfg.publicationId,
      collectionName: cfg.collectionName,
      entryId: entry.entryId,
      entryName,
      blobId: entry.blobId,
      blobObjectId: entry.blobObjectId,
      walrusUrl: walrusUrlFor(entry.blobId, cfg.network),
      suiTx: entry.digest,
    }
  }

  async function read(entryId: number): Promise<Uint8Array> {
    const fetched = await reader.getEntry(publicationId, cfg.collectionName, entryId)
    const revision = fetched.revisions[0]
    if (!revision) throw new Error('Morse entry has no revision to read.')
    return walrusReader.readBlobRef(revision.blobRef)
  }

  return { env: cfg, publish, read }
}
