#!/usr/bin/env node
import { auditSolanaToken, auditSolanaTreasury, isSolanaPubkey } from './treasury-auditor.ts'
import { draftUnsignedMemoAttestation } from './solana-attest.ts'

const [, , cmd, arg1, arg2] = process.argv
const proKey = process.env.COINGECKO_PRO_API_KEY || ''
const rpcUrl = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com'

if (!cmd || cmd === '--help' || cmd === '-h') {
  console.log(`LedgerGuard MCP CLI — Zero-Hallucination Solana Treasury & Token Auditor
Usage:
  npm run cli -- token <SOLANA_MINT>
  npm run cli -- treasury <SOLANA_WALLET>
  npm run cli -- draft-attest <PAYER_PUBKEY> "<MEMO_DIGEST>"

Data provided by CoinGecko API (https://www.coingecko.com/en/api)`)
  process.exit(0)
}

if (cmd === 'token') {
  if (!arg1 || !isSolanaPubkey(arg1)) {
    console.error('Error: valid Solana token mint required')
    process.exit(1)
  }
  const rep = await auditSolanaToken({ mint: arg1, proKey, rpcUrl })
  console.log(JSON.stringify(rep, null, 2))
} else if (cmd === 'treasury') {
  if (!arg1 || !isSolanaPubkey(arg1)) {
    console.error('Error: valid Solana wallet address required')
    process.exit(1)
  }
  const rep = await auditSolanaTreasury({ wallet: arg1, proKey, rpcUrl })
  console.log(JSON.stringify(rep, null, 2))
} else if (cmd === 'draft-attest') {
  if (!arg1 || !isSolanaPubkey(arg1) || !arg2) {
    console.error('Error: payer pubkey and memo text required')
    process.exit(1)
  }
  const tx = await draftUnsignedMemoAttestation({ payer: arg1, memo: arg2, cluster: 'devnet' })
  console.log(JSON.stringify(tx, null, 2))
} else {
  console.error(`Unknown command: ${cmd}`)
  process.exit(1)
}
