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

const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const PACKET_LIMIT = 1232
const DEFAULT_MAINNET_RPC = 'https://solana-rpc.publicnode.com'

/**
 * Swap routes are limited to pools whose liquidity stays on chain. Signers may approve hours after the
 * proposal is filed, so quotes that expire or need a market maker's signature are useless here.
 * Labels are Jupiter's, and are case sensitive.
 */
export const STANDING_LIQUIDITY_DEXES = [
  'Raydium',
  'Raydium CLMM',
  'Raydium CP',
  'Whirlpool',
  'Orca V2',
  'Meteora',
  'Meteora DLMM',
  'Meteora DAMM v2',
  'Pump.fun Amm',
]
export const DEFAULT_PROPOSAL_SLIPPAGE_BPS = 150
export const DEFAULT_MAX_PRICE_SHORTFALL_BPS = 300

export function rpcCandidatesFor(rpcUrl: string): string[] {
  return Array.from(
    new Set(
      rpcUrl.includes('devnet')
        ? [rpcUrl, 'https://solana-devnet-rpc.publicnode.com', 'https://api.devnet.solana.com']
        : [rpcUrl, DEFAULT_MAINNET_RPC, 'https://api.mainnet-beta.solana.com'],
    ),
  )
}

export interface CanonicalVerdictPayload {
  v: 'lg-v1'
  vault: string
  verdict: 'HEALTHY' | 'CONCENTRATED' | 'CRITICAL' | 'REBALANCE_REQUIRED' | 'UNVERIFIED'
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
  /** Squads permission bits: 1 = Initiate, 2 = Vote, 4 = Execute */
  members?: Array<{ key: string; permissionMask: number }>
  /** 'unreadable' means no RPC answered, so nothing below can be trusted. */
  accountStatus?: 'squads' | 'wallet' | 'missing' | 'other_program' | 'unreadable'
}

export function canInitiateProposals(info: ResolvedSquadsInfo, pubkey: string): boolean {
  const member = info.members?.find((m) => m.key === pubkey)
  return member !== undefined && (member.permissionMask & 1) === 1
}

/**
 * Inspects an arbitrary Solana pubkey on RPC: if owned by Squads v4 (SQDS4ep65...),
 * parses live multisig threshold/members/transactionIndex and deterministically derives Vault 0 PDA.
 */
export async function resolveSquadsMultisigOrVault(params: {
  address: string
  vaultIndex?: number
  rpcUrl?: string
  /** Skip the 60s cache. Required before building a proposal: a stale transactionIndex makes it fail. */
  fresh?: boolean
}): Promise<ResolvedSquadsInfo> {
  const vaultIndex = params.vaultIndex ?? 0
  const rpcUrl = params.rpcUrl || DEFAULT_MAINNET_RPC
  const cluster = rpcUrl.includes('devnet') ? 'devnet' : 'mainnet'
  const cfCache: Cache | null =
    !params.fresh && typeof caches !== 'undefined' && (caches as any)?.default ? ((caches as any).default as Cache) : null
  const cacheKeyUrl = `https://sqds-pda-cache.ledgerguard.internal/${cluster}/${params.address}/${vaultIndex}`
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

  const rpcCandidates = rpcCandidatesFor(rpcUrl)
  let accountMissing = false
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
        if (!val) {
          if (j?.result && val === null) accountMissing = true
          continue
        }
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
            accountStatus: 'squads',
            members: msAccount.members.map((m) => ({ key: m.key.toBase58(), permissionMask: m.permissions.mask })),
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
          accountStatus: String(val.owner) === PublicKey.default.toBase58() ? 'wallet' : 'other_program',
        }
      } catch {
        // try next RPC
      }
    }
    if (accountMissing) break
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
    accountStatus: accountMissing ? 'missing' : 'unreadable',
  }
}

async function fetchRecentBlockhash(rpcUrl: string): Promise<string> {
  let lastErr = 'no rpc responded'
  for (const url of rpcCandidatesFor(rpcUrl)) {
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

export interface SimulationResult {
  ok: boolean
  error: string | null
}

/** Simulates without signatures. Returns null when no RPC answered, which callers must not read as success. */
export async function simulateUnsigned(
  tx: VersionedTransaction | string,
  rpcUrl: string,
): Promise<SimulationResult | null> {
  const encoded = typeof tx === 'string' ? tx : Buffer.from(tx.serialize()).toString('base64')
  for (const url of rpcCandidatesFor(rpcUrl)) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        signal: AbortSignal.timeout(6000),
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'LedgerGuard-CFO/2.2' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'simulateTransaction',
          params: [
            encoded,
            { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' },
          ],
        }),
      })
      if (!res.ok) continue
      const j: any = await res.json()
      const value = j?.result?.value
      if (!value) continue
      if (!value.err) return { ok: true, error: null }
      const logs: string[] = Array.isArray(value.logs) ? value.logs : []
      const detail = logs.filter((l) => /insufficient|Error Message/i.test(l)).pop()
      return { ok: false, error: detail ? JSON.stringify(value.err) + ': ' + detail : JSON.stringify(value.err) }
    } catch {
      // try next RPC
    }
  }
  return null
}

/** Simulates the swap alone. The vault pays the fee, or the proposer if the vault holds no SOL. */
async function simulateInnerSwap(params: {
  instructions: TransactionInstruction[]
  lookupTables: AddressLookupTableAccount[]
  vaultPda: PublicKey
  proposerPubkey: PublicKey
  blockhash: string
  rpcUrl: string
}): Promise<{ simulation: SimulationResult | null; transactionBase64: string }> {
  let simulation: SimulationResult | null = null
  let transactionBase64 = ''
  for (const payerKey of [params.vaultPda, params.proposerPubkey]) {
    const message = new TransactionMessage({
      payerKey,
      recentBlockhash: params.blockhash,
      instructions: params.instructions,
    }).compileToV0Message(params.lookupTables)
    transactionBase64 = Buffer.from(new VersionedTransaction(message).serialize()).toString('base64')
    simulation = await simulateUnsigned(transactionBase64, params.rpcUrl)
    if (!simulation || simulation.ok || !/AccountNotFound|ForFee/.test(simulation.error ?? '')) break
  }
  return { simulation, transactionBase64 }
}

export interface ParsedJupiterBuild {
  instructions: TransactionInstruction[]
  lookupTables: AddressLookupTableAccount[]
  outUsdc: number
  minOutUsdc: number
  route: string[]
}

/**
 * Turns a Jupiter /swap/v2/build response into vault instructions.
 * Throws if any signer other than the vault is needed, because a Squads vault can only sign for itself.
 */
export function parseJupiterBuild(raw: any, vaultPda: PublicKey): ParsedJupiterBuild {
  if (!raw?.swapInstruction || !raw.outAmount || !raw.otherAmountThreshold) {
    throw new Error('no_executable_route: ' + String(raw?.error || 'Jupiter returned no swap instruction').slice(0, 100))
  }
  const toIx = (i: any) =>
    new TransactionInstruction({
      programId: new PublicKey(i.programId),
      keys: i.accounts.map((a: any) => ({
        pubkey: new PublicKey(a.pubkey),
        isSigner: Boolean(a.isSigner),
        isWritable: Boolean(a.isWritable),
      })),
      data: Buffer.from(i.data, 'base64'),
    })
  const instructions = [
    ...(raw.setupInstructions ?? []),
    raw.swapInstruction,
    ...(raw.cleanupInstruction ? [raw.cleanupInstruction] : []),
    ...(raw.otherInstructions ?? []),
  ].map(toIx)

  const extraSigner = instructions.flatMap((i) => i.keys).find((k) => k.isSigner && !k.pubkey.equals(vaultPda))
  if (extraSigner) throw new Error('route_needs_extra_signer: ' + extraSigner.pubkey.toBase58())

  const lookupTables = Object.entries((raw.addressesByLookupTableAddress ?? {}) as Record<string, string[]>).map(
    ([key, addresses]) =>
      new AddressLookupTableAccount({
        key: new PublicKey(key),
        state: {
          deactivationSlot: BigInt('18446744073709551615'),
          lastExtendedSlot: 0,
          lastExtendedSlotStartIndex: 0,
          addresses: addresses.map((a) => new PublicKey(a)),
        },
      }),
  )
  return {
    instructions,
    lookupTables,
    outUsdc: Number(raw.outAmount) / 1e6,
    minOutUsdc: Number(raw.otherAmountThreshold) / 1e6,
    route: (raw.routePlan ?? []).map((r: any) => String(r?.swapInfo?.label ?? 'unknown')),
  }
}

async function fetchJupiterBuild(query: Record<string, string>, jupiterApiKey?: string): Promise<any> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (jupiterApiKey) headers['x-api-key'] = jupiterApiKey
  const url = 'https://api.jup.ag/swap/v2/build?' + new URLSearchParams(query).toString()
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(6000) })
    // Keyless access allows one request every 2 seconds, and the audit has just used some.
    if (res.status !== 429) return res.json()
    await new Promise((r) => setTimeout(r, 2200))
  }
  throw new Error('jupiter_rate_limited: set JUPITER_API_KEY')
}

export interface SquadsProposalResult {
  multisigPda: string
  multisigLiveOnchain: boolean
  /** 'none' means nothing was built: see blockedReason. 'governance_memo_only' moves no funds. */
  proposalPayloadKind: 'atomic_jupiter_swap' | 'governance_memo_only' | 'custom_inner_ixs' | 'none'
  blockedReason: string | null
  innerDirective: string | null
  jupiterSwapProbe: {
    attempted: boolean
    fittedSinglePacket: boolean
    resolvedAltCount: number
    innerInstructionCount: number
    candidatePacketBytes: number | null
    estimatedOutUsdc: number | null
    minOutUsdc: number | null
    slippageBps: number
    route: string[]
    source: string
    reason: string
  }
  innerSimulation: SimulationResult | null
  /** The swap on its own, unsigned. Re-simulate it later to see whether the proposal would still execute. */
  innerSwapBase64: string | null
  /** Simulates filing the proposal. A failure here usually means the proposer needs SOL for rent. */
  createSimulation: SimulationResult | null
  vaultPda: string
  transactionIndex: string
  transactionPda: string
  proposalPda: string
  squadsUiUrl: string
  unsignedTransactionBase64: string | null
  serializedBytes: number | null
  memoByteLength: number | null
  recentBlockhash: string | null
}

/**
 * Builds one unsigned v0 transaction: Squads v4 vaultTransactionCreate + proposalCreate + SPL Memo v2 verdict.
 *
 * On mainnet the proposal wraps a real Jupiter swap that needs only the vault's signature, and that has just
 * been simulated. If that isn't possible, no transaction is returned and blockedReason says why.
 * Jupiter has no devnet, so a devnet proposal carries a vault-signed governance memo and moves no funds.
 */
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
    /** Refuse a quote this far below the CoinGecko value of the tokens being sold. */
    maxPriceShortfallBps?: number
  }
  slippageBps?: number
  innerInstructions?: TransactionInstruction[]
  innerLookupTables?: AddressLookupTableAccount[]
  rpcUrl?: string
  jupiterApiKey?: string
}): Promise<SquadsProposalResult> {
  const rpcUrl = params.rpcUrl || DEFAULT_MAINNET_RPC
  const isDevnet = rpcUrl.includes('devnet')
  const multisigPda = new PublicKey(params.multisigPda)
  const proposerPubkey = new PublicKey(params.proposerPubkey)
  const vaultIndex = params.vaultIndex ?? 0
  const slippageBps = params.slippageBps ?? DEFAULT_PROPOSAL_SLIPPAGE_BPS
  const [vaultPda] = multisig.getVaultPda({ multisigPda, index: vaultIndex })

  const resolved = await resolveSquadsMultisigOrVault({
    address: params.multisigPda,
    vaultIndex,
    rpcUrl,
    fresh: true,
  })
  const nextTxIndex = BigInt(resolved.transactionIndex ?? '0') + 1n
  const [transactionPda] = multisig.getTransactionPda({ multisigPda, index: nextTxIndex })
  const [proposalPda] = multisig.getProposalPda({ multisigPda, transactionIndex: nextTxIndex })

  const result: SquadsProposalResult = {
    multisigPda: multisigPda.toBase58(),
    multisigLiveOnchain: resolved.isSquadsMultisig,
    proposalPayloadKind: 'none',
    blockedReason: null,
    innerDirective: null,
    jupiterSwapProbe: {
      attempted: false,
      fittedSinglePacket: false,
      resolvedAltCount: 0,
      innerInstructionCount: 0,
      candidatePacketBytes: null,
      estimatedOutUsdc: null,
      minOutUsdc: null,
      slippageBps,
      route: [],
      source: 'api.jup.ag/swap/v2/build',
      reason: isDevnet ? 'jupiter_has_no_devnet' : 'not_attempted',
    },
    innerSimulation: null,
    innerSwapBase64: null,
    createSimulation: null,
    vaultPda: vaultPda.toBase58(),
    transactionIndex: nextTxIndex.toString(),
    transactionPda: transactionPda.toBase58(),
    proposalPda: proposalPda.toBase58(),
    squadsUiUrl: `https://app.squads.so/squads/${vaultPda.toBase58()}/transactions/${transactionPda.toBase58()}`,
    unsignedTransactionBase64: null,
    serializedBytes: null,
    memoByteLength: null,
    recentBlockhash: null,
  }
  const probe = result.jupiterSwapProbe
  const block = (reason: string): SquadsProposalResult => ({ ...result, proposalPayloadKind: 'none', blockedReason: reason })

  if (!resolved.isSquadsMultisig) {
    return block('multisig_not_found: no Squads v4 multisig could be read at this address on this cluster')
  }
  if (!canInitiateProposals(resolved, params.proposerPubkey)) {
    return block('proposer_not_allowed: ' + params.proposerPubkey + ' is not a member with Initiate permission')
  }

  const blockhash = await fetchRecentBlockhash(rpcUrl)

  const pack = (
    instructions: TransactionInstruction[],
    lookupTables: AddressLookupTableAccount[],
    memo: string,
    vaultTxMemo?: string,
  ) => {
    const memoData = Buffer.from(memo, 'utf8')
    if (memoData.length > 566) throw new Error('memo_too_long: ' + memoData.length + 'B exceeds 566B')
    const tx = new VersionedTransaction(
      new TransactionMessage({
        payerKey: proposerPubkey,
        recentBlockhash: blockhash,
        instructions: [
          multisig.instructions.vaultTransactionCreate({
            multisigPda,
            transactionIndex: nextTxIndex,
            creator: proposerPubkey,
            vaultIndex,
            ephemeralSigners: 0,
            transactionMessage: new TransactionMessage({
              payerKey: vaultPda,
              recentBlockhash: blockhash,
              instructions,
            }),
            addressLookupTableAccounts: lookupTables,
            ...(vaultTxMemo ? { memo: vaultTxMemo } : {}),
          }),
          multisig.instructions.proposalCreate({
            multisigPda,
            transactionIndex: nextTxIndex,
            creator: proposerPubkey,
            isDraft: false,
          }),
          new TransactionInstruction({ programId: SPL_MEMO_V2_PROGRAM_ID, keys: [], data: memoData }),
        ],
      }).compileToV0Message(lookupTables),
    )
    return { tx, bytes: tx.serialize(), memoByteLength: memoData.length }
  }

  const finish = async (
    kind: SquadsProposalResult['proposalPayloadKind'],
    packed: ReturnType<typeof pack>,
  ): Promise<SquadsProposalResult> => {
    if (packed.bytes.length > PACKET_LIMIT) {
      return block('transaction_too_large: ' + packed.bytes.length + 'B exceeds ' + PACKET_LIMIT + 'B')
    }
    return {
      ...result,
      proposalPayloadKind: kind,
      createSimulation: await simulateUnsigned(packed.tx, rpcUrl),
      unsignedTransactionBase64: Buffer.from(packed.bytes).toString('base64'),
      serializedBytes: packed.bytes.length,
      memoByteLength: packed.memoByteLength,
      recentBlockhash: blockhash,
    }
  }

  if (params.innerInstructions && params.innerInstructions.length > 0) {
    return finish(
      'custom_inner_ixs',
      pack(params.innerInstructions, params.innerLookupTables ?? [], params.canonicalMemoJson),
    )
  }

  const dir = params.rebalanceDirective

  if (isDevnet) {
    const sym = (dir?.primaryTrimSymbol || 'SPL').slice(0, 12)
    const usd = (n: number | undefined) => '$' + Math.round(n ?? 0)
    const tranche =
      dir?.totalTranches && dir.totalTranches > 1 ? '|TR:' + (dir.trancheNumber ?? 1) + '/' + dir.totalTranches : ''
    const directive =
      'LG1|GOVERNANCE_MEMO|SELL:' + sym + ':' + usd(dir?.recommendedTrimUsd) + '->USDC|DEFICIT:' +
      usd(dir?.usdcDeficitUsd) + '|NAV:' + usd(dir?.nominalNavUsd) + '|EXIT:' +
      usd(dir?.realizableExitNavUsd ?? dir?.nominalNavUsd) + tranche + '|TX:' + nextTxIndex
    result.innerDirective = directive
    const memoIx = new TransactionInstruction({
      programId: SPL_MEMO_V2_PROGRAM_ID,
      keys: [{ pubkey: vaultPda, isSigner: true, isWritable: false }],
      data: Buffer.from(directive, 'utf8'),
    })
    return finish(
      'governance_memo_only',
      pack([memoIx], [], params.canonicalMemoJson, 'LedgerGuard devnet governance memo (moves no funds)'),
    )
  }

  if (!dir?.primaryTrimMint || !dir.trimRawUnits || !/^[1-9]\d*$/.test(dir.trimRawUnits)) {
    return block('nothing_to_trim: the audit produced no token amount to sell')
  }

  probe.attempted = true
  const memos = Array.from(
    new Set([params.canonicalMemoJson, params.compactMemoPipe].filter((m): m is string => Boolean(m))),
  )
  let failure = 'no_executable_route'
  for (const maxAccounts of ['22', '16']) {
    let swap: ParsedJupiterBuild
    try {
      const raw = await fetchJupiterBuild(
        {
          inputMint: dir.primaryTrimMint,
          outputMint: USDC_MINT,
          amount: dir.trimRawUnits,
          taker: vaultPda.toBase58(),
          slippageBps: String(slippageBps),
          maxAccounts,
          dexes: STANDING_LIQUIDITY_DEXES.join(','),
        },
        params.jupiterApiKey,
      )
      swap = parseJupiterBuild(raw, vaultPda)
    } catch (err) {
      failure = err instanceof Error ? err.message : 'jupiter_build_failed'
      continue
    }
    probe.resolvedAltCount = swap.lookupTables.length
    probe.innerInstructionCount = swap.instructions.length
    probe.estimatedOutUsdc = swap.outUsdc
    probe.minOutUsdc = swap.minOutUsdc
    probe.route = swap.route

    const floorBps = dir.maxPriceShortfallBps ?? DEFAULT_MAX_PRICE_SHORTFALL_BPS
    if (dir.recommendedTrimUsd > 0) {
      const shortfallBps = Math.round((1 - swap.outUsdc / dir.recommendedTrimUsd) * 10000)
      if (shortfallBps > floorBps) {
        failure =
          'quote_below_spot: $' + swap.outUsdc.toFixed(2) + ' offered for $' + dir.recommendedTrimUsd.toFixed(2) +
          ' of tokens (' + shortfallBps + ' bps below CoinGecko value, limit ' + floorBps + ')'
        continue
      }
    }

    let packed: ReturnType<typeof pack> | null = null
    for (const memo of memos) {
      try {
        const candidate = pack(swap.instructions, swap.lookupTables, memo)
        probe.candidatePacketBytes = candidate.bytes.length
        if (candidate.bytes.length <= PACKET_LIMIT) {
          packed = candidate
          break
        }
        failure = 'transaction_too_large: ' + candidate.bytes.length + 'B exceeds ' + PACKET_LIMIT + 'B'
      } catch (err) {
        failure = 'transaction_too_large: ' + (err instanceof Error ? err.message.slice(0, 80) : 'could not encode')
      }
    }
    if (!packed) continue

    const { simulation, transactionBase64 } = await simulateInnerSwap({
      instructions: swap.instructions,
      lookupTables: swap.lookupTables,
      vaultPda,
      proposerPubkey,
      blockhash,
      rpcUrl,
    })
    result.innerSimulation = simulation
    result.innerSwapBase64 = transactionBase64
    if (!simulation?.ok) {
      failure = simulation
        ? 'swap_simulation_failed: ' + simulation.error
        : 'swap_simulation_unavailable: no RPC could simulate the swap'
      continue
    }

    probe.fittedSinglePacket = true
    probe.reason = 'vault_only_swap_simulated_ok (' + packed.bytes.length + 'B <= ' + PACKET_LIMIT + 'B)'
    return finish('atomic_jupiter_swap', packed)
  }
  probe.reason = failure
  return block(failure)
}
