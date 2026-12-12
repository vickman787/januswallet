import { createPublicClient, http, parseAbiItem, parseEventLogs, type Address, type Hash } from 'viem'
import { arc, arcTestnet } from 'viem/chains'
import { hasExpectedTransfer } from '../src/lib/payments.js'
import { createTokenVerifier, createStore } from './core.js'
import { createHandler } from './handler.js'
import { createProductStore, purchaseInboxComplete, purchaseNoticeKind, type ProductPurchaseNoticeState } from './products.js'
import { createPushService } from './push.js'
import { createMorsePublisher, readMorseEnv, type MorseNetwork } from './morse.js'
import {
  ARC_MAINNET_ID,
  ARC_USDC,
  purchaseContractFor,
  createReceiptStore,
  handleReceipts,
  type PurchaseChainState,
  type ReceiptService,
  type VerifyReceiptEventInput,
} from './receipts.js'

const arcUsdc = '0x3600000000000000000000000000000000000000' as const
const testnetPurchase = '0xbcae6c22c0c3c2509f920613a4900065bfe00442'
const purchaseStateAbi = [{
  type: 'function', name: 'getPurchase', stateMutability: 'view',
  inputs: [{ name: 'purchaseId', type: 'bytes32' }],
  outputs: [
    { name: 'organizer', type: 'address' }, { name: 'recipient', type: 'address' },
    { name: 'usdcToken', type: 'address' }, { name: 'targetAmount', type: 'uint256' },
    { name: 'totalContributed', type: 'uint256' }, { name: 'fundingDeadline', type: 'uint40' },
    { name: 'releaseDeadline', type: 'uint40' }, { name: 'status', type: 'uint8' },
  ],
}, {
  type: 'function', name: 'contributionOf', stateMutability: 'view',
  inputs: [{ name: 'purchaseId', type: 'bytes32' }, { name: 'contributor', type: 'address' }],
  outputs: [{ name: '', type: 'uint256' }],
}, {
  type: 'function', name: 'isRefundClaimed', stateMutability: 'view',
  inputs: [{ name: 'purchaseId', type: 'bytes32' }, { name: 'contributor', type: 'address' }],
  outputs: [{ name: '', type: 'bool' }],
}] as const

const contributedAbi = [{
  type: 'event', name: 'Contributed',
  inputs: [
    { name: 'purchaseId', type: 'bytes32', indexed: true },
    { name: 'contributor', type: 'address', indexed: true },
    { name: 'amount', type: 'uint256', indexed: false },
    { name: 'totalContributed', type: 'uint256', indexed: false },
  ],
}] as const
const purchaseCreatedAbi = [{
  type: 'event', name: 'PurchaseCreated',
  inputs: [
    { name: 'purchaseId', type: 'bytes32', indexed: true },
    { name: 'organizer', type: 'address', indexed: true },
    { name: 'recipient', type: 'address', indexed: true },
    { name: 'targetAmount', type: 'uint256', indexed: false },
    { name: 'fundingDeadline', type: 'uint40', indexed: false },
    { name: 'releaseDeadline', type: 'uint40', indexed: false },
  ],
}] as const
const releasedAbi = [{
  type: 'event', name: 'Released',
  inputs: [
    { name: 'purchaseId', type: 'bytes32', indexed: true },
    { name: 'recipient', type: 'address', indexed: true },
    { name: 'amount', type: 'uint256', indexed: false },
  ],
}] as const
const cancelledAbi = [{
  type: 'event', name: 'Cancelled',
  inputs: [{ name: 'purchaseId', type: 'bytes32', indexed: true }],
}] as const
const expiredAbi = [{
  type: 'event', name: 'Expired',
  inputs: [{ name: 'purchaseId', type: 'bytes32', indexed: true }],
}] as const

export function createJanusHandler() {
  const serverKey = process.env.SUPABASE_SECRET_KEY?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  const required = ['PRIVY_APP_ID', 'SUPABASE_URL', 'JANUS_ORIGIN'] as const
  const missing: string[] = required.filter(name => !process.env[name]?.trim())
  if (!serverKey) missing.push('SUPABASE_SECRET_KEY')
  if (missing.length) throw new Error(`Account API not configured. Set: ${missing.join(', ')}`)

  const origin = new URL(process.env.JANUS_ORIGIN!).origin
  if (origin !== process.env.JANUS_ORIGIN || (!origin.startsWith('https://') && !['localhost', '127.0.0.1'].includes(new URL(origin).hostname))) {
    throw new Error('JANUS_ORIGIN must be an exact HTTPS origin, or local development origin.')
  }
  const database = new URL(process.env.SUPABASE_URL!)
  if (database.protocol !== 'https:') throw new Error('SUPABASE_URL must use HTTPS.')

  const pushPublic = process.env.VAPID_PUBLIC_KEY?.trim()
  const pushPrivate = process.env.VAPID_PRIVATE_KEY?.trim()
  if (Boolean(pushPublic) !== Boolean(pushPrivate)) throw new Error('Set both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY.')

  const client = createPublicClient({ chain: arc, transport: http(undefined, { timeout: 10000, retryCount: 1 }) })
  // Arc Testnet's default viem RPC (https://rpc.testnet.arc.network) is dead; use the working RPC.
  const testnetClient = createPublicClient({ chain: arcTestnet, transport: http('https://rpc.testnet.arc.io', { timeout: 10000, retryCount: 1 }) })

  return createHandler({
    origin,
    store: createStore(database.origin, serverKey!),
    products: createProductStore(database.origin, serverKey!),
    push: pushPublic && pushPrivate ? createPushService(database.origin, serverKey!, pushPublic, pushPrivate, origin) : undefined,
    verifyToken: createTokenVerifier(process.env.PRIVY_APP_ID!, process.env.PRIVY_VERIFICATION_KEY),
    verifyWallet: (message, signature, address) => client.verifySiweMessage({ message, signature, address, domain: new URL(origin).host }),
    verifyTransfer: async (hash, from, to, amount) => {
      const receipt = await client.getTransactionReceipt({ hash })
      return receipt.status === 'success' && hasExpectedTransfer(receipt.logs, arcUsdc, from, to, amount)
    },
    verifyPurchaseContribution: async input => {
      const expected = input.chainId === 5042002 ? testnetPurchase : process.env.JANUS_PURCHASE_ADDRESS?.trim().toLowerCase()
      if (!expected || input.contract.toLowerCase() !== expected) return null
      const purchaseClient = input.chainId === 5042002 ? testnetClient : client
      const receipt = await purchaseClient.getTransactionReceipt({ hash: input.hash })
      if (receipt.status !== 'success') return null
      const events = parseEventLogs({ abi: contributedAbi, eventName: 'Contributed', logs: receipt.logs })
      const matching = events.filter(event => event.address.toLowerCase() === expected &&
        event.args.purchaseId?.toLowerCase() === input.purchaseId.toLowerCase() &&
        event.args.contributor?.toLowerCase() === input.contributor.toLowerCase())
      return matching.length ? matching.reduce((sum, event) => sum + (event.args.amount ?? 0n), 0n) : null
    },
    purchaseNoticeStates: async (purchases, wallets, profileId) => {
      const states: ProductPurchaseNoticeState[] = []
      for (let offset = 0; offset < purchases.length; offset += 6) {
        const batch = await Promise.allSettled(purchases.slice(offset, offset + 6).map(async purchase => {
          const expected = purchase.chain_id === 5042002 ? testnetPurchase : process.env.JANUS_PURCHASE_ADDRESS?.trim().toLowerCase()
          if (!expected || purchase.contract_address.toLowerCase() !== expected) throw new Error('Unexpected purchase contract.')
          const purchaseClient = purchase.chain_id === 5042002 ? testnetClient : client
          const contract = purchase.contract_address as Address
          const purchaseId = purchase.onchain_id as Hash
          const current = await purchaseClient.readContract({
            address: contract, abi: purchaseStateAbi, functionName: 'getPurchase', args: [purchaseId],
          })
          const status = Number(current[7])
          const role = purchase.organizer_id === profileId ? 'organizer' : 'participant'
          let contribution = 0n
          let refundClaimed = false
          if (role === 'participant' && wallets.length) {
            if (status === 3 || status === 4) {
              const contributions = await Promise.all(wallets.map(async wallet => {
                const [amount, claimed] = await Promise.all([
                  purchaseClient.readContract({ address: contract, abi: purchaseStateAbi, functionName: 'contributionOf', args: [purchaseId, wallet] }),
                  purchaseClient.readContract({ address: contract, abi: purchaseStateAbi, functionName: 'isRefundClaimed', args: [purchaseId, wallet] }),
                ])
                return { amount: BigInt(amount), claimed }
              }))
              contribution = contributions.reduce((sum, item) => sum + (item.claimed ? 0n : item.amount), 0n)
              refundClaimed = contribution === 0n && contributions.some(item => item.amount > 0n)
            } else if (status === 0) {
              const amounts = await Promise.all(wallets.map(wallet =>
                purchaseClient.readContract({ address: contract, abi: purchaseStateAbi, functionName: 'contributionOf', args: [purchaseId, wallet] })))
              contribution = amounts.reduce((sum, amount) => sum + BigInt(amount), 0n)
            }
          }
          return {
            purchaseId: purchase.id,
            terminal: purchaseInboxComplete({
              status, role, outstandingContribution: contribution, hasVerifiedWallet: wallets.length > 0,
            }),
            kind: purchaseNoticeKind({
              role,
              status,
              target: BigInt(current[3]),
              funded: BigInt(current[4]),
              fundingDeadline: Number(current[5]),
              releaseDeadline: Number(current[6]),
              contribution,
              refundClaimed,
              now: Math.floor(Date.now() / 1000),
            }),
          } satisfies ProductPurchaseNoticeState
        }))
        for (const item of batch) if (item.status === 'fulfilled') states.push(item.value)
      }
      return states
    },
    verifyPurchaseCreation: async input => {
      const expected = input.chainId === 5042002 ? testnetPurchase : process.env.JANUS_PURCHASE_ADDRESS?.trim().toLowerCase()
      if (!expected || input.contract.toLowerCase() !== expected) return false
      const purchaseClient = input.chainId === 5042002 ? testnetClient : client
      const receipt = await purchaseClient.getTransactionReceipt({ hash: input.hash })
      if (receipt.status !== 'success') return false
      const events = parseEventLogs({ abi: purchaseCreatedAbi, eventName: 'PurchaseCreated', logs: receipt.logs })
      return events.some(event => event.address.toLowerCase() === expected &&
        event.args.purchaseId?.toLowerCase() === input.purchaseId.toLowerCase() &&
        event.args.organizer?.toLowerCase() === input.organizer.toLowerCase() &&
        event.args.recipient?.toLowerCase() === input.recipient.toLowerCase() &&
        event.args.targetAmount === input.target &&
        Number(event.args.fundingDeadline) === input.fundingDeadline &&
        Number(event.args.releaseDeadline) === input.releaseDeadline)
    },
  })
}

/**
 * The JANUS API handler plus the Walrus receipts route (/api/receipts).
 * Receipts cover Arc Testnet purchases (stored on Walrus Testnet) and
 * Arc Mainnet purchases (stored on Walrus Mainnet), and reuse the same
 * Privy auth, Supabase store and on-chain verification as the purchase
 * routes. Morse is optional at startup, per network: when a network's
 * MORSE_* / MORSE_MAINNET_* env is missing, receipts for that network
 * answer 503 with a setup message instead of breaking the API.
 */
export async function createJanusApiHandler() {
  const janus = createJanusHandler()
  const serverKey = process.env.SUPABASE_SECRET_KEY?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  const origin = new URL(process.env.JANUS_ORIGIN!).origin
  const database = new URL(process.env.SUPABASE_URL!)
  const store = createStore(database.origin, serverKey!)
  const products = createProductStore(database.origin, serverKey!)
  const verifyToken = createTokenVerifier(process.env.PRIVY_APP_ID!, process.env.PRIVY_VERIFICATION_KEY)
  // Arc Testnet's default viem RPC (https://rpc.testnet.arc.network) is dead; use the working RPC.
  const testnetClient = createPublicClient({ chain: arcTestnet, transport: http('https://rpc.testnet.arc.io', { timeout: 10000, retryCount: 1 }) })
  // Arc Mainnet RPC verified from the server environment (eth_chainId 5042).
  const mainnetClient = createPublicClient({ chain: arc, transport: http('https://rpc.mainnet.arc.io', { timeout: 10000, retryCount: 1 }) })

  // One Morse publisher per network. A misconfigured network disables
  // only its own receipts, never the API or the other network.
  const morse: Record<MorseNetwork, Awaited<ReturnType<typeof createMorsePublisher>>> = {
    testnet: null,
    mainnet: null,
  }
  for (const network of ['testnet', 'mainnet'] as const) {
    try {
      morse[network] = await createMorsePublisher(readMorseEnv(process.env, network))
    } catch (error) {
      console.error('Walrus receipts are disabled for ' + network + ': ' +
        (error instanceof Error ? error.message : 'Morse is not configured.'))
    }
  }

  /** The viem client + JanusPurchase contract for a supported chain. */
  function purchaseChain(chainId: number, contract: string) {
    const expected = purchaseContractFor(chainId)
    if (!expected || contract.toLowerCase() !== expected) return null
    return {
      client: chainId === ARC_MAINNET_ID ? mainnetClient : testnetClient,
      contract: expected,
    }
  }

  async function readPurchase(chainId: number, contract: string, purchaseId: string): Promise<PurchaseChainState> {
    const chain = purchaseChain(chainId, contract)
    if (!chain) {
      throw new Error('Walrus receipts are only available for Arc Testnet and Arc Mainnet purchases.')
    }
    const current = await chain.client.readContract({
      address: contract as Address, abi: purchaseStateAbi, functionName: 'getPurchase', args: [purchaseId as Hash],
    })
    return {
      organizer: current[0],
      recipient: current[1],
      usdcToken: current[2],
      targetAmount: BigInt(current[3]),
      totalContributed: BigInt(current[4]),
      fundingDeadline: Number(current[5]),
      releaseDeadline: Number(current[6]),
      status: Number(current[7]),
    }
  }

  async function verifyReceiptEvent(input: VerifyReceiptEventInput): Promise<{ verified: boolean; eventTxHash?: string }> {
    const chain = purchaseChain(input.chainId, input.contract)
    if (!chain) return { verified: false }
    const client = chain.client
    const purchaseContract = chain.contract
    const state = await readPurchase(input.chainId, input.contract, input.purchaseId)
    if (state.usdcToken.toLowerCase() !== ARC_USDC) return { verified: false }
    // 'contributed' / 'funded' are verified from chain logs, not from the
    // client-supplied transaction. The client only keeps the LAST confirmed
    // tx hash, so after a release that hash is the release tx, which has no
    // Contributed event. Querying the Contributed logs for this purchaseId
    // (bounded below by the purchase creation block) finds the real
    // contribution tx, and a funded purchase stays provable after release
    // (status 1 Funded or 2 Released, with totalContributed >= target).
    if (input.event === 'contributed' || input.event === 'funded') {
      const contributor = input.contributor
      if (!contributor) return { verified: false }
      let fromBlock: bigint | undefined
      if (input.creationTxHash && /^0x[0-9a-fA-F]{64}$/.test(input.creationTxHash)) {
        try {
          const creationReceipt = await client.getTransactionReceipt({ hash: input.creationTxHash as Hash })
          if (creationReceipt.status === 'success') fromBlock = creationReceipt.blockNumber
        } catch {
          // Fall through to an unbounded log query.
        }
      }
      const logs = await client.getLogs({
        address: purchaseContract as Address,
        event: parseAbiItem('event Contributed(bytes32 indexed purchaseId, address indexed contributor, uint256 amount, uint256 totalContributed)'),
        args: { purchaseId: input.purchaseId as Hash, contributor: contributor as Address },
        ...(fromBlock !== undefined ? { fromBlock } : {}),
        toBlock: 'latest',
      })
      const matched = logs.find(log => log.address.toLowerCase() === purchaseContract)
      if (!matched) return { verified: false }
      if (input.event === 'contributed') return { verified: true, eventTxHash: matched.transactionHash }
      const fullyFunded = state.totalContributed >= state.targetAmount
      return {
        verified: (state.status === 1 || state.status === 2) && fullyFunded,
        eventTxHash: matched.transactionHash,
      }
    }
    const receipt = await client.getTransactionReceipt({ hash: input.hash as Hash })
    if (receipt.status !== 'success') return { verified: false }
    if (input.event === 'created') {
      const events = parseEventLogs({ abi: purchaseCreatedAbi, eventName: 'PurchaseCreated', logs: receipt.logs })
      return { verified: events.some(event => event.address.toLowerCase() === purchaseContract &&
        event.args.purchaseId?.toLowerCase() === input.purchaseId.toLowerCase() &&
        event.args.organizer?.toLowerCase() === input.organizer.toLowerCase() &&
        event.args.recipient?.toLowerCase() === input.recipient.toLowerCase() &&
        event.args.targetAmount === state.targetAmount &&
        Number(event.args.fundingDeadline) === state.fundingDeadline &&
        Number(event.args.releaseDeadline) === state.releaseDeadline) }
    }
    if (input.event === 'released') {
      const events = parseEventLogs({ abi: releasedAbi, eventName: 'Released', logs: receipt.logs })
      return { verified: state.status === 2 && events.some(event => event.address.toLowerCase() === purchaseContract &&
        event.args.purchaseId?.toLowerCase() === input.purchaseId.toLowerCase() &&
        event.args.recipient?.toLowerCase() === input.recipient.toLowerCase()) }
    }
    if (input.event === 'cancelled') {
      const events = parseEventLogs({ abi: cancelledAbi, eventName: 'Cancelled', logs: receipt.logs })
      return { verified: state.status === 3 && events.some(event => event.address.toLowerCase() === purchaseContract &&
        event.args.purchaseId?.toLowerCase() === input.purchaseId.toLowerCase()) }
    }
    if (input.event === 'expired') {
      const events = parseEventLogs({ abi: expiredAbi, eventName: 'Expired', logs: receipt.logs })
      return { verified: state.status === 4 && events.some(event => event.address.toLowerCase() === purchaseContract &&
        event.args.purchaseId?.toLowerCase() === input.purchaseId.toLowerCase()) }
    }
    return { verified: false }
  }

  const service: ReceiptService = {
    receipts: createReceiptStore(database.origin, serverKey!),
    morse,
    readPurchase,
    verifyReceiptEvent,
  }

  return async (req: Parameters<typeof janus>[0], res: Parameters<typeof janus>[1]) => {
    const path = new URL(req.url ?? '/', origin).pathname
    if (path === '/api/receipts' || path.startsWith('/api/receipts/')) {
      return handleReceipts({ origin, store, products, verifyToken, service }, req, res)
    }
    return janus(req, res)
  }
}
