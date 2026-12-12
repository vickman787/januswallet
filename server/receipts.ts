// Walrus receipts for shared purchases — Arc Testnet and Arc Mainnet.
//
// Flow, in order, and every step is checked before the next one runs:
//   1. The caller is signed in (Privy JWT, same as every other JANUS API
//      route) and can see the purchase (organizer or invitee).
//   2. An existing receipt for (purchaseId, event) is returned instead of
//      publishing again. The (purchase_id, event) unique key in Supabase
//      makes this idempotent even if two requests race.
//   3. The event is verified on chain and the on-chain purchase state
//      must agree. Most events are checked in the receipt of the
//      client-supplied transaction; 'contributed' / 'funded' are checked
//      against the Contributed logs for the purchase instead, because the
//      client only keeps the last confirmed tx hash. Nothing is published
//      from client-supplied amounts; the server re-reads getPurchase itself.
//   4. The receipt JSON is published to Walrus through Morse and read back
//      byte-for-byte before it is recorded.
//   5. The record is saved in Supabase (walrus_receipts). The database is
//      the source of truth; server memory is never used as storage, because
//      a later request can land on a different serverless instance.
//
// Two supported (chain, contract) pairs, everything else is rejected:
//   Arc Testnet 5042002, JanusPurchase 0xbcae6c22c0c3c2509f920613a4900065bfe00442
//   Arc Mainnet 5042,    JanusPurchase 0x0523d830dd2c8767678f35b774ce2decf4faf2a5
// Arc USDC is 0x3600000000000000000000000000000000000000 on both. A
// testnet purchase publishes to Walrus Testnet through the testnet Morse
// publication; a mainnet purchase publishes to Walrus Mainnet through the
// mainnet publication. The pair check is what keeps the two apart: a
// mainnet chainId with the testnet contract (or the reverse) is rejected.

import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { formatUnits } from 'viem'
import { ApiError, type Store } from './core.js'
import type { MorseNetwork, MorsePublisher } from './morse.js'
import type { ProductPurchase, ProductStore } from './products.js'

export const ARC_TESTNET_ID = 5042002
export const ARC_TESTNET_PURCHASE = '0xbcae6c22c0c3c2509f920613a4900065bfe00442'
export const ARC_MAINNET_ID = 5042
export const ARC_MAINNET_PURCHASE = '0x0523d830dd2c8767678f35b774ce2decf4faf2a5'
export const ARC_USDC = '0x3600000000000000000000000000000000000000'

/** The JanusPurchase contract for a supported chain, or null. */
export function purchaseContractFor(chainId: number): string | null {
  if (chainId === ARC_TESTNET_ID) return ARC_TESTNET_PURCHASE
  if (chainId === ARC_MAINNET_ID) return ARC_MAINNET_PURCHASE
  return null
}

/** Morse/Walrus network that stores receipts for a supported chain. */
export function morseNetworkFor(chainId: number): MorseNetwork | null {
  if (chainId === ARC_TESTNET_ID) return 'testnet'
  if (chainId === ARC_MAINNET_ID) return 'mainnet'
  return null
}

/** Human network name for messages, e.g. "Arc Testnet". */
export function arcNetworkName(chainId: number): string {
  return chainId === ARC_MAINNET_ID ? 'Arc Mainnet' : 'Arc Testnet'
}

export const RECEIPT_EVENTS = ['created', 'contributed', 'funded', 'released', 'cancelled', 'expired'] as const
export type ReceiptEvent = (typeof RECEIPT_EVENTS)[number]
const STATUS_LABELS = ['Funding', 'Funded', 'Released', 'Cancelled', 'Expired']

const HASH = /^0x[0-9a-fA-F]{64}$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

export type PurchaseChainState = {
  organizer: string
  recipient: string
  usdcToken: string
  targetAmount: bigint
  totalContributed: bigint
  fundingDeadline: number
  releaseDeadline: number
  status: number
}

export type VerifyReceiptEventInput = {
  event: ReceiptEvent
  chainId: number
  contract: string
  purchaseId: string
  hash: string
  organizer: string
  recipient: string
  contributor?: string
  /** Creation tx hash of the purchase (from the app DB); bounds the
   *  Contributed log query for 'contributed' / 'funded' events. */
  creationTxHash?: string
}

export type WalrusReceipt = {
  id: string
  purchase_id: string
  event: ReceiptEvent
  entry_id: number
  entry_name: string
  blob_id: string
  blob_object_id: string
  walrus_url: string
  publication_id: string
  collection_name: string
  sui_tx: string
  receipt_json: Record<string, unknown>
  created_at: string
}

export type ReceiptInput = {
  event: ReceiptEvent
  purchaseId: string
  chainId: number
  contract: string
  hash: string
  contributor?: string
}

export function receiptIdFor(purchaseId: string, event: ReceiptEvent): string {
  return createHash('sha256').update(purchaseId.toLowerCase() + ':' + event).digest('hex')
}

/** Deterministic receipt JSON. Field order is fixed so a re-publish of the
 *  same purchase + event produces the same receiptId and the same bytes
 *  apart from publishedAt. */
export function buildReceipt(input: {
  event: ReceiptEvent
  chainId: number
  contract: string
  purchase: ProductPurchase
  state: PurchaseChainState
  txHashes: Record<string, string>
  publishedAt: string
}): Record<string, unknown> {
  return {
    schema: 'janus-walrus-receipt/1',
    receiptId: receiptIdFor(input.purchase.onchain_id, input.event),
    app: 'januswallet',
    network: input.chainId === ARC_MAINNET_ID ? 'arc-mainnet' : 'arc-testnet',
    chainId: input.chainId,
    contract: input.contract.toLowerCase(),
    usdc: ARC_USDC,
    purchaseId: input.purchase.onchain_id,
    purchaseDbId: input.purchase.id,
    event: input.event,
    title: input.purchase.title,
    description: input.purchase.description || undefined,
    organizer: input.state.organizer,
    recipient: input.state.recipient,
    targetRaw: input.state.targetAmount.toString(),
    fundedRaw: input.state.totalContributed.toString(),
    targetUsdc: formatUnits(input.state.targetAmount, 6),
    fundedUsdc: formatUnits(input.state.totalContributed, 6),
    status: input.state.status,
    statusLabel: STATUS_LABELS[input.state.status] ?? 'Unknown',
    fundingDeadline: input.state.fundingDeadline,
    releaseDeadline: input.state.releaseDeadline,
    fundingDeadlineIso: new Date(input.state.fundingDeadline * 1000).toISOString(),
    releaseDeadlineIso: new Date(input.state.releaseDeadline * 1000).toISOString(),
    arcTxHashes: input.txHashes,
    purchaseCreatedAt: input.purchase.created_at,
    publishedAt: input.publishedAt,
  }
}

type JsonRow = Record<string, unknown>
function rows(value: unknown): JsonRow[] {
  if (!Array.isArray(value) || !value.every(row => row && typeof row === 'object' && !Array.isArray(row))) {
    throw new ApiError(503, 'Invalid receipt storage response.')
  }
  return value as JsonRow[]
}
function text(row: JsonRow, key: string): string {
  if (typeof row[key] !== 'string') throw new ApiError(503, 'Invalid receipt storage response.')
  return row[key]
}
function receipt(row: JsonRow): WalrusReceipt {
  if (typeof row.entry_id !== 'number' || !RECEIPT_EVENTS.includes(row.event as ReceiptEvent)) {
    throw new ApiError(503, 'Invalid receipt storage response.')
  }
  const receiptJson = row.receipt_json
  if (!receiptJson || typeof receiptJson !== 'object' || Array.isArray(receiptJson)) {
    throw new ApiError(503, 'Invalid receipt storage response.')
  }
  return {
    id: text(row, 'id'),
    purchase_id: text(row, 'purchase_id'),
    event: row.event as ReceiptEvent,
    entry_id: row.entry_id,
    entry_name: text(row, 'entry_name'),
    blob_id: text(row, 'blob_id'),
    blob_object_id: text(row, 'blob_object_id'),
    walrus_url: text(row, 'walrus_url'),
    publication_id: text(row, 'publication_id'),
    collection_name: text(row, 'collection_name'),
    sui_tx: text(row, 'sui_tx'),
    receipt_json: receiptJson as Record<string, unknown>,
    created_at: text(row, 'created_at'),
  }
}

export interface ReceiptStore {
  find(purchaseId: string, event: ReceiptEvent): Promise<WalrusReceipt | null>
  listForPurchase(purchaseId: string): Promise<WalrusReceipt[]>
  save(record: Omit<WalrusReceipt, 'id' | 'created_at'>): Promise<WalrusReceipt>
}

export function createReceiptStore(url: string, key: string): ReceiptStore {
  async function request(path: string, method = 'GET', body?: unknown, prefer?: string): Promise<unknown> {
    const response = await fetch(url + '/rest/v1/' + path, {
      method,
      headers: {
        apikey: key,
        ...(key.startsWith('sb_secret_') ? {} : { Authorization: 'Bearer ' + key }),
        'Content-Type': 'application/json',
        ...(prefer ? { Prefer: prefer } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok) {
      if (response.status === 409) throw new ApiError(409, 'This receipt already exists.')
      throw new ApiError(503, 'Receipt storage is unavailable. Apply supabase/migrations/202612090001_walrus_receipts.sql and try again.')
    }
    const raw = await response.text()
    return raw ? JSON.parse(raw) as unknown : null
  }
  return {
    async find(purchaseId, event) {
      const found = rows(await request(
        'walrus_receipts?purchase_id=eq.' + encodeURIComponent(purchaseId.toLowerCase()) +
        '&event=eq.' + encodeURIComponent(event) + '&select=*&limit=1',
      ))
      return found.length ? receipt(found[0]) : null
    },
    async listForPurchase(purchaseId) {
      return rows(await request(
        'walrus_receipts?purchase_id=eq.' + encodeURIComponent(purchaseId.toLowerCase()) +
        '&select=*&order=created_at.asc',
      )).map(receipt)
    },
    async save(record) {
      try {
        const saved = rows(await request('walrus_receipts?select=*', 'POST', record, 'return=representation'))
        if (saved.length !== 1) throw new ApiError(503, 'Receipt could not be saved.')
        return receipt(saved[0])
      } catch (error) {
        // A concurrent request won the race and saved this (purchase, event)
        // first. The Morse entry we may have just published is orphaned;
        // the database record is canonical, and the receiptId is
        // deterministic, so judges can dedupe by receiptId.
        if (error instanceof ApiError && error.status === 409) {
          const existing = await this.find(record.purchase_id, record.event)
          if (existing) return existing
        }
        throw error
      }
    },
  }
}

export type ReceiptService = {
  receipts: ReceiptStore
  /** One publisher per Morse network; null when that network is unset. */
  morse: Record<MorseNetwork, MorsePublisher | null>
  readPurchase: (chainId: number, contract: string, purchaseId: string) => Promise<PurchaseChainState>
  verifyReceiptEvent: (input: VerifyReceiptEventInput) => Promise<{ verified: boolean; eventTxHash?: string }>
}

/** Publish a receipt, or return the existing one. Throws ApiError on any
 *  failed check; never returns a receipt that was not verified on the
 *  purchase's Arc chain and read back from Walrus. */
export async function publishReceipt(
  service: ReceiptService,
  profileId: string,
  products: ProductStore,
  input: ReceiptInput,
): Promise<{ receipt: WalrusReceipt; created: boolean }> {
  const expectedContract = purchaseContractFor(input.chainId)
  const morseNetwork = morseNetworkFor(input.chainId)
  if (!expectedContract || !morseNetwork) {
    throw new ApiError(400, 'Walrus receipts are only available for Arc Testnet and Arc Mainnet purchases.')
  }
  if (!ADDRESS.test(input.contract) || input.contract.toLowerCase() !== expectedContract) {
    throw new ApiError(400, 'This purchase is not the ' + arcNetworkName(input.chainId) + ' JanusPurchase contract.')
  }
  if (!HASH.test(input.purchaseId) || !HASH.test(input.hash)) {
    throw new ApiError(400, 'Purchase transaction details are invalid.')
  }
  if (!RECEIPT_EVENTS.includes(input.event)) throw new ApiError(400, 'Receipt event is invalid.')
  if (input.contributor !== undefined && !ADDRESS.test(input.contributor)) {
    throw new ApiError(400, 'Contributor address is invalid.')
  }
  const purchaseId = input.purchaseId.toLowerCase()
  const purchase = await products.purchaseByOnchain(input.chainId, input.contract, purchaseId)
  if (!purchase) throw new ApiError(404, 'Purchase not found. Create it on ' + arcNetworkName(input.chainId) + ' first.')
  const mine = await products.purchasesFor(profileId)
  if (purchase.organizer_id !== profileId && !mine.some(item => item.purchase.id === purchase.id)) {
    throw new ApiError(403, 'Only the organizer or an invited participant can publish a receipt for this purchase.')
  }
  const existing = await service.receipts.find(purchaseId, input.event)
  if (existing) return { receipt: existing, created: false }
  const morse = service.morse[morseNetwork]
  if (!morse) {
    const prefix = morseNetwork === 'mainnet' ? 'MORSE_MAINNET_' : 'MORSE_'
    throw new ApiError(503, 'Walrus receipts are not configured for ' + arcNetworkName(input.chainId) + ' yet. Set ' +
      prefix + 'PRIVATE_KEY, ' + prefix + 'PUBLICATION_ID and ' + prefix + 'PUBLISHER_CAP_ID as server environment variables.')
  }
  const state = await service.readPurchase(input.chainId, input.contract, purchaseId)
  if (state.usdcToken.toLowerCase() !== ARC_USDC) {
    throw new ApiError(400, 'Purchase uses an unexpected token.')
  }
  const verified = await service.verifyReceiptEvent({
    event: input.event,
    chainId: input.chainId,
    contract: input.contract,
    purchaseId,
    hash: input.hash,
    organizer: state.organizer,
    recipient: state.recipient,
    contributor: input.contributor,
    creationTxHash: purchase.creation_tx_hash,
  })
  if (!verified.verified) {
    throw new ApiError(400, 'The transaction does not contain this confirmed purchase event on ' + arcNetworkName(input.chainId) + '.')
  }
  // For 'contributed' / 'funded' the recorded tx is the real contribution
  // tx found in the chain logs, not the client-supplied (last) tx hash.
  const eventTxHash = (verified.eventTxHash ?? input.hash).toLowerCase()
  const txHashes: Record<string, string> = { [input.event]: eventTxHash }
  if (purchase.creation_tx_hash) txHashes.create = purchase.creation_tx_hash.toLowerCase()
  const receiptJson = buildReceipt({
    event: input.event,
    chainId: input.chainId,
    contract: input.contract,
    purchase,
    state,
    txHashes,
    publishedAt: new Date().toISOString(),
  })
  const entryName = 'receipt-' + purchaseId.slice(2) + '-' + input.event
  const published = await morse.publish(entryName, new TextEncoder().encode(JSON.stringify(receiptJson)))
  return {
    receipt: await service.receipts.save({
      purchase_id: purchaseId,
      event: input.event,
      entry_id: published.entryId,
      entry_name: published.entryName,
      blob_id: published.blobId,
      blob_object_id: published.blobObjectId,
      walrus_url: published.walrusUrl,
      publication_id: published.publicationId,
      collection_name: published.collectionName,
      sui_tx: published.suiTx,
      receipt_json: receiptJson,
    }),
    created: true,
  }
}

async function jsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!req.headers['content-type']?.startsWith('application/json')) {
    throw new ApiError(415, 'JSON is required.')
  }
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req as AsyncIterable<Uint8Array>) {
    size += chunk.length
    if (size > 8192) throw new ApiError(413, 'Request is too large.')
    chunks.push(Buffer.from(chunk))
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString())
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new ApiError(400, 'Invalid request.')
    return parsed as Record<string, unknown>
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(400, 'Invalid JSON request.')
  }
}

export type ReceiptsRouteDeps = {
  origin: string
  store: Store
  products: ProductStore
  verifyToken: (header: string | undefined) => Promise<string>
  service: ReceiptService
}

/**
 * Handles GET /api/receipts and POST /api/receipts. Callers must route
 * only /api/receipts* paths here. Auth is the same Privy JWT + profile
 * check the rest of the JANUS API uses; the Sui key is never exposed.
 */
export async function handleReceipts(
  deps: ReceiptsRouteDeps,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const reply = (status: number, data: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(data))
  }
  try {
    if (req.headers.origin && req.headers.origin !== deps.origin) throw new ApiError(403, 'Origin is not allowed.')
    const requestUrl = new URL(req.url ?? '/', deps.origin)
    const subject = await deps.verifyToken(req.headers.authorization)
    const profile = await deps.store.profile(subject)
    if (!profile) throw new ApiError(409, 'Save your profile first.')

    if (req.method === 'GET') {
      const purchaseId = requestUrl.searchParams.get('purchaseId')
      if (!purchaseId || !HASH.test(purchaseId)) throw new ApiError(400, 'Purchase ID is invalid.')
      // chainId picks the (chain, contract) pair to look the purchase up
      // under. Absent means Arc Testnet, the original behaviour.
      const chainIdRaw = requestUrl.searchParams.get('chainId')
      const chainId = chainIdRaw === null ? ARC_TESTNET_ID : Number(chainIdRaw)
      const contract = purchaseContractFor(chainId)
      if (!contract) throw new ApiError(400, 'Chain is not supported for Walrus receipts.')
      const purchase = await deps.products.purchaseByOnchain(
        chainId, contract, purchaseId.toLowerCase(),
      )
      if (!purchase) throw new ApiError(404, 'Purchase not found.')
      const mine = await deps.products.purchasesFor(profile.id)
      if (purchase.organizer_id !== profile.id && !mine.some(item => item.purchase.id === purchase.id)) {
        throw new ApiError(403, 'This purchase is not shared with your account.')
      }
      return reply(200, { receipts: await deps.service.receipts.listForPurchase(purchaseId.toLowerCase()) })
    }

    if (req.method === 'POST') {
      const body = await jsonBody(req)
      const event = typeof body.event === 'string' ? body.event : ''
      if (!RECEIPT_EVENTS.includes(event as ReceiptEvent)) throw new ApiError(400, 'Receipt event is invalid.')
      const result = await publishReceipt(deps.service, profile.id, deps.products, {
        event: event as ReceiptEvent,
        purchaseId: typeof body.purchaseId === 'string' ? body.purchaseId : '',
        chainId: typeof body.chainId === 'number' ? body.chainId : 0,
        contract: typeof body.contract === 'string' ? body.contract : '',
        hash: typeof body.hash === 'string' ? body.hash : '',
        contributor: typeof body.contributor === 'string' ? body.contributor : undefined,
      })
      return reply(result.created ? 201 : 200, result)
    }

    throw new ApiError(404, 'Not found.')
  } catch (error) {
    reply(
      error instanceof ApiError ? error.status : 503,
      { error: error instanceof ApiError ? error.message : 'Service unavailable. Try again.' },
    )
  }
}
