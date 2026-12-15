#!/usr/bin/env node
import { auditSolanaToken, auditSolanaTreasury, isSolanaPubkey } from './treasury-auditor.ts'
import { draftUnsignedMemoAttestation } from './solana-attest.ts'
import { buildUnsignedSquadsRebalanceAndMemo } from './squads-proposal.ts'

const [, , cmd, arg1, arg2, arg3] = process.argv
const proKey = process.env.COINGECKO_PRO_API_KEY || ''
const jupiterApiKey = process.env.JUPITER_API_KEY || ''
const rpcUrl = process.env.SOLANA_RPC_URL || 'https://solana-rpc.publicnode.com'
const devnetRpc = process.env.SOLANA_DEVNET_RPC_URL || 'https://api.devnet.solana.com'

if (!cmd || cmd === '--help' || cmd === '-h') {
  console.log(`LedgerGuard CFO CLI — Autonomous Squads v4 Multisig Treasury & Exit-NAV Proposal MCP
Usage:
  npm run cli -- treasury <SQUADS_MULTISIG_OR_VAULT_PUBKEY>
  npm run cli -- squads-propose <MULTISIG_PDA> <PROPOSER_PUBKEY> [mainnet-beta|devnet]
  npm run cli -- token <SOLANA_MINT>
  npm run cli -- draft-attest <PAYER_PUBKEY> "<MEMO_DIGEST>"

Data provided by CoinGecko API (https://www.coingecko.com/en/api)`)
  process.exit(0)
}

if (cmd === 'treasury') {
  if (!arg1 || !isSolanaPubkey(arg1)) {
    console.error('Error: valid Squads multisig PDA or Solana vault address required')
    process.exit(1)
  }
  const rep = await auditSolanaTreasury({ wallet: arg1, proKey, rpcUrl, jupiterApiKey })
  console.log(JSON.stringify(rep, null, 2))
} else if (cmd === 'squads-propose') {
  if (!arg1 || !isSolanaPubkey(arg1) || !arg2 || !isSolanaPubkey(arg2)) {
    console.error('Error: valid multisigPda and proposerPubkey required')
    process.exit(1)
  }
  const cluster = arg3 === 'devnet' ? 'devnet' : 'mainnet-beta'
  const activeRpc = cluster === 'mainnet-beta' ? rpcUrl : devnetRpc
  const audit = await auditSolanaTreasury({ wallet: arg1, proKey, rpcUrl, jupiterApiKey })
  const tp = audit.rebalancePlan.tranchePlan
  const proposal = await buildUnsignedSquadsRebalanceAndMemo({
    multisigPda: arg1,
    proposerPubkey: arg2,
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
    rpcUrl: activeRpc,
    jupiterApiKey,
  })
  console.log(
    JSON.stringify(
      { auditVerdict: audit.overallVerdict, policy: audit.policy, rebalancePlan: audit.rebalancePlan, proposal },
      null,
      2,
    ),
  )
} else if (cmd === 'token') {
  if (!arg1 || !isSolanaPubkey(arg1)) {
    console.error('Error: valid Solana token mint required')
    process.exit(1)
  }
  const rep = await auditSolanaToken({ mint: arg1, proKey, rpcUrl, jupiterApiKey })
  console.log(JSON.stringify(rep, null, 2))
} else if (cmd === 'draft-attest') {
  if (!arg1 || !isSolanaPubkey(arg1) || !arg2) {
    console.error('Error: payer pubkey and memo text required')
    process.exit(1)
  }
  const tx = await draftUnsignedMemoAttestation({ payer: arg1, memo: arg2, cluster: 'mainnet-beta', rpcUrl })
  console.log(JSON.stringify(tx, null, 2))
} else {
  console.error(`Unknown command: ${cmd}`)
  process.exit(1)
}
