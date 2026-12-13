#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { auditSolanaToken, auditSolanaTreasury, isSolanaPubkey } from './treasury-auditor.ts'
import { draftUnsignedMemoAttestation } from './solana-attest.ts'
import { buildCanonicalMemoV2, buildUnsignedSquadsRebalanceAndMemo } from './squads-proposal.ts'

const PRO_KEY = process.env.COINGECKO_PRO_API_KEY || ''
const RPC_URL = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com'
const DEVNET_RPC = process.env.SOLANA_DEVNET_RPC_URL || 'https://api.devnet.solana.com'

const server = new McpServer({
  name: 'ledgerguard-mcp',
  version: '1.1.0',
})

server.tool(
  'audit_solana_token',
  'Run a zero-hallucination CoinGecko Analyst + Solana RPC Token-2022/xStocks & 3-tier exit-depth audit ($10K/$50K/$250K) on any Solana SPL mint.',
  {
    mint: z.string().describe('Solana SPL token mint address (base58)'),
  },
  async ({ mint }) => {
    if (!isSolanaPubkey(mint)) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: 'Invalid Solana mint address' }) }], isError: true }
    }
    const report = await auditSolanaToken({ mint, proKey: PRO_KEY, rpcUrl: RPC_URL })
    return { content: [{ type: 'text', text: JSON.stringify(report, null, 2) }] }
  },
)

server.tool(
  'audit_solana_treasury',
  'Audit a Solana DAO, Squads v4 multisig Vault 0, or SME treasury using CoinGecko Dec 1 Analyst Wallet Balances & PnL endpoints to compute runway, concentration risk, and canonical SHA-256 Memo digest.',
  {
    wallet: z.string().describe('Solana wallet or Squads Vault PDA address (base58)'),
  },
  async ({ wallet }) => {
    if (!isSolanaPubkey(wallet)) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: 'Invalid Solana wallet address' }) }], isError: true }
    }
    const report = await auditSolanaTreasury({ wallet, proKey: PRO_KEY, rpcUrl: RPC_URL })
    return { content: [{ type: 'text', text: JSON.stringify(report, null, 2) }] }
  },
)

server.tool(
  'build_squads_rebalance_proposal',
  'Build an atomic unsigned Solana v0 VersionedTransaction combining Squads v4 vaultTransactionCreate + proposalCreate + canonical <=566-byte SPL Memo v2 SHA-256 audit verdict stamp (zero private keys on server).',
  {
    multisigPda: z.string().describe('Squads v4 Multisig PDA (base58)'),
    proposerPubkey: z.string().describe('Multisig member pubkey with Proposer permission (base58)'),
    vaultIndex: z.number().int().min(0).default(0),
    cluster: z.enum(['devnet', 'mainnet-beta']).default('devnet'),
  },
  async ({ multisigPda, proposerPubkey, vaultIndex, cluster }) => {
    if (!isSolanaPubkey(multisigPda) || !isSolanaPubkey(proposerPubkey)) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: 'Invalid multisigPda or proposerPubkey' }) }], isError: true }
    }
    const rpc = cluster === 'mainnet-beta' ? RPC_URL : DEVNET_RPC
    const audit = await auditSolanaTreasury({ wallet: multisigPda, proKey: PRO_KEY, rpcUrl: rpc })
    const memo = buildCanonicalMemoV2({
      vault: multisigPda,
      verdict: audit.overallVerdict === 'CRITICAL' ? 'REBALANCE_REQUIRED' : audit.overallVerdict,
      navUsd: audit.totalUsd.value ?? 0,
      stablePct: audit.stablecoinRatioPct.value,
      maxConcPct: audit.topHoldingConcentrationPct.value,
      flags: audit.riskyPositions,
      squadsTxIndex: 'next',
      evidenceJson: JSON.stringify(audit),
    })
    const proposal = await buildUnsignedSquadsRebalanceAndMemo({
      multisigPda,
      proposerPubkey,
      vaultIndex,
      canonicalMemoJson: memo.json,
      rpcUrl: rpc,
    })
    return {
      content: [{ type: 'text', text: JSON.stringify({ auditSummary: audit.overallVerdict, memo, proposal }, null, 2) }],
    }
  },
)

server.tool(
  'draft_memo_attestation',
  'Build an unsigned standalone Solana Memo Program v2 transaction stamping any LedgerGuard verdict digest on-chain.',
  {
    payer: z.string().describe('Fee-payer Solana wallet pubkey (base58)'),
    memo: z.string().min(4).max(566).describe('Canonical JSON or pipe-delimited SPL Memo v2 string (<=566 bytes)'),
    cluster: z.enum(['devnet', 'mainnet-beta']).default('devnet'),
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

const transport = new StdioServerTransport()
await server.connect(transport)
