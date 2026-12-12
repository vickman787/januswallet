import type { AuthSession } from '../auth/AccountProvider'
import { janusApi } from './api'

export const ARC_MAINNET_ID = 5042
export const ARC_TESTNET_ID = 5042002
export const WALRUS_MAINNET_AGGREGATOR = 'https://aggregator.walrus-mainnet.walrus.space'
export const WALRUS_TESTNET_AGGREGATOR = 'https://aggregator.walrus-testnet.walrus.space'
export const SUI_MAINNET_EXPLORER = 'https://suiscan.xyz/mainnet/tx/'
export const SUI_TESTNET_EXPLORER = 'https://suiscan.xyz/testnet/tx/'

export type ReceiptEvent = 'created' | 'contributed' | 'funded' | 'released' | 'cancelled' | 'expired'

export const RECEIPT_EVENT_LABELS: Record<ReceiptEvent, string> = {
  created: 'Purchase created',
  contributed: 'Contribution',
  funded: 'Fully funded',
  released: 'Released',
  cancelled: 'Cancelled',
  expired: 'Expired',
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

export type ReceiptsResponse = { receipts: WalrusReceipt[] }
export type PublishReceiptResponse = { receipt: WalrusReceipt; created: boolean }

/** Walrus aggregator URL for a blob, on the purchase chain's network. */
export function walrusUrlFor(blobId: string, chainId: number = ARC_TESTNET_ID): string {
  const aggregator = chainId === ARC_MAINNET_ID ? WALRUS_MAINNET_AGGREGATOR : WALRUS_TESTNET_AGGREGATOR
  return aggregator + '/v1/blobs/' + blobId
}

/** Sui explorer URL for a digest, on the purchase chain's network. */
export function suiTxUrlFor(digest: string, chainId: number = ARC_TESTNET_ID): string {
  return (chainId === ARC_MAINNET_ID ? SUI_MAINNET_EXPLORER : SUI_TESTNET_EXPLORER) + digest
}

export async function getReceipts(
  auth: Pick<AuthSession, 'token'>,
  purchaseId: string,
  chainId: number,
  signal?: AbortSignal,
): Promise<WalrusReceipt[]> {
  const data = await janusApi<ReceiptsResponse>(
    auth,
    'receipts?purchaseId=' + encodeURIComponent(purchaseId) + '&chainId=' + chainId,
    { signal },
  )
  return Array.isArray(data.receipts) ? data.receipts : []
}

export async function publishReceipt(
  auth: Pick<AuthSession, 'token'>,
  body: {
    event: ReceiptEvent
    purchaseId: string
    chainId: number
    contract: string
    hash: string
    contributor?: string
  },
): Promise<PublishReceiptResponse> {
  // Morse/Walrus publishing takes well over the default 15s API timeout;
  // wait up to 120s so a successful publish is not reported as a timeout.
  return janusApi<PublishReceiptResponse>(auth, 'receipts', { method: 'POST', body, timeoutMs: 120_000 })
}
