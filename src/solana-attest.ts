import { Buffer } from 'node:buffer'
import {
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
  memoByteLength: number
  recentBlockhash: string
  serializedTxBase64: string
  instructions: Array<{ programId: string; dataUtf8: string }>
}

async function fetchBlockhash(cluster: 'devnet' | 'mainnet-beta', rpcUrl?: string): Promise<string> {
  const rawList =
    cluster === 'devnet'
      ? [rpcUrl, 'https://solana-devnet-rpc.publicnode.com', 'https://api.devnet.solana.com']
      : [rpcUrl, 'https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com']
  const candidates = Array.from(new Set(rawList.filter((u): u is string => Boolean(u))))
  let lastErr = 'no rpc responded'
  for (const url of candidates) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'getLatestBlockhash',
          params: [{ commitment: 'confirmed' }],
        }),
      })
      if (!res.ok) {
        lastErr = `${url} -> HTTP ${res.status}`
        continue
      }
      const j: any = await res.json()
      const bh = j?.result?.value?.blockhash
      if (typeof bh === 'string' && bh.length > 20) return bh
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err)
    }
  }
  throw new Error(`Failed to fetch Solana blockhash: ${lastErr}`)
}

/**
 * Builds an SPL Memo v2 instruction.
 * Uses unsigned keys: [] for canonical JSON payloads (>200B, up to 566 UTF-8 bytes)
 * and explicit payer signer verification for compact pipe digests (<=200B).
 */
export function buildMemoInstruction(memo: string, signer: PublicKey): TransactionInstruction {
  const bytes = Buffer.from(memo, 'utf8')
  const trimmed = bytes.length > 566 ? bytes.subarray(0, 566) : bytes
  const keys = trimmed.length <= 200 ? [{ pubkey: signer, isSigner: true, isWritable: false }] : []
  return new TransactionInstruction({
    programId: MEMO_PROGRAM_ID,
    keys,
    data: trimmed,
  })
}

/**
 * Builds an unsigned Solana Memo v0 VersionedTransaction ready for client signing (Squads, Phantom,
 * Solflare, or Solana Actions v2.2 Blinks) so no private key ever enters the agent or server.
 */
export async function draftUnsignedMemoAttestation(params: {
  payer: string
  memo: string
  cluster?: 'devnet' | 'mainnet-beta'
  rpcUrl?: string
}): Promise<DraftedAttestationTx> {
  const cluster = params.cluster || 'mainnet-beta'
  const payerKey = new PublicKey(params.payer)
  const blockhash = await fetchBlockhash(cluster, params.rpcUrl)

  const rawBytes = Buffer.from(params.memo, 'utf8')
  const cleanMemo = rawBytes.length > 566 ? rawBytes.subarray(0, 566).toString('utf8') : params.memo
  const ix = buildMemoInstruction(cleanMemo, payerKey)
  const msg = new TransactionMessage({
    payerKey,
    recentBlockhash: blockhash,
    instructions: [ix],
  }).compileToV0Message()

  const tx = new VersionedTransaction(msg)
  const serializedTxBase64 = Buffer.from(tx.serialize()).toString('base64')

  return {
    cluster,
    payer: payerKey.toBase58(),
    memo: cleanMemo,
    memoByteLength: Buffer.byteLength(cleanMemo, 'utf8'),
    recentBlockhash: blockhash,
    serializedTxBase64,
    instructions: [{ programId: MEMO_PROGRAM_ID.toBase58(), dataUtf8: cleanMemo }],
  }
}
