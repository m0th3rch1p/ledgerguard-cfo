import {
  Connection,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'

export const MEMO_PROGRAM_ID = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')

export interface DraftedAttestationTx {
  cluster: 'devnet' | 'mainnet-beta'
  payer: string
  memo: string
  recentBlockhash: string
  serializedTxBase64: string
  instructions: Array<{ programId: string; dataUtf8: string }>
}

export function buildMemoInstruction(memo: string, signer: PublicKey): TransactionInstruction {
  const truncated = memo.slice(0, 220)
  return new TransactionInstruction({
    programId: MEMO_PROGRAM_ID,
    keys: [{ pubkey: signer, isSigner: true, isWritable: false }],
    data: Buffer.from(truncated, 'utf8'),
  })
}

/**
 * Builds an unsigned Solana Memo VersionedTransaction ready for client signing (Squads, Phantom,
 * Solflare, or Solana Actions / Blinks) so no private key ever enters the agent prompt.
 */
export async function draftUnsignedMemoAttestation(params: {
  payer: string
  memo: string
  cluster?: 'devnet' | 'mainnet-beta'
  rpcUrl?: string
}): Promise<DraftedAttestationTx> {
  const cluster = params.cluster || 'devnet'
  const rpc =
    params.rpcUrl ||
    (cluster === 'mainnet-beta' ? 'https://api.mainnet-beta.solana.com' : 'https://api.devnet.solana.com')
  const conn = new Connection(rpc, 'confirmed')
  const payerKey = new PublicKey(params.payer)
  const { blockhash } = await conn.getLatestBlockhash('confirmed')
  const cleanMemo = params.memo.slice(0, 220)

  const ix = buildMemoInstruction(cleanMemo, payerKey)
  const msg = new TransactionMessage({
    payerKey,
    recentBlockhash: blockhash,
    instructions: [ix],
  }).compileToLegacyMessage()

  const tx = new VersionedTransaction(msg)
  const serializedTxBase64 = Buffer.from(tx.serialize()).toString('base64')

  return {
    cluster,
    payer: payerKey.toBase58(),
    memo: cleanMemo,
    recentBlockhash: blockhash,
    serializedTxBase64,
    instructions: [{ programId: MEMO_PROGRAM_ID.toBase58(), dataUtf8: cleanMemo }],
  }
}

/**
 * Optional server-side Devnet attester (strictly Devnet, using env keypair) for live verifiable Solscan stamps.
 */
export async function broadcastDevnetAttestation(params: {
  memo: string
  secretKeyJson: string
  rpcUrl?: string
}): Promise<{ signature: string; solscanUrl: string; memo: string }> {
  const secretBytes = Uint8Array.from(JSON.parse(params.secretKeyJson) as number[])
  const signer = Keypair.fromSecretKey(secretBytes)
  const conn = new Connection(params.rpcUrl || 'https://api.devnet.solana.com', 'confirmed')
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed')
  const cleanMemo = params.memo.slice(0, 220)

  const ix = buildMemoInstruction(cleanMemo, signer.publicKey)
  const msg = new TransactionMessage({
    payerKey: signer.publicKey,
    recentBlockhash: blockhash,
    instructions: [ix],
  }).compileToLegacyMessage()

  const tx = new VersionedTransaction(msg)
  tx.sign([signer])
  const signature = await conn.sendTransaction(tx)
  await conn.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed')

  return {
    signature,
    solscanUrl: `https://solscan.io/tx/${signature}?cluster=devnet`,
    memo: cleanMemo,
  }
}
