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
  version: '2.2.0',
})

server.tool(
  'audit_squads_treasury',
  'Audit a Squads v4 Multisig PDA (derives Vault 0 + threshold/members/txIndex) or Solana DAO/SME treasury via CoinGecko Dec 1 Wallets API (/balances, /pnl, 30d /transfers burn & runway), Token-2022 xStocks ScaledUiAmountConfig, live Jupiter Swap V2 exit-NAV haircuts, and liquidity-bounded policy tranche sizing.',
  {
    wallet: z.string().describe('Squads v4 Multisig PDA OR Solana Vault/Wallet pubkey (base58)'),
    targetStablePct: z.number().min(5).max(90).optional().describe('Policy target USDC % (default 30)'),
    maxSingleAssetPct: z.number().min(10).max(95).optional().describe('Max single volatile asset % (default 40)'),
    maxSwapHaircutBps: z.number().min(25).max(5000).optional().describe('Max rebalance swap impact in bps before TWAP chunking (default 300)'),
    minRunwayDays: z.number().min(14).max(730).optional().describe('Minimum stablecoin runway days (default 90)'),
  },
  async ({ wallet, targetStablePct, maxSingleAssetPct, maxSwapHaircutBps, minRunwayDays }) => {
    if (!isSolanaPubkey(wallet)) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: 'Invalid Solana pubkey' }) }], isError: true }
    }
    const report = await auditSolanaTreasury({
      wallet,
      proKey: PRO_KEY,
      rpcUrl: RPC_URL,
      jupiterApiKey: JUP_KEY,
      policy: { targetStablePct, maxSingleAssetPct, maxSwapHaircutBps, minRunwayDays },
    })
    return { content: [{ type: 'text', text: JSON.stringify(report, null, 2) }] }
  },
)

server.tool(
  'build_squads_rebalance_proposal',
  'Build an atomic unsigned Solana v0 VersionedTransaction combining Squads v4 vaultTransactionCreate (wrapping a Jupiter swap that needs only the vault signature and has been simulated; on devnet, a governance memo that moves no funds) + proposalCreate + canonical <=566-byte SHA-256 SPL Memo v2 verdict stamp, sized to liquidity-bounded Tranche 1. If no executable swap exists it returns blockedReason and no transaction.',
  {
    multisigPda: z.string().describe('Squads v4 Multisig PDA (base58)'),
    proposerPubkey: z.string().describe('Multisig member pubkey with Proposer permission (base58)'),
    vaultIndex: z.number().int().min(0).default(0),
    cluster: z.enum(['mainnet-beta', 'devnet']).default('mainnet-beta'),
    targetStablePct: z.number().min(5).max(90).optional(),
    maxSingleAssetPct: z.number().min(10).max(95).optional(),
    maxSwapHaircutBps: z.number().min(25).max(5000).optional(),
  },
  async ({ multisigPda, proposerPubkey, vaultIndex, cluster, targetStablePct, maxSingleAssetPct, maxSwapHaircutBps }) => {
    if (!isSolanaPubkey(multisigPda) || !isSolanaPubkey(proposerPubkey)) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: 'Invalid multisigPda or proposerPubkey' }) }], isError: true }
    }
    const rpc = cluster === 'mainnet-beta' ? RPC_URL : DEVNET_RPC
    const audit = await auditSolanaTreasury({
      wallet: multisigPda,
      proKey: PRO_KEY,
      rpcUrl: RPC_URL,
      jupiterApiKey: JUP_KEY,
      policy: { targetStablePct, maxSingleAssetPct, maxSwapHaircutBps },
    })
    const tp = audit.rebalancePlan.tranchePlan
    const proposal = await buildUnsignedSquadsRebalanceAndMemo({
      multisigPda,
      proposerPubkey,
      vaultIndex,
      canonicalMemoJson: audit.memoDigest,
      compactMemoPipe: audit.memoCompactPipe,
      rebalanceDirective: {
        primaryTrimMint: audit.rebalancePlan.primaryTrimMint,
        primaryTrimSymbol: audit.rebalancePlan.primaryTrimSymbol,
        recommendedTrimUsd: tp.tranche1Usd || audit.rebalancePlan.recommendedTrimUsd,
        usdcDeficitUsd: audit.rebalancePlan.usdcDeficitUsd,
        nominalNavUsd: audit.totalUsd.value ?? 0,
        realizableExitNavUsd: audit.realizableExitNavUsd.value ?? audit.totalUsd.value ?? 0,
        trimRawUnits: tp.tranche1RawUnits || audit.rebalancePlan.recommendedTrimRawUnits,
        trancheNumber: 1,
        totalTranches: tp.requiredTranches,
        maxPriceShortfallBps: audit.policy.maxSwapHaircutBps,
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
              policy: audit.policy,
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
  'Run a zero-hallucination CoinGecko Analyst + Solana RPC Token-2022/xStocks + on-chain CLMM/DLMM DEX-vault-excluded top-40 holders + 3-tier Jupiter Swap V2 exit-depth audit ($10K/$50K/$250K) on any Solana SPL mint.',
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
