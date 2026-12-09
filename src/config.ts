import { http } from 'wagmi'
import { createConfig } from '@privy-io/wagmi'
import { defineChain } from 'viem'
import { arc, arcTestnet, mainnet } from 'viem/chains'

// Arc Testnet's default viem RPC (https://rpc.testnet.arc.network) is dead:
// it returns empty replies and fails in browsers too. Use the working RPC
// https://rpc.testnet.arc.io, keeping everything else from viem's definition.
export const arcTestnetFixed = defineChain({
  ...arcTestnet,
  rpcUrls: {
    default: { http: ['https://rpc.testnet.arc.io'] },
    public: { http: ['https://rpc.testnet.arc.io'] },
  },
})

// Privy supplies connectors and owns the active wallet lifecycle.
export const config = createConfig({
  chains: [arc, arcTestnetFixed, mainnet],
  transports: { [arc.id]: http(), [arcTestnetFixed.id]: http('https://rpc.testnet.arc.io'), [mainnet.id]: http() },
})
