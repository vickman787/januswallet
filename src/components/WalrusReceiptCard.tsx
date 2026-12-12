import { useQuery } from '@tanstack/react-query'
import { ExternalLink, FileText } from 'lucide-react'
import { useJanusAuth } from '../auth/AccountProvider'
import {
  ARC_MAINNET_ID,
  ARC_TESTNET_ID,
  RECEIPT_EVENT_LABELS,
  getReceipts,
  suiTxUrlFor,
  type ReceiptEvent,
  type WalrusReceipt,
} from '../lib/receipts'

function short(value: string, head = 10, tail = 6): string {
  return value.length > head + tail + 3 ? value.slice(0, head) + '…' + value.slice(-tail) : value
}

function ReceiptRow({ receipt, chainId }: { receipt: WalrusReceipt; chainId: number }) {
  return <article className="rounded-xl border border-white/10 p-3 space-y-2">
    <div className="flex items-center gap-2">
      <FileText size={16} className="shrink-0 text-[#9BAEFF]" />
      <h4 className="font-semibold text-sm">{RECEIPT_EVENT_LABELS[receipt.event] ?? receipt.event}</h4>
      <span className="ml-auto text-xs text-[#77808F]">{new Date(receipt.created_at).toLocaleString()}</span>
    </div>
    <dl className="space-y-1 text-xs">
      <div className="flex justify-between gap-3"><dt className="text-[#77808F]">Morse entry</dt><dd className="mono">{receipt.entry_id}</dd></div>
      <div className="flex justify-between gap-3"><dt className="text-[#77808F]">Blob</dt><dd className="mono break-all text-right">{short(receipt.blob_id, 12, 8)}</dd></div>
      <div className="flex justify-between gap-3"><dt className="text-[#77808F]">Publication</dt><dd className="mono break-all text-right">{short(receipt.publication_id, 10, 6)}</dd></div>
    </dl>
    <div className="flex flex-wrap gap-3 pt-1">
      <a href={receipt.walrus_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-[#9BAEFF] underline">
        Verify on Walrus <ExternalLink size={12} />
      </a>
      <a href={suiTxUrlFor(receipt.sui_tx, chainId)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-[#9BAEFF] underline">
        Sui transaction <ExternalLink size={12} />
      </a>
    </div>
  </article>
}

export default function WalrusReceiptCard({
  purchaseId,
  chainId,
  receipts: supplied,
  onPublish,
  publishBusy,
  publishError,
}: {
  purchaseId: string
  chainId: number
  /** When supplied, the card renders these instead of fetching. */
  receipts?: WalrusReceipt[]
  /** Called with the event to publish; the parent owns the Arc tx hash. */
  onPublish?: (event: ReceiptEvent) => void
  publishBusy?: boolean
  publishError?: string
}) {
  const auth = useJanusAuth()
  const isMainnet = chainId === ARC_MAINNET_ID
  const supported = isMainnet || chainId === ARC_TESTNET_ID
  const networkName = isMainnet ? 'Arc Mainnet' : 'Arc Testnet'
  const query = useQuery({
    queryKey: ['janus-walrus-receipts', purchaseId, chainId],
    enabled: supplied === undefined && supported && auth.authenticated && !!auth.subject && !!purchaseId,
    queryFn: ({ signal }) => getReceipts(auth, purchaseId, chainId, signal),
    staleTime: 10_000,
    retry: false,
  })
  const receipts = supplied ?? query.data ?? []
  const loading = supplied === undefined && query.isPending

  return <section className="space-y-3 rounded-xl border border-white/10 p-4" aria-label="Walrus receipts">
    <div className="flex items-center justify-between gap-3">
      <h3 className="font-semibold">Walrus receipt</h3>
      <span className="text-xs text-[#77808F]">Morse · Walrus {isMainnet ? 'mainnet' : 'testnet'}</span>
    </div>
    {!supported && <p className="text-sm text-[#A8B0BE]">
      Walrus receipts are only published for Arc Testnet and Arc Mainnet purchases.
    </p>}
    {supported && loading && <p role="status" className="text-sm text-[#A8B0BE]">Loading Walrus receipts…</p>}
    {supported && query.error && <div className="text-sm text-amber-300" role="alert">
      <p>{query.error.message}</p>
      <button type="button" className="janus-secondary mt-3" onClick={() => { void query.refetch() }}>Retry</button>
    </div>}
    {supported && !loading && !query.error && receipts.length === 0 && <p className="text-sm text-[#A8B0BE]">
      No Walrus receipt yet. After a purchase action confirms on {networkName}, publish its receipt to store a verifiable copy on Walrus.
    </p>}
    {supported && receipts.map(item => <ReceiptRow key={item.id} receipt={item} chainId={chainId} />)}
    {supported && onPublish && <div className="space-y-2 pt-1">
      <p className="text-xs text-[#A8B0BE]">Publishing re-reads the purchase on {networkName} and verifies the transaction before writing to Walrus. Publishing the same event twice returns the existing receipt.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="janus-secondary" disabled={publishBusy} onClick={() => onPublish('funded')}>Publish funded receipt</button>
        <button type="button" className="janus-secondary" disabled={publishBusy} onClick={() => onPublish('released')}>Publish released receipt</button>
      </div>
      {publishBusy && <p role="status" className="text-xs text-[#A8B0BE]">Publishing to Walrus… this writes to Sui and Walrus and can take a while.</p>}
      {publishError && <p role="alert" className="text-xs text-amber-300 break-words">{publishError}</p>}
    </div>}
  </section>
}
