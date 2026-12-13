import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import * as multisig from '@sqds/multisig'
import {
  AddressLookupTableAccount,
  PublicKey,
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
  const cfCache: Cache | null =
    typeof caches !== 'undefined' && (caches as any)?.default ? ((caches as any).default as Cache) : null
  const cacheKeyUrl = `https://sqds-pda-cache.ledgerguard.internal/${params.address}/${vaultIndex}`
  if (cfCache) {
    try {
      const hit = await cfCache.match(new Request(cacheKeyUrl))
      if (hit) {
        const cached = (await hit.json()) as ResolvedSquadsInfo
        if (cached && cached.vaultPda) return cached
      }
    } catch {
      // miss
    }
  }

  const rpcCandidates = Array.from(
    new Set([params.rpcUrl, 'https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'].filter(Boolean)),
  ) as string[]
  const pubkey = new PublicKey(params.address)

  for (let attempt = 0; attempt < 2; attempt++) {
    for (const rpc of rpcCandidates) {
      try {
        const res = await fetch(rpc, {
          method: 'POST',
          signal: AbortSignal.timeout(4000),
          headers: { 'Content-Type': 'application/json', 'User-Agent': 'LedgerGuard-CFO/2.2' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'getAccountInfo',
            params: [params.address, { encoding: 'base64', commitment: 'confirmed' }],
          }),
        })
        if (!res.ok) continue
        const j: any = await res.json()
        if (j?.error) continue
        const val = j?.result?.value
        if (!val) continue
        if (String(val.owner || '') === SQUADS_V4_PROGRAM_ID.toBase58()) {
          const b64 = Array.isArray(val.data) ? val.data[0] : ''
          const buf = Buffer.from(b64, 'base64')
          const [msAccount] = multisig.accounts.Multisig.deserialize(buf)
          const [vaultPda] = multisig.getVaultPda({ multisigPda: pubkey, index: vaultIndex })
          const resolved: ResolvedSquadsInfo = {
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
          if (cfCache) {
            try {
              await cfCache.put(
                new Request(cacheKeyUrl),
                new Response(JSON.stringify(resolved), {
                  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60' },
                }),
              )
            } catch {
              // ignore
            }
          }
          return resolved
        }
        // Confirmed non-Squads account -> treat directly as vault/wallet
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
      } catch {
        // try next RPC
      }
    }
    if (attempt === 0) await new Promise((r) => setTimeout(r, 250))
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
        signal: AbortSignal.timeout(4000),
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'LedgerGuard-CFO/2.2' },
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

async function fetchSingleAccountBase64(pubkey: string, rpcCandidates: string[]): Promise<string | null> {
  for (const endpoint of rpcCandidates) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        signal: AbortSignal.timeout(4000),
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'LedgerGuard-CFO/2.2' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'getAccountInfo',
          params: [pubkey, { encoding: 'base64', commitment: 'confirmed' }],
        }),
      })
      if (!res.ok) continue
      const j: any = await res.json()
      const b64 = Array.isArray(j?.result?.value?.data) ? j.result.value.data[0] : null
      if (typeof b64 === 'string' && b64.length > 0) return b64
    } catch {
      // try next RPC
    }
  }
  return null
}

async function fetchAddressLookupTables(
  keys: PublicKey[],
  rpcUrl: string,
): Promise<AddressLookupTableAccount[]> {
  if (keys.length === 0) return []
  const candidates = Array.from(
    new Set([rpcUrl, 'https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'].filter(Boolean)),
  )
  const resolved = await Promise.all(
    keys.map(async (key) => {
      const b64 = await fetchSingleAccountBase64(key.toBase58(), candidates)
      if (!b64) return null
      try {
        const state = AddressLookupTableAccount.deserialize(Buffer.from(b64, 'base64'))
        return new AddressLookupTableAccount({ key, state })
      } catch {
        return null
      }
    }),
  )
  return resolved.filter((t): t is AddressLookupTableAccount => t !== null)
}

export async function buildUnsignedSquadsRebalanceAndMemo(params: {
  multisigPda: string
  proposerPubkey: string
  vaultIndex?: number
  canonicalMemoJson: string
  compactMemoPipe?: string
  rebalanceDirective?: {
    primaryTrimMint: string | null
    primaryTrimSymbol: string | null
    recommendedTrimUsd: number
    usdcDeficitUsd: number
    nominalNavUsd: number
    realizableExitNavUsd: number
    trimRawUnits?: string | null
    trancheNumber?: number
    totalTranches?: number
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
  // 2) On Mainnet when rebalance trim target exists: request Jupiter Swap V2 direct-route order,
  //    resolve any Address Lookup Tables (ALTs) via Solana RPC, decompile inner swap instructions,
  //    and pack atomically into Squads v4 `vaultTransactionCreate` + `proposalCreate` + SHA-256 SPL Memo v2
  //    whenever serialized outer v0 packet stays <= 1,232 bytes!
  // 3) Fallback / Devnet / oversized multi-hop route: Vault-0-signed SPL Memo v2 Governance Execution Directive
  let proposalPayloadKind: 'atomic_jupiter_swap' | 'vault_signed_rebalance_order' | 'custom_inner_ixs' =
    'vault_signed_rebalance_order'
  let innerDirective: string | null = null
  let innerIxs: TransactionInstruction[] = []
  let activeLookupTables: AddressLookupTableAccount[] = params.innerLookupTables || []
  let chosenMemoStr: string = params.canonicalMemoJson
  let jupiterSwapProbe: {
    attempted: boolean
    fittedSinglePacket: boolean
    resolvedAltCount: number
    innerInstructionCount: number
    candidatePacketBytes: number | null
    estimatedOutUsdc: number | null
    reason: string
  } = {
    attempted: false,
    fittedSinglePacket: false,
    resolvedAltCount: 0,
    innerInstructionCount: 0,
    candidatePacketBytes: null,
    estimatedOutUsdc: null,
    reason: isDevnet ? 'devnet_mode_uses_vault_directive' : 'no_trim_raw_units_supplied',
  }

  if (params.innerInstructions && params.innerInstructions.length > 0) {
    innerIxs = params.innerInstructions
    proposalPayloadKind = 'custom_inner_ixs'
  } else {
    const dir = params.rebalanceDirective
    let attemptedJupiterSwapIxs: TransactionInstruction[] | null = null
    let resolvedSwapAlts: AddressLookupTableAccount[] = []

    if (
      !isDevnet &&
      dir?.primaryTrimMint &&
      dir.trimRawUnits &&
      /^\d+$/.test(dir.trimRawUnits) &&
      dir.trimRawUnits !== '0'
    ) {
      jupiterSwapProbe.attempted = true
      try {
        const headers: Record<string, string> = { Accept: 'application/json' }
        if (params.jupiterApiKey) headers['x-api-key'] = params.jupiterApiKey
        const qsBase = `inputMint=${encodeURIComponent(dir.primaryTrimMint)}&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=${dir.trimRawUnits}&taker=${vaultPda.toBase58()}`
        // Try compact direct route first (fewer accounts -> much easier to fit <= 1,232B alongside Squads + Memo), fallback to full router
        const urls = [
          `https://api.jup.ag/swap/v2/order?${qsBase}&onlyDirectRoutes=true&maxAccounts=18`,
          `https://api.jup.ag/swap/v2/order?${qsBase}`,
        ]
        let jData: any = null
        for (const u of urls) {
          const jRes = await fetch(u, { headers, signal: AbortSignal.timeout(5000) })
          if (jRes.ok) {
            const parsed: any = await jRes.json()
            if (typeof parsed?.transaction === 'string' && parsed.transaction.length > 32) {
              jData = parsed
              break
            }
          }
        }
        if (jData?.outAmount) {
          jupiterSwapProbe.estimatedOutUsdc = Math.round((Number(jData.outAmount) / 1e6) * 100) / 100
        }
        if (jData && typeof jData.transaction === 'string') {
          const jTx = VersionedTransaction.deserialize(Buffer.from(jData.transaction, 'base64'))
          const altKeys = jTx.message.addressTableLookups.map((l) => l.accountKey)
          if (altKeys.length > 0) {
            resolvedSwapAlts = await fetchAddressLookupTables(altKeys, rpcUrl)
            jupiterSwapProbe.resolvedAltCount = resolvedSwapAlts.length
          }
          if (altKeys.length === 0 || resolvedSwapAlts.length === altKeys.length) {
            const decompiledMsg = TransactionMessage.decompile(jTx.message, {
              addressLookupTableAccounts: resolvedSwapAlts,
            })
            const filtered = decompiledMsg.instructions.filter((ix) => {
              const pid = ix.programId.toBase58()
              return pid !== 'ComputeBudget111111111111111111111111111111'
            })
            jupiterSwapProbe.innerInstructionCount = filtered.length
            if (filtered.length > 0 && filtered.length <= 6) {
              attemptedJupiterSwapIxs = filtered
            } else {
              jupiterSwapProbe.reason = `route_has_${filtered.length}_instructions`
            }
          } else {
            jupiterSwapProbe.reason = 'alt_resolution_incomplete'
          }
        } else {
          jupiterSwapProbe.reason = 'jupiter_order_returned_no_tx'
        }
      } catch (err) {
        jupiterSwapProbe.reason = err instanceof Error ? err.message.slice(0, 64) : 'jupiter_probe_error'
      }
    }

    const sym = (dir?.primaryTrimSymbol || 'SPL').slice(0, 12)
    const trimUsd = Math.round(dir?.recommendedTrimUsd ?? 0)
    const defUsd = Math.round(dir?.usdcDeficitUsd ?? 0)
    const navUsd = Math.round(dir?.nominalNavUsd ?? 0)
    const exitUsd = Math.round(dir?.realizableExitNavUsd ?? navUsd)
    const trSuffix =
      dir?.totalTranches && dir.totalTranches > 1 ? `|TR:${dir.trancheNumber ?? 1}/${dir.totalTranches}` : ''
    innerDirective = `LG1|SQUADS_EXEC_ORDER|SELL:${sym}:$${trimUsd}->USDC|DEFICIT:$${defUsd}|NAV:$${navUsd}|EXIT:$${exitUsd}${trSuffix}|TX:${nextTxIndex.toString()}`

    const vaultSignedDirectiveIx = new TransactionInstruction({
      programId: SPL_MEMO_V2_PROGRAM_ID,
      keys: [{ pubkey: vaultPda, isSigner: true, isWritable: false }],
      data: Buffer.from(innerDirective, 'utf8'),
    })

    if (attemptedJupiterSwapIxs) {
      // Test packet ceiling (<= 1,232 bytes) using ALT compression inside Squads v4 + outer v0 message!
      // First try full canonical JSON Memo (336B); if over 1,232B, automatically compact to SHA-256 pipe Memo (~98B)
      // so the real ALT-compressed Jupiter Swap V2 instructions pack atomically into a single v0 tx!
      const memoCandidates = Array.from(
        new Set([params.canonicalMemoJson, params.compactMemoPipe].filter((x): x is string => Boolean(x))),
      )
      let packed = false
      let lastErr = 'exceeds_1232B'
      for (const candidateMemo of memoCandidates) {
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
            addressLookupTableAccounts: resolvedSwapAlts,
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
            data: Buffer.from(candidateMemo, 'utf8'),
          })
          const testBytes = new VersionedTransaction(
            new TransactionMessage({
              payerKey: proposerPubkey,
              recentBlockhash: blockhash,
              instructions: [testVaultTx, testProp, testMemo],
            }).compileToV0Message(resolvedSwapAlts),
          ).serialize().length
          jupiterSwapProbe.candidatePacketBytes = testBytes
          if (testBytes <= 1232) {
            innerIxs = attemptedJupiterSwapIxs
            activeLookupTables = resolvedSwapAlts
            chosenMemoStr = candidateMemo
            proposalPayloadKind = 'atomic_jupiter_swap'
            jupiterSwapProbe.fittedSinglePacket = true
            jupiterSwapProbe.reason =
              candidateMemo === params.canonicalMemoJson
                ? `atomic_jupiter_swap_packed_with_json_memo (${testBytes}B <= 1232B)`
                : `atomic_jupiter_swap_packed_with_sha256_pipe_memo (${testBytes}B <= 1232B)`
            packed = true
            break
          }
          lastErr = `exceeds_1232B (${testBytes}B)`
        } catch (err) {
          lastErr = err instanceof Error ? err.message.slice(0, 80) : 'pack_error'
        }
      }
      if (!packed) {
        innerIxs = [vaultSignedDirectiveIx]
        proposalPayloadKind = 'vault_signed_rebalance_order'
        jupiterSwapProbe.reason = `${lastErr}; fell back to Vault-0 governance directive`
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
    addressLookupTableAccounts: activeLookupTables,
    ...(proposalPayloadKind === 'atomic_jupiter_swap'
      ? {}
      : { memo: 'LedgerGuard CFO vault-signed rebalance execution directive' }),
  })

  const ixProposal = multisig.instructions.proposalCreate({
    multisigPda,
    transactionIndex: nextTxIndex,
    creator: proposerPubkey,
    isDraft: false,
  })

  const memoBytes = Buffer.from(chosenMemoStr, 'utf8')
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
  }).compileToV0Message(activeLookupTables)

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
    jupiterSwapProbe,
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
