#!/usr/bin/env node
/**
 * Ephemeral Solana Devnet Proof Script:
 * Creates a real Squads v4 Multisig (1-of-1 test proposer) on Solana Devnet,
 * runs LedgerGuard's atomic `buildUnsignedSquadsRebalanceAndMemo` builder,
 * signs & broadcasts the combined `vaultTransactionCreate + proposalCreate + SPL Memo v2` v0 tx,
 * and prints verifiable Devnet Solscan + Squads v4 PDA proof URLs.
 *
 * Strictly Devnet-only using an ephemeral keypair — never touches mainnet or commits private keys.
 */
import * as multisig from '@sqds/multisig'
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, VersionedTransaction } from '@solana/web3.js'
import { buildCanonicalMemoV2, buildUnsignedSquadsRebalanceAndMemo } from '../src/squads-proposal.ts'

const DEVNET_RPC = process.env.SOLANA_DEVNET_RPC_URL || 'https://api.devnet.solana.com'
const conn = new Connection(DEVNET_RPC, 'confirmed')

const creator = Keypair.generate()
const createKey = Keypair.generate()
console.log('Ephemeral Devnet Proposer:', creator.publicKey.toBase58())

console.log('Requesting 1 SOL Devnet airdrop...')
const dropSig = await conn.requestAirdrop(creator.publicKey, 1 * LAMPORTS_PER_SOL)
const latestDrop = await conn.getLatestBlockhash('confirmed')
await conn.confirmTransaction({ signature: dropSig, ...latestDrop }, 'confirmed')

const [multisigPda] = multisig.getMultisigPda({ createKey: createKey.publicKey })
const [programConfigPda] = multisig.getProgramConfigPda({})
const programConfig = await multisig.accounts.ProgramConfig.fromAccountAddress(conn, programConfigPda)

const { blockhash } = await conn.getLatestBlockhash('confirmed')
const createTx = multisig.transactions.multisigCreateV2({
  blockhash,
  createKey: createKey.publicKey,
  creator: creator.publicKey,
  multisigPda,
  configAuthority: null,
  timeLock: 0,
  members: [{ key: creator.publicKey, permissions: multisig.types.Permissions.all() }],
  threshold: 1,
  rentCollector: null,
  treasury: programConfig.treasury,
})
createTx.sign([creator, createKey])
const createSig = await conn.sendTransaction(createTx)
await conn.confirmTransaction(createSig, 'confirmed')
console.log('Squads v4 Multisig Created on Devnet!')
console.log('  Multisig PDA:', multisigPda.toBase58())
console.log('  Create Tx:   ', `https://solscan.io/tx/${createSig}?cluster=devnet`)

const [vaultPda] = multisig.getVaultPda({ multisigPda, index: 0 })
const memo = buildCanonicalMemoV2({
  vault: vaultPda.toBase58(),
  verdict: 'REBALANCE_REQUIRED',
  navUsd: 1482500.42,
  exitNavUsd: 1391040.18,
  haircutBps: 617,
  maxConcPct: 64.2,
  flags: ['CONC>40%', 'STABLE<25%'],
  squadsTxIndex: '1',
  evidenceJson: JSON.stringify({ multisigPda: multisigPda.toBase58(), vaultPda: vaultPda.toBase58(), demo: true }),
})

const built = await buildUnsignedSquadsRebalanceAndMemo({
  multisigPda: multisigPda.toBase58(),
  proposerPubkey: creator.publicKey.toBase58(),
  vaultIndex: 0,
  canonicalMemoJson: memo.json,
  rpcUrl: DEVNET_RPC,
})

const vtx = VersionedTransaction.deserialize(Buffer.from(built.unsignedTransactionBase64, 'base64'))
vtx.sign([creator])
const propSig = await conn.sendTransaction(vtx)
await conn.confirmTransaction(propSig, 'confirmed')

console.log('\nATOMIC SQUADS V4 PROPOSAL #1 + SHA-256 SPL MEMO V2 CONFIRMED ON DEVNET!')
console.log('  Multisig PDA:  ', built.multisigPda)
console.log('  Vault 0 PDA:   ', built.vaultPda)
console.log('  Proposal PDA:  ', built.proposalPda)
console.log('  Memo Bytes:    ', built.memoByteLength)
console.log('  Tx Bytes:      ', built.serializedBytes)
console.log('  Solscan Proof: ', `https://solscan.io/tx/${propSig}?cluster=devnet`)
console.log('  Squads UI URL: ', built.squadsUiUrl)
