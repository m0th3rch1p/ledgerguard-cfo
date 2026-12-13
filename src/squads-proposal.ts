import { createHash } from 'node:crypto'
import * as multisig from '@sqds/multisig'
import {
  Connection,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'

export const SPL_MEMO_V2_PROGRAM_ID = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')

export interface CanonicalVerdictPayload {
  v: 'lg-v1'
  vault: string
  verdict: 'HEALTHY' | 'CONCENTRATED' | 'CRITICAL' | 'REBALANCE_REQUIRED'
  nav_usd: string
  stable_pct: string
  max_conc_bps: number
  flags: string[]
  sqds_tx: string
  ts: number
  ev_sha256: string
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex')
}

/**
 * Produces deterministic key-sorted canonical JSON for SPL Memo v2 (unsigned instruction max 566 bytes).
 */
export function buildCanonicalMemoV2(params: {
  vault: string
  verdict: CanonicalVerdictPayload['verdict']
  navUsd: number
  stablePct: number | null
  maxConcPct: number | null
  flags: string[]
  squadsTxIndex: string
  evidenceJson: string
  tsSec?: number
}): { json: string; compactPipe: string; byteLength: number; evSha256: string } {
  const evSha256 = sha256Hex(params.evidenceJson)
  const ts = params.tsSec ?? Math.floor(Date.now() / 1000)
  const maxConcBps = Math.round((params.maxConcPct ?? 0) * 100)
  const payload: Record<string, unknown> = {
    ev_sha256: evSha256,
    flags: params.flags.slice(0, 4).map((f) => f.slice(0, 24)),
    max_conc_bps: maxConcBps,
    nav_usd: params.navUsd.toFixed(2),
    sqds_tx: params.squadsTxIndex,
    stable_pct: params.stablePct !== null ? params.stablePct.toFixed(1) : 'na',
    ts,
    v: 'lg-v1',
    vault: params.vault,
    verdict: params.verdict,
  }
  const sortedKeys = Object.keys(payload).sort()
  const canonical: Record<string, unknown> = {}
  for (const k of sortedKeys) canonical[k] = payload[k]
  const json = JSON.stringify(canonical)
  const byteLength = Buffer.byteLength(json, 'utf8')
  if (byteLength > 566) {
    throw new Error(`SPL Memo v2 payload exceeds 566-byte unsigned limit (${byteLength}B)`)
  }
  const compactPipe = `LG1|V:${params.verdict}|T:${ts}|NAV:${Math.round(params.navUsd)}|MC:${maxConcBps}|SQ:${params.squadsTxIndex}|H:${evSha256.slice(0, 32)}`
  return { json, compactPipe, byteLength, evSha256 }
}

/**
 * Builds an atomic unsigned Solana v0 VersionedTransaction combining:
 * 1. Squads v4 vaultTransactionCreate (wrapping vault rebalance/memo transfer instructions)
 * 2. Squads v4 proposalCreate (Active proposal ready for multisig signers)
 * 3. SPL Memo v2 canonical SHA-256 audit verdict stamp (keys: [], <= 566 bytes)
 * Zero private keys ever touch the server.
 */
export async function buildUnsignedSquadsRebalanceAndMemo(params: {
  multisigPda: string
  proposerPubkey: string
  vaultIndex?: number
  canonicalMemoJson: string
  innerInstructions?: TransactionInstruction[]
  rpcUrl?: string
}) {
  const connection = new Connection(params.rpcUrl || 'https://api.mainnet-beta.solana.com', 'confirmed')
  const multisigPda = new PublicKey(params.multisigPda)
  const proposerPubkey = new PublicKey(params.proposerPubkey)
  const vaultIndex = params.vaultIndex ?? 0

  const [vaultPda] = multisig.getVaultPda({ multisigPda, index: vaultIndex })

  // Fetch live Squads v4 multisig transactionIndex; fall back cleanly to index 1n on devnet/uninitialized PDAs for deterministic dry-run preview
  let nextTxIndex = 1n
  let multisigLiveOnchain = false
  try {
    const msAccount = await multisig.accounts.Multisig.fromAccountAddress(connection, multisigPda)
    nextTxIndex = BigInt(Number(msAccount.transactionIndex) + 1)
    multisigLiveOnchain = true
  } catch {
    nextTxIndex = 1n
  }

  const { blockhash } = await connection.getLatestBlockhash('confirmed')

  // Default inner instruction if no Jupiter swap instructions supplied: deterministic 0-lamport vault self-ping + memo marker
  const innerIxs =
    params.innerInstructions && params.innerInstructions.length > 0
      ? params.innerInstructions
      : [
          SystemProgram.transfer({
            fromPubkey: vaultPda,
            toPubkey: vaultPda,
            lamports: 0,
          }),
        ]

  const innerMessage = new TransactionMessage({
    payerKey: vaultPda,
    recentBlockhash: blockhash,
    instructions: innerIxs,
  })

  const ixVaultTx = multisig.instructions.vaultTransactionCreate({
    multisigPda,
    transactionIndex: nextTxIndex,
    creator: proposerPubkey,
    vaultIndex,
    ephemeralSigners: 0,
    transactionMessage: innerMessage,
    memo: 'LedgerGuard MCP deterministic treasury rebalance proposal',
  })

  const ixProposal = multisig.instructions.proposalCreate({
    multisigPda,
    transactionIndex: nextTxIndex,
    creator: proposerPubkey,
    isDraft: false,
  })

  const memoBytes = Buffer.from(params.canonicalMemoJson, 'utf8')
  if (memoBytes.length > 566) {
    throw new Error(`SPL Memo v2 exceeds 566-byte limit (${memoBytes.length}B)`)
  }
  const ixMemo = new TransactionInstruction({
    programId: SPL_MEMO_V2_PROGRAM_ID,
    keys: [],
    data: memoBytes,
  })

  const outerMsg = new TransactionMessage({
    payerKey: proposerPubkey,
    recentBlockhash: blockhash,
    instructions: [ixVaultTx, ixProposal, ixMemo],
  }).compileToV0Message()

  const unsignedTx = new VersionedTransaction(outerMsg)
  const serialized = unsignedTx.serialize()
  if (serialized.length > 1232) {
    throw new Error(`Serialized v0 tx (${serialized.length}B) exceeds 1232-byte Solana packet ceiling`)
  }

  const [transactionPda] = multisig.getTransactionPda({ multisigPda, index: nextTxIndex })
  const [proposalPda] = multisig.getProposalPda({ multisigPda, transactionIndex: nextTxIndex })

  return {
    multisigPda: multisigPda.toBase58(),
    multisigLiveOnchain,
    vaultPda: vaultPda.toBase58(),
    transactionIndex: nextTxIndex.toString(),
    transactionPda: transactionPda.toBase58(),
    proposalPda: proposalPda.toBase58(),
    squadsUiUrl: `https://app.squads.so/squads/${vaultPda.toBase58()}/transactions/${transactionPda.toBase58()}`,
    unsignedTransactionBase64: Buffer.from(serialized).toString('base64'),
    serializedBytes: serialized.length,
    memoByteLength: memoBytes.length,
    recentBlockhash: blockhash,
  }
}
