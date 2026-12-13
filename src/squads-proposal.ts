import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import * as multisig from '@sqds/multisig'
import {
  AddressLookupTableAccount,
  Connection,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'

export const SPL_MEMO_V2_PROGRAM_ID = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')
export const SQUADS_V4_PROGRAM_ID = new PublicKey('SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf')

export interface CanonicalVerdictPayload {
  v: 'lg-v1'
  vault: string
  verdict: 'HEALTHY' | 'CONCENTRATED' | 'CRITICAL' | 'REBALANCE_REQUIRED'
  nav_usd: string
  exit_usd: string
  haircut_bps: number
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
 * Produces deterministic key-sorted canonical JSON for SPL Memo v2 (strictly <= 566 bytes unsigned).
 * Matches the ~347-byte canonical verdict format with Nominal NAV, Realizable Exit NAV, Haircut BPS,
 * Max Concentration BPS, Squads tx index, and SHA-256 evidence digest.
 */
export function buildCanonicalMemoV2(params: {
  vault: string
  verdict: CanonicalVerdictPayload['verdict']
  navUsd: number
  exitNavUsd?: number
  haircutBps?: number
  maxConcPct: number | null
  flags: string[]
  squadsTxIndex: string
  evidenceJson: string
  tsSec?: number
}): { json: string; compactPipe: string; byteLength: number; evSha256: string } {
  const evSha256 = sha256Hex(params.evidenceJson)
  const ts = params.tsSec ?? Math.floor(Date.now() / 1000)
  const maxConcBps = Math.round((params.maxConcPct ?? 0) * 100)
  const exitUsd = params.exitNavUsd ?? params.navUsd
  const haircutBps =
    params.haircutBps ??
    (params.navUsd > 0 ? Math.max(0, Math.round(((params.navUsd - exitUsd) / params.navUsd) * 10000)) : 0)

  const payload: Record<string, unknown> = {
    ev_sha256: evSha256,
    exit_usd: exitUsd.toFixed(2),
    flags: params.flags.slice(0, 3).map((f) => f.slice(0, 20)),
    haircut_bps: haircutBps,
    max_conc_bps: maxConcBps,
    nav_usd: params.navUsd.toFixed(2),
    sqds_tx: params.squadsTxIndex,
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
  const compactPipe = `LG1|V:${params.verdict}|T:${ts}|NAV:${Math.round(params.navUsd)}|EXIT:${Math.round(exitUsd)}|HB:${haircutBps}|MC:${maxConcBps}|SQ:${params.squadsTxIndex}|H:${evSha256.slice(0, 32)}`
  return { json, compactPipe, byteLength, evSha256 }
}

export interface ResolvedSquadsInfo {
  isSquadsMultisig: boolean
  inputAddress: string
  multisigPda: string | null
  vaultPda: string
  vaultIndex: number
  threshold: number | null
  membersCount: number | null
  transactionIndex: string | null
  staleTransactionIndex: string | null
}

/**
 * Inspects an arbitrary Solana pubkey on RPC: if owned by Squads v4 (SQDS4ep65...),
 * parses live multisig threshold/members/transactionIndex and deterministically derives Vault 0 PDA.
 */
export async function resolveSquadsMultisigOrVault(params: {
  address: string
  vaultIndex?: number
  rpcUrl?: string
}): Promise<ResolvedSquadsInfo> {
  const vaultIndex = params.vaultIndex ?? 0
  const rpcCandidates = Array.from(
    new Set([params.rpcUrl, 'https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'].filter(Boolean)),
  ) as string[]
  const pubkey = new PublicKey(params.address)

  for (const rpc of rpcCandidates) {
    try {
      const res = await fetch(rpc, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'getAccountInfo',
          params: [params.address, { encoding: 'base64', commitment: 'confirmed' }],
        }),
      })
      if (!res.ok) continue
      const j: any = await res.json()
      const val = j?.result?.value
      if (!val) continue
      if (String(val.owner || '') === SQUADS_V4_PROGRAM_ID.toBase58()) {
        const b64 = Array.isArray(val.data) ? val.data[0] : ''
        const buf = Buffer.from(b64, 'base64')
        const [msAccount] = multisig.accounts.Multisig.deserialize(buf)
        const [vaultPda] = multisig.getVaultPda({ multisigPda: pubkey, index: vaultIndex })
        return {
          isSquadsMultisig: true,
          inputAddress: params.address,
          multisigPda: pubkey.toBase58(),
          vaultPda: vaultPda.toBase58(),
          vaultIndex,
          threshold: Number(msAccount.threshold),
          membersCount: Array.isArray(msAccount.members) ? msAccount.members.length : null,
          transactionIndex: msAccount.transactionIndex.toString(),
          staleTransactionIndex: msAccount.staleTransactionIndex.toString(),
        }
      }
      // Confirmed non-Squads account -> treat directly as vault/wallet
      break
    } catch {
      // try next RPC
    }
  }

  return {
    isSquadsMultisig: false,
    inputAddress: params.address,
    multisigPda: null,
    vaultPda: params.address,
    vaultIndex,
    threshold: null,
    membersCount: null,
    transactionIndex: null,
    staleTransactionIndex: null,
  }
}

/**
 * Builds an atomic unsigned Solana v0 VersionedTransaction combining:
 * 1. Squads v4 vaultTransactionCreate (wrapping vault rebalance/memo instructions)
 * 2. Squads v4 proposalCreate (Active immediately for multisig signers)
 * 3. SPL Memo v2 canonical SHA-256 audit verdict stamp (keys: [], <= 566 bytes)
 * Zero private keys ever touch the server.
 */
async function fetchRecentBlockhash(rpcUrl: string): Promise<string> {
  const isDevnet = rpcUrl.includes('devnet')
  const candidates = Array.from(
    new Set(
      isDevnet
        ? [rpcUrl, 'https://solana-devnet-rpc.publicnode.com', 'https://api.devnet.solana.com']
        : [rpcUrl, 'https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'],
    ),
  )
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

export async function buildUnsignedSquadsRebalanceAndMemo(params: {
  multisigPda: string
  proposerPubkey: string
  vaultIndex?: number
  canonicalMemoJson: string
  rebalanceDirective?: {
    primaryTrimMint: string | null
    primaryTrimSymbol: string | null
    recommendedTrimUsd: number
    usdcDeficitUsd: number
    nominalNavUsd: number
    realizableExitNavUsd: number
    trimRawUnits?: string | null
  }
  innerInstructions?: TransactionInstruction[]
  innerLookupTables?: AddressLookupTableAccount[]
  rpcUrl?: string
  jupiterApiKey?: string
}) {
  const rpcUrl = params.rpcUrl || 'https://solana-rpc.publicnode.com'
  const isDevnet = rpcUrl.includes('devnet')
  const multisigPda = new PublicKey(params.multisigPda)
  const proposerPubkey = new PublicKey(params.proposerPubkey)
  const vaultIndex = params.vaultIndex ?? 0

  const [vaultPda] = multisig.getVaultPda({ multisigPda, index: vaultIndex })

  const resolved = await resolveSquadsMultisigOrVault({
    address: params.multisigPda,
    vaultIndex,
    rpcUrl,
  })
  const nextTxIndex =
    resolved.isSquadsMultisig && resolved.transactionIndex !== null
      ? BigInt(Number(resolved.transactionIndex) + 1)
      : 1n
  const multisigLiveOnchain = resolved.isSquadsMultisig

  const blockhash = await fetchRecentBlockhash(rpcUrl)

  // Construct real inner vault instructions:
  // 1) Caller-supplied instructions if provided
  // 2) On Mainnet when rebalance trim target exists: attempt compact single-hop Jupiter Swap V2 direct-route swap
  //    (fitting within the 1,232B Solana v0 packet ceiling alongside proposalCreate + SPL Memo v2)
  // 3) Fallback / Devnet: Vault-0-signed SPL Memo v2 Governance Execution Directive (NEVER a hollow 0-lamport self-transfer!)
  let proposalPayloadKind: 'atomic_jupiter_swap' | 'vault_signed_rebalance_order' | 'custom_inner_ixs' =
    'vault_signed_rebalance_order'
  let innerDirective: string | null = null
  let innerIxs: TransactionInstruction[] = []

  if (params.innerInstructions && params.innerInstructions.length > 0) {
    innerIxs = params.innerInstructions
    proposalPayloadKind = 'custom_inner_ixs'
  } else {
    const dir = params.rebalanceDirective
    let attemptedJupiterSwapIxs: TransactionInstruction[] | null = null

    if (
      !isDevnet &&
      dir?.primaryTrimMint &&
      dir.trimRawUnits &&
      /^\d+$/.test(dir.trimRawUnits) &&
      dir.trimRawUnits !== '0'
    ) {
      try {
        const headers: Record<string, string> = { Accept: 'application/json' }
        if (params.jupiterApiKey) headers['x-api-key'] = params.jupiterApiKey
        const orderUrl = `https://api.jup.ag/swap/v2/order?inputMint=${encodeURIComponent(dir.primaryTrimMint)}&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=${dir.trimRawUnits}&taker=${vaultPda.toBase58()}`
        const jRes = await fetch(orderUrl, { headers })
        if (jRes.ok) {
          const jData: any = await jRes.json()
          if (typeof jData?.transaction === 'string' && jData.transaction.length > 32) {
            const jTx = VersionedTransaction.deserialize(Buffer.from(jData.transaction, 'base64'))
            // Only extract inner instructions directly when no unresolvable ALTs are needed
            if (jTx.message.addressTableLookups.length === 0) {
              const keys = jTx.message.staticAccountKeys
              const decompiled = jTx.message.compiledInstructions
                .filter((ci) => {
                  const prog = keys[ci.programIdIndex]?.toBase58()
                  return prog !== 'ComputeBudget111111111111111111111111111111'
                })
                .map(
                  (ci) =>
                    new TransactionInstruction({
                      programId: keys[ci.programIdIndex],
                      keys: ci.accountKeyIndexes.map((idx) => ({
                        pubkey: keys[idx],
                        isSigner: jTx.message.isAccountSigner(idx),
                        isWritable: jTx.message.isAccountWritable(idx),
                      })),
                      data: Buffer.from(ci.data),
                    }),
                )
              if (decompiled.length > 0 && decompiled.length <= 4) {
                attemptedJupiterSwapIxs = decompiled
              }
            }
          }
        }
      } catch {
        // Fall through cleanly to vault-signed execution directive
      }
    }

    const sym = (dir?.primaryTrimSymbol || 'SPL').slice(0, 12)
    const trimUsd = Math.round(dir?.recommendedTrimUsd ?? 0)
    const defUsd = Math.round(dir?.usdcDeficitUsd ?? 0)
    const navUsd = Math.round(dir?.nominalNavUsd ?? 0)
    const exitUsd = Math.round(dir?.realizableExitNavUsd ?? navUsd)
    innerDirective = `LG1|SQUADS_EXEC_ORDER|SELL:${sym}:$${trimUsd}->USDC|DEFICIT:$${defUsd}|NAV:$${navUsd}|EXIT:$${exitUsd}|TX:${nextTxIndex.toString()}`

    const vaultSignedDirectiveIx = new TransactionInstruction({
      programId: SPL_MEMO_V2_PROGRAM_ID,
      keys: [{ pubkey: vaultPda, isSigner: true, isWritable: false }],
      data: Buffer.from(innerDirective, 'utf8'),
    })

    if (attemptedJupiterSwapIxs) {
      // Test packet ceiling (<= 1,232 bytes) before committing to atomic swap inside single v0 tx
      try {
        const testInner = new TransactionMessage({
          payerKey: vaultPda,
          recentBlockhash: blockhash,
          instructions: attemptedJupiterSwapIxs,
        })
        const testVaultTx = multisig.instructions.vaultTransactionCreate({
          multisigPda,
          transactionIndex: nextTxIndex,
          creator: proposerPubkey,
          vaultIndex,
          ephemeralSigners: 0,
          transactionMessage: testInner,
          memo: 'LedgerGuard CFO atomic Jupiter Swap V2 rebalance',
        })
        const testProp = multisig.instructions.proposalCreate({
          multisigPda,
          transactionIndex: nextTxIndex,
          creator: proposerPubkey,
          isDraft: false,
        })
        const testMemo = new TransactionInstruction({
          programId: SPL_MEMO_V2_PROGRAM_ID,
          keys: [],
          data: Buffer.from(params.canonicalMemoJson, 'utf8'),
        })
        const testBytes = new VersionedTransaction(
          new TransactionMessage({
            payerKey: proposerPubkey,
            recentBlockhash: blockhash,
            instructions: [testVaultTx, testProp, testMemo],
          }).compileToV0Message(),
        ).serialize().length
        if (testBytes <= 1232) {
          innerIxs = attemptedJupiterSwapIxs
          proposalPayloadKind = 'atomic_jupiter_swap'
        } else {
          innerIxs = [vaultSignedDirectiveIx]
          proposalPayloadKind = 'vault_signed_rebalance_order'
        }
      } catch {
        innerIxs = [vaultSignedDirectiveIx]
        proposalPayloadKind = 'vault_signed_rebalance_order'
      }
    } else {
      innerIxs = [vaultSignedDirectiveIx]
      proposalPayloadKind = 'vault_signed_rebalance_order'
    }
  }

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
    addressLookupTableAccounts: params.innerLookupTables,
    memo:
      proposalPayloadKind === 'atomic_jupiter_swap'
        ? 'LedgerGuard CFO atomic Jupiter Swap V2 rebalance'
        : 'LedgerGuard CFO vault-signed rebalance execution directive',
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
    proposalPayloadKind,
    innerDirective,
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
