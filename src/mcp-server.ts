#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { auditSolanaToken, auditSolanaTreasury, isSolanaPubkey } from './treasury-auditor.ts'
import { draftUnsignedMemoAttestation } from './solana-attest.ts'
import { buildUnsignedSquadsRebalanceAndMemo } from './squads-proposal.ts'
import { sampleSolanaNewTokensG4 } from './g4-sentinel.ts'

const PRO_KEY = process.env.COINGECKO_PRO_API_KEY || ''
const JUP_KEY = process.env.JUPITER_API_KEY || ''
const RPC_URL = process.env.SOLANA_RPC_URL || 'https://solana-rpc.publicnode.com'
const DEVNET_RPC = process.env.SOLANA_DEVNET_RPC_URL || 'https://api.devnet.solana.com'

const server = new McpServer({
  name: 'ledgerguard-cfo',
  version: '2.1.0',
})

server.tool(
  'audit_squads_treasury',
  'Audit a Squads v4 Multisig PDA (derives Vault 0 + threshold/members/txIndex) or Solana DAO/SME treasury via CoinGecko Dec 1 Wallets API (/balances, /pnl, 30d /transfers burn & runway with depleted-mint pricing), Token-2022 xStocks ScaledUiAmountConfig multipliers, and live Jupiter Swap V2 exit-NAV haircuts.',
  {
    wallet: z.string().describe('Squads v4 Multisig PDA OR Solana Vault/Wallet pubkey (base58)'),
  },
  async ({ wallet }) => {
    if (!isSolanaPubkey(wallet)) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: 'Invalid Solana pubkey' }) }], isError: true }
    }
    const report = await auditSolanaTreasury({ wallet, proKey: PRO_KEY, rpcUrl: RPC_URL, jupiterApiKey: JUP_KEY })
    return { content: [{ type: 'text', text: JSON.stringify(report, null, 2) }] }
  },
)

server.tool(
  'build_squads_rebalance_proposal',
  'Build an atomic unsigned Solana v0 VersionedTransaction combining Squads v4 vaultTransactionCreate (wrapping compact Jupiter Swap V2 direct-route or Vault-0-signed rebalance directive) + proposalCreate + canonical <=566-byte SHA-256 SPL Memo v2 verdict stamp.',
  {
    multisigPda: z.string().describe('Squads v4 Multisig PDA (base58)'),
    proposerPubkey: z.string().describe('Multisig member pubkey with Proposer permission (base58)'),
    vaultIndex: z.number().int().min(0).default(0),
    cluster: z.enum(['mainnet-beta', 'devnet']).default('mainnet-beta'),
  },
  async ({ multisigPda, proposerPubkey, vaultIndex, cluster }) => {
    if (!isSolanaPubkey(multisigPda) || !isSolanaPubkey(proposerPubkey)) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: 'Invalid multisigPda or proposerPubkey' }) }], isError: true }
    }
    const rpc = cluster === 'mainnet-beta' ? RPC_URL : DEVNET_RPC
    const audit = await auditSolanaTreasury({ wallet: multisigPda, proKey: PRO_KEY, rpcUrl: RPC_URL, jupiterApiKey: JUP_KEY })
    const proposal = await buildUnsignedSquadsRebalanceAndMemo({
      multisigPda,
      proposerPubkey,
      vaultIndex,
      canonicalMemoJson: audit.memoDigest,
      rebalanceDirective: {
        primaryTrimMint: audit.rebalancePlan.primaryTrimMint,
        primaryTrimSymbol: audit.rebalancePlan.primaryTrimSymbol,
        recommendedTrimUsd: audit.rebalancePlan.recommendedTrimUsd,
        usdcDeficitUsd: audit.rebalancePlan.usdcDeficitUsd,
        nominalNavUsd: audit.totalUsd.value ?? 0,
        realizableExitNavUsd: audit.realizableExitNavUsd.value ?? audit.totalUsd.value ?? 0,
      },
      rpcUrl: rpc,
      jupiterApiKey: JUP_KEY,
    })
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              auditVerdict: audit.overallVerdict,
              nominalNavUsd: audit.totalUsd,
              realizableExitNavUsd: audit.realizableExitNavUsd,
              liquidityHaircutBps: audit.liquidityHaircutBps,
              rebalancePlan: audit.rebalancePlan,
              canonicalMemoJson: audit.memoDigest,
              proposal,
            },
            null,
            2,
          ),
        },
      ],
    }
  },
)

server.tool(
  'audit_solana_token',
  'Run a zero-hallucination CoinGecko Analyst + Solana RPC Token-2022/xStocks + DEX-vault-excluded top-40 holders + 3-tier Jupiter Swap V2 exit-depth audit ($10K/$50K/$250K) on any Solana SPL mint.',
  {
    mint: z.string().describe('Solana SPL token mint address (base58)'),
  },
  async ({ mint }) => {
    if (!isSolanaPubkey(mint)) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: 'Invalid Solana mint address' }) }], isError: true }
    }
    const report = await auditSolanaToken({ mint, proKey: PRO_KEY, rpcUrl: RPC_URL, jupiterApiKey: JUP_KEY })
    return { content: [{ type: 'text', text: JSON.stringify(report, null, 2) }] }
  },
)

server.tool(
  'draft_memo_attestation',
  'Build an unsigned standalone Solana Memo Program v2 v0 VersionedTransaction stamping any LedgerGuard canonical SHA-256 verdict digest on-chain.',
  {
    payer: z.string().describe('Fee-payer Solana wallet pubkey (base58)'),
    memo: z.string().min(4).max(566).describe('Canonical JSON or pipe-delimited SPL Memo v2 string (<=566 bytes)'),
    cluster: z.enum(['mainnet-beta', 'devnet']).default('mainnet-beta'),
  },
  async ({ payer, memo, cluster }) => {
    if (!isSolanaPubkey(payer)) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: 'Invalid payer pubkey' }) }], isError: true }
    }
    const drafted = await draftUnsignedMemoAttestation({
      payer,
      memo,
      cluster,
      rpcUrl: cluster === 'mainnet-beta' ? RPC_URL : DEVNET_RPC,
    })
    return { content: [{ type: 'text', text: JSON.stringify(drafted, null, 2) }] }
  },
)

server.tool(
  'watch_solana_new_tokens_g4',
  'Stream a bounded real-time sample of CoinGecko Analyst OnchainNewToken (G4) WebSocket launchpad_new / launchpad_graduated / dex_new events on Solana (with CoinGecko new_pools snapshot fallback).',
  {
    durationMs: z.number().int().min(1500).max(6000).default(3500),
    limit: z.number().int().min(1).max(20).default(10),
  },
  async ({ durationMs, limit }) => {
    const res = await sampleSolanaNewTokensG4({ proKey: PRO_KEY, durationMs, limit })
    return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] }
  },
)

const transport = new StdioServerTransport()
await server.connect(transport)
