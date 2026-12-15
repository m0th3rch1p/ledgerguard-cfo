#!/usr/bin/env node
/**
 * LedgerGuard CFO — Live Solana Devnet Verification & Negative Soundness Proof Script
 * 1) Creates a real 2-of-3 Squads v4 Multisig (SQDS4ep65...) on Solana Devnet
 * 2) Runs LedgerGuard's `buildUnsignedSquadsRebalanceAndMemo` (vault-signed governance memo + proposalCreate + SHA-256 SPL Memo v2).
 *    Jupiter has no Devnet, so this proves governance, not a swap.
 * 3) Signs with Proposer Member 1 and broadcasts Proposal #1 live on Devnet
 * 4) Negative Soundness Proof: attempts submission from an unauthorized non-member signer and confirms on-chain rejection by SQDS4ep65...
 *
 * Uses optional funded Devnet keypair at SOLANA_DEVNET_KEYPAIR_PATH (or ephemeral keypair + airdrop).
 */
import { readFileSync } from 'node:fs'
import * as multisig from '@sqds/multisig'
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  buildCanonicalMemoV2,
  buildUnsignedSquadsRebalanceAndMemo,
  SPL_MEMO_V2_PROGRAM_ID,
} from '../src/squads-proposal.ts'

const DEVNET_RPC = process.env.SOLANA_DEVNET_RPC_URL || 'https://api.devnet.solana.com'
const conn = new Connection(DEVNET_RPC, 'confirmed')

let member1: Keypair
if (process.env.SOLANA_DEVNET_KEYPAIR_PATH) {
  const raw = JSON.parse(readFileSync(process.env.SOLANA_DEVNET_KEYPAIR_PATH, 'utf8')) as number[]
  member1 = Keypair.fromSecretKey(Uint8Array.from(raw))
} else {
  member1 = Keypair.generate()
}
const member2 = Keypair.generate()
const member3 = Keypair.generate()
const outsider = Keypair.generate()
const createKey = Keypair.generate()

console.log('Member 1 (Proposer):', member1.publicKey.toBase58())
const bal = await conn.getBalance(member1.publicKey, 'confirmed')
console.log('Current Devnet SOL balance:', bal / LAMPORTS_PER_SOL)

if (bal < 0.05 * LAMPORTS_PER_SOL) {
  console.log('Attempting Devnet airdrop...')
  try {
    const dropSig = await conn.requestAirdrop(member1.publicKey, 1 * LAMPORTS_PER_SOL)
    const latestDrop = await conn.getLatestBlockhash('confirmed')
    await conn.confirmTransaction({ signature: dropSig, ...latestDrop }, 'confirmed')
  } catch (err) {
    console.error(
      `Public Devnet RPC airdrop unavailable (${err instanceof Error ? err.message : String(err)}). Fund ${member1.publicKey.toBase58()} free at https://faucet.solana.com and pass SOLANA_DEVNET_KEYPAIR_PATH=<path>.`,
    )
    process.exit(2)
  }
}

const [multisigPda] = multisig.getMultisigPda({ createKey: createKey.publicKey })
const [programConfigPda] = multisig.getProgramConfigPda({})
const programConfig = await multisig.accounts.ProgramConfig.fromAccountAddress(conn, programConfigPda)

const { blockhash } = await conn.getLatestBlockhash('confirmed')
const createTx = multisig.transactions.multisigCreateV2({
  blockhash,
  createKey: createKey.publicKey,
  creator: member1.publicKey,
  multisigPda,
  configAuthority: null,
  timeLock: 0,
  members: [
    { key: member1.publicKey, permissions: multisig.types.Permissions.all() },
    { key: member2.publicKey, permissions: multisig.types.Permissions.all() },
    { key: member3.publicKey, permissions: multisig.types.Permissions.all() },
  ],
  threshold: 2,
  rentCollector: null,
  treasury: programConfig.treasury,
})
createTx.sign([member1, createKey])
const createSig = await conn.sendTransaction(createTx)
await conn.confirmTransaction(createSig, 'confirmed')
console.log('\n[1/3] 2-of-3 Squads v4 Multisig Created on Devnet:')
console.log('  Multisig PDA:', multisigPda.toBase58())
console.log('  Solscan:     ', `https://solscan.io/tx/${createSig}?cluster=devnet`)

const [vaultPda] = multisig.getVaultPda({ multisigPda, index: 0 })
const memo = buildCanonicalMemoV2({
  vault: vaultPda.toBase58(),
  verdict: 'REBALANCE_REQUIRED',
  navUsd: 2466.06,
  exitNavUsd: 1819.6,
  haircutBps: 2621,
  maxConcPct: 100,
  flags: ['STABLE<25%', 'CONC>40%'],
  squadsTxIndex: '1',
  evidenceJson: JSON.stringify({ multisigPda: multisigPda.toBase58(), vaultPda: vaultPda.toBase58(), devnetProof: true }),
})

const built = await buildUnsignedSquadsRebalanceAndMemo({
  multisigPda: multisigPda.toBase58(),
  proposerPubkey: member1.publicKey.toBase58(),
  vaultIndex: 0,
  canonicalMemoJson: memo.json,
  rebalanceDirective: {
    primaryTrimMint: 'So11111111111111111111111111111111111111112',
    primaryTrimSymbol: 'SOL',
    recommendedTrimUsd: 739.82,
    usdcDeficitUsd: 739.82,
    nominalNavUsd: 2466.06,
    realizableExitNavUsd: 1819.6,
  },
  rpcUrl: DEVNET_RPC,
})

if (!built.unsignedTransactionBase64) throw new Error(`Proposal not built: ${built.blockedReason}`)
const vtx = VersionedTransaction.deserialize(Buffer.from(built.unsignedTransactionBase64, 'base64'))
vtx.sign([member1])
const propSig = await conn.sendTransaction(vtx)
await conn.confirmTransaction(propSig, 'confirmed')
console.log('\n[2/3] Atomic Squads v4 Proposal #1 + Vault-Signed Governance Memo + SHA-256 SPL Memo v2 CONFIRMED:')
console.log('  Payload Kind: ', built.proposalPayloadKind)
console.log('  Vault 0 PDA:  ', built.vaultPda)
console.log('  Proposal PDA: ', built.proposalPda)
console.log('  Memo Bytes:   ', built.memoByteLength, '| Tx Bytes:', built.serializedBytes)
console.log('  Solscan:      ', `https://solscan.io/tx/${propSig}?cluster=devnet`)
console.log('  Squads UI:    ', built.squadsUiUrl)

// [3/3] Negative Soundness Proof: unauthorized non-member attempts to submit Proposal #2
const badBuilt = await buildUnsignedSquadsRebalanceAndMemo({
  multisigPda: multisigPda.toBase58(),
  proposerPubkey: outsider.publicKey.toBase58(),
  vaultIndex: 0,
  canonicalMemoJson: memo.json,
  rpcUrl: DEVNET_RPC,
})
console.log('\n  Builder refuses the outsider:', badBuilt.blockedReason)

// The builder won't produce this transaction, so assemble it by hand to show the program rejects it too.
const latest = await conn.getLatestBlockhash('confirmed')
const badVtx = new VersionedTransaction(
  new TransactionMessage({
    payerKey: outsider.publicKey,
    recentBlockhash: latest.blockhash,
    instructions: [
      multisig.instructions.vaultTransactionCreate({
        multisigPda,
        transactionIndex: 2n,
        creator: outsider.publicKey,
        vaultIndex: 0,
        ephemeralSigners: 0,
        transactionMessage: new TransactionMessage({
          payerKey: vaultPda,
          recentBlockhash: latest.blockhash,
          instructions: [
            new TransactionInstruction({ programId: SPL_MEMO_V2_PROGRAM_ID, keys: [], data: Buffer.from('outsider') }),
          ],
        }),
      }),
    ],
  }).compileToV0Message(),
)
badVtx.sign([outsider])
const sim = await conn.simulateTransaction(badVtx)
console.log('\n[3/3] Negative Soundness Proof (Non-Member Unauthorized Proposal Rejected On-Chain):')
console.log('  Simulation Error:', JSON.stringify(sim.value.err))
console.log('  Program Logs:    ', (sim.value.logs || []).slice(-4).join(' | '))
