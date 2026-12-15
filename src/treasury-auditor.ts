import { Connection, PublicKey } from '@solana/web3.js'
import {
  buildCanonicalMemoV2,
  type ResolvedSquadsInfo,
  resolveSquadsMultisigOrVault,
  rpcCandidatesFor,
} from './squads-proposal.ts'

export interface GroundedMetric<T> {
  value: T | null
  source: string
  fetchedAt: string
  /** 'partial' means the value is real but leaves out something we could not read. */
  status: 'grounded' | 'partial' | 'unavailable'
}

export interface ExitDepthScenario {
  orderUsd: number
  verdict: 'LIQUID' | 'SLIPPAGE_WARNING' | 'ILLIQUID_TRAP' | 'UNAVAILABLE'
  /** What the sale really loses: 1 - USDC received / CoinGecko value. Not Jupiter's own priceImpactPct. */
  priceImpactPct: number | null
  outUsdc: number | null
  source: string
}

export interface TokenRiskReport {
  mint: string
  symbol: string
  name: string
  mode: 'analyst_live' | 'demo_fallback'
  verdict: 'PASS' | 'WARN' | 'FAIL' | 'UNVERIFIED'
  riskScore: number // 0 = safest, 100 = highest risk
  priceUsd: GroundedMetric<number>
  liquidityUsd: GroundedMetric<number>
  fdvUsd: GroundedMetric<number>
  volume24hUsd: GroundedMetric<number>
  top10HolderPct: GroundedMetric<number>
  poolVaultsExcludedCount: number
  gtScore: GroundedMetric<number>
  mintAuthority: GroundedMetric<string | null>
  freezeAuthority: GroundedMetric<string | null>
  permanentDelegate: GroundedMetric<string | null>
  transferFeeBps: GroundedMetric<number>
  xStocksScaledUiMultiplier: GroundedMetric<number>
  exitDepth: ExitDepthScenario[]
  flags: string[]
  memoDigest: string
  endpointsUsed: string[]
  attribution: {
    text: string
    url: string
  }
  auditedAt: string
}

export interface TreasuryPolicyGuardrails {
  targetStablePct: number
  maxSingleAssetPct: number
  maxSwapHaircutBps: number
  minRunwayDays: number
}

export const DEFAULT_TREASURY_POLICY: TreasuryPolicyGuardrails = {
  targetStablePct: 30,
  maxSingleAssetPct: 40,
  maxSwapHaircutBps: 300,
  minRunwayDays: 90,
}

export interface EnrichedHolding {
  mint: string
  symbol: string
  balance: number
  balanceRaw: string | null
  decimals: number | null
  adjustedBalance: number
  nominalValueUsd: number | null
  realizableExitUsd: number | null
  haircutPct: number | null
  exitQuoteSource: string
  sharePct: number | null
  isStablecoin: boolean
  xStocksMultiplier: number | null
  permanentDelegate: string | null
  freezeAuthority: string | null
  transferFeeBps: number | null
}

export interface PolicyBreach {
  rule: 'stable_reserve' | 'single_asset' | 'runway'
  actual: number
  limit: number
  detail: string
}

/** Thrown for accounts that belong to some other program, such as a sysvar or a token mint. */
export class NotATreasuryError extends Error {
  constructor(address: string) {
    super('Not a Squads treasury: ' + address + ' is neither a Squads v4 multisig nor a wallet')
    this.name = 'NotATreasuryError'
  }
}

export interface TreasuryAuditReport {
  wallet: string
  squads: ResolvedSquadsInfo
  mode: 'analyst_live' | 'demo_fallback'
  /**
   * Whether the figures a rebalance depends on are known: every balance, every price, and so the
   * concentration and stablecoin ratio. Burn, runway, PnL and exit value are not part of it, because
   * a new treasury has no history yet and must still be protected.
   */
  coverage: 'complete' | 'partial' | 'unavailable'
  coverageGaps: string[]
  /** Held tokens that two CoinGecko endpoints agree have no price, and that have no pool. Counted as $0. */
  tokensWithoutMarket: string[]
  /** Empty unless coverage is complete. */
  policyBreaches: PolicyBreach[]
  /** UNVERIFIED when coverage is not complete, or when there is nothing to assess. */
  overallVerdict: 'HEALTHY' | 'CONCENTRATED' | 'CRITICAL' | 'REBALANCE_REQUIRED' | 'UNVERIFIED'
  totalUsd: GroundedMetric<number>
  realizableExitNavUsd: GroundedMetric<number>
  liquidityHaircutBps: GroundedMetric<number>
  stablecoinRatioPct: GroundedMetric<number>
  topHoldingConcentrationPct: GroundedMetric<number>
  holdingsCount: number
  realizedPnlUsd: GroundedMetric<number>
  unrealizedPnlUsd: GroundedMetric<number>
  burnRate30dUsd: GroundedMetric<number>
  dailyBurnUsd: GroundedMetric<number>
  runwayDays: GroundedMetric<number>
  /** Why runwayDays is empty, or what it leaves out. */
  runwayNote: string
  splTransfers30d: {
    windowDays: number
    inCount: number
    outCount: number
    uniqueTxCount: number
    swapTxCount: number
    /** Days of activity we could find, up to the window. Null when no source could say. */
    historyDays: number | null
    note: string
  }
  xStocksPositions: Array<{
    mint: string
    symbol: string
    rawBalance: number
    scaledUiMultiplier: number
    adjustedBalance: number
  }>
  policy: TreasuryPolicyGuardrails
  rebalancePlan: {
    required: boolean
    targetStablecoinPct: number
    usdcDeficitUsd: number
    primaryTrimMint: string | null
    primaryTrimSymbol: string | null
    recommendedTrimUsd: number
    recommendedTrimRawUnits: string | null
    tranchePlan: {
      strategy: 'SINGLE_ATOMIC_SWAP' | 'LIQUIDITY_BOUNDED_TWAP_TRANCHE' | 'NO_REBALANCE_NEEDED'
      maxSwapHaircutBps: number
      requiredTranches: number
      tranche1Usd: number
      tranche1RawUnits: string | null
      estimatedFullTrimHaircutBps: number | null
      estimatedTranche1ImpactBps: number | null
      tranche1OutUsdc: number | null
    }
  }
  holdings: EnrichedHolding[]
  riskyPositions: string[]
  recommendations: string[]
  memoDigest: string
  memoCompactPipe: string
  memoByteLength: number
  evidenceSha256: string
  endpointsUsed: string[]
  attribution: {
    text: string
    url: string
  }
  auditedAt: string
}

const ATTRIBUTION = {
  text: 'Data provided by CoinGecko API',
  url: 'https://www.coingecko.com/en/api',
}

const STABLECOIN_MINTS = new Set([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', // PYUSD
  'USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA', // USDS
])

const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const WSOL_MINT = 'So11111111111111111111111111111111111111112'
/** Positions below this are not worth a Jupiter quote; they are valued at CoinGecko spot. */
const MIN_EXIT_QUOTE_USD = 1
const REBALANCE_MARGIN_PCT = 1
/** CoinGecko allows at most 30 days between from and to. */
const TRANSFER_WINDOW_DAYS = 29
const TRANSFER_PAGES = 5
const BALANCE_PAGES = 3
/** Below this a burn rate says more about the first few payments than about the treasury. */
const MIN_HISTORY_DAYS = 14
const SIGNATURE_LIMIT = 1000
const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'

/** Known Solana DEX global PDA signer authorities (zero-data System-owned PDAs that own Raydium/Meteora/Kamino LP token vaults) */
const KNOWN_DEX_VAULT_AUTHORITIES = new Set([
  '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1', // Raydium AMM v4 Authority
  'GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL', // Raydium CPMM Vault Authority
  'HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC', // Meteora Pool Authority
  '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', // Binance Hot / Liquidity Custody (excluded via label if labeled, keep DEX-only below)
  'FhVo3mqL8PW5pH5U2CN4XE33DokiyZnUwuGpH2hmHLuM', // Meteora Dynamic Vault Authority
  '6U91aKa8pmMxkJwBCfPTmUEfZi6dHe7DcFq2ALvB2tbB', // Raydium CLMM / LaunchLab Authority
])

/** Known Solana DEX / AMM / CLMM / DLMM program IDs used to cryptographically exclude LP token vaults from whale counts */
const KNOWN_DEX_PROGRAMS = new Set([
  'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc', // Orca Whirlpool
  'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK', // Raydium CLMM
  'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C', // Raydium CPMM
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8', // Raydium AMM v4
  'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo', // Meteora DLMM
  'Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB', // Meteora Pools
  'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG', // Meteora DAMM v2
  'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA', // PumpSwap
  '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', // Pump.fun bonding curve
  '2wT8Yq49kHgDzXuPxZSaeLaH1qbmGXtEyPy64bL7aD3c', // Lifinity v2
  'PhoeNiXZ8ByJGLkxNfZRnkUfjvmuYqLR89jjFHGqdXY', // Phoenix
  'opnb2LAfJYbRMAHHvqjCwQxanZn7ReEHp1k81EohpZb', // OpenBook v2
  '6LtLpnUFNByNXLyCoK9wA2MykKAmQNZKBdY8s47dehDc', // Kamino Liquidity
  'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD', // Kamino Lending Reserves
  'SwaPpA9LAaLfeLi3a68M4DjnLqgtticKg6CnyNwgAC8', // SPL Token Swap
  'DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh', // Jito/DFlow Liquidity
  'TessVdML9pBGgG9yGks7o4HewRaXVAMuoVj4x83GLQH', // Tessera / RWA Pool
  'HyaB3W9q6XdA5xwpU4XnSZV94htfmbmqJXZcEbRaJutt', // Invariant AMM
  '9W959DqEETiGZocYWCQPaJ6sBmUzgfxXfqGeTEdp3aQP', // Orca Token Swap v2
  'DSwpgjMvXhtGn6BsbqmacdBZyfLj6jSWf3HJpdJtmg6N', // Dexlab / Hybrid Pool
])

function resolvePolicy(partial?: Partial<TreasuryPolicyGuardrails>): TreasuryPolicyGuardrails {
  return {
    targetStablePct:
      typeof partial?.targetStablePct === 'number' && partial.targetStablePct >= 5 && partial.targetStablePct <= 90
        ? partial.targetStablePct
        : DEFAULT_TREASURY_POLICY.targetStablePct,
    maxSingleAssetPct:
      typeof partial?.maxSingleAssetPct === 'number' && partial.maxSingleAssetPct >= 10 && partial.maxSingleAssetPct <= 95
        ? partial.maxSingleAssetPct
        : DEFAULT_TREASURY_POLICY.maxSingleAssetPct,
    maxSwapHaircutBps:
      typeof partial?.maxSwapHaircutBps === 'number' && partial.maxSwapHaircutBps >= 25 && partial.maxSwapHaircutBps <= 5000
        ? Math.round(partial.maxSwapHaircutBps)
        : DEFAULT_TREASURY_POLICY.maxSwapHaircutBps,
    minRunwayDays:
      typeof partial?.minRunwayDays === 'number' && partial.minRunwayDays >= 14 && partial.minRunwayDays <= 730
        ? Math.round(partial.minRunwayDays)
        : DEFAULT_TREASURY_POLICY.minRunwayDays,
  }
}

function computeRawUnitsForUsdTrim(params: {
  balance: number
  balanceRaw: string | null
  decimals: number | null
  nominalValueUsd: number | null
  trimUsd: number
}): string | null {
  if (params.trimUsd <= 0 || !params.nominalValueUsd || params.nominalValueUsd <= 0) return null
  const ratio = Math.min(1, params.trimUsd / params.nominalValueUsd)
  const ratioBps = BigInt(Math.max(1, Math.min(10000, Math.round(ratio * 10000))))
  if (params.balanceRaw && /^\d+$/.test(params.balanceRaw) && params.balanceRaw !== '0') {
    const scaled = (BigInt(params.balanceRaw) * ratioBps) / 10000n
    return (scaled > 0n ? scaled : 1n).toString()
  }
  const dec = params.decimals ?? 6
  if (params.balance > 0) {
    const trimTokens = params.balance * ratio
    const fixed = trimTokens.toFixed(Math.min(dec, 9))
    const [intPart, fracPart = ''] = fixed.split('.')
    const padded = fracPart.padEnd(dec, '0').slice(0, dec)
    const combined = `${intPart}${padded}`.replace(/^0+/, '') || '1'
    return combined
  }
  return null
}

function asNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function grounded<T>(value: T | null, source: string, now: string, partial = false): GroundedMetric<T> {
  return {
    value,
    source,
    fetchedAt: now,
    status: value === null ? 'unavailable' : partial ? 'partial' : 'grounded',
  }
}

export function isSolanaPubkey(addr: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr.trim())
}

async function fetchJson(url: string, init?: RequestInit, timeoutMs = 4500): Promise<any | null> {
  try {
    const res = await fetch(url, {
      ...init,
      signal: init?.signal ?? AbortSignal.timeout(timeoutMs),
      headers: {
        Accept: 'application/json',
        'User-Agent': 'LedgerGuard-CFO/2.2',
        ...(init?.headers || {}),
      },
    })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

async function cgGet(
  proKey: string,
  proPath: string,
  fallbackUrl?: string,
  cacheTtlSec = 45,
): Promise<{ data: any | null; source: string; livePro: boolean }> {
  const cfCache: Cache | null =
    typeof caches !== 'undefined' && (caches as any)?.default ? ((caches as any).default as Cache) : null
  const cacheKeyUrl = `https://cg-edge-cache.ledgerguard.internal${proPath}${proKey ? '#pro' : '#pub'}`
  if (cfCache && cacheTtlSec > 0) {
    try {
      const hit = await cfCache.match(new Request(cacheKeyUrl))
      if (hit) {
        const cached = (await hit.json()) as { data: any; source: string; livePro: boolean }
        if (cached && cached.data !== null) return cached
      }
    } catch {
      // cache miss or non-CF runtime
    }
  }

  let result: { data: any | null; source: string; livePro: boolean } = {
    data: null,
    source: proPath.split('?')[0],
    livePro: false,
  }

  if (proKey) {
    const data = await fetchJson(`https://pro-api.coingecko.com/api/v3${proPath}`, {
      headers: { 'x-cg-pro-api-key': proKey },
    })
    if (data !== null) {
      result = { data, source: `pro-api.coingecko.com/api/v3${proPath.split('?')[0]}`, livePro: true }
    }
  }
  if (result.data === null && fallbackUrl) {
    const data = await fetchJson(fallbackUrl)
    if (data !== null) {
      result = { data, source: fallbackUrl.replace(/^https?:\/\//, '').split('?')[0], livePro: false }
    }
  }

  if (cfCache && cacheTtlSec > 0 && result.data !== null) {
    try {
      await cfCache.put(
        new Request(cacheKeyUrl),
        new Response(JSON.stringify(result), {
          headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${cacheTtlSec}` },
        }),
      )
    } catch {
      // best-effort edge caching
    }
  }

  return result
}

/**
 * Cryptographically identifies DEX LP token vaults among CoinGecko `/top_holders` accounts:
 * CoinGecko `/pools` returns Pool State PDAs whereas `/top_holders` returns SPL Token Accounts.
 * Two batched `getMultipleAccounts` RPC calls resolve each token account's owner and verify whether
 * that owner is a known pool PDA or owned by Orca/Raydium/Meteora/PumpSwap/Kamino DEX programs.
 */
async function identifyDexPoolVaultHolders(
  holderAddrs: string[],
  poolAddresses: Set<string>,
  rpcUrl: string,
): Promise<Set<string>> {
  const excluded = new Set<string>()
  const validAddrs = holderAddrs.filter((a) => isSolanaPubkey(a)).slice(0, 12)
  if (validAddrs.length === 0) return excluded

  const candidates = Array.from(
    new Set([rpcUrl, 'https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'].filter(Boolean)),
  )

  const getAcct = async (addr: string, encoding: 'jsonParsed' | 'base64') => {
    for (const ep of candidates) {
      const res = await fetchJson(
        ep,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'getAccountInfo',
            params: [
              addr,
              encoding === 'base64'
                ? { encoding: 'base64', dataSlice: { offset: 0, length: 0 }, commitment: 'confirmed' }
                : { encoding: 'jsonParsed', commitment: 'confirmed' },
            ],
          }),
        },
        3500,
      )
      if (res && 'result' in res) return res.result?.value ?? null
    }
    return null
  }

  const vals = await Promise.all(validAddrs.map((a) => getAcct(a, 'jsonParsed')))
  const ownerToHolders = new Map<string, string[]>()

  for (let i = 0; i < validAddrs.length; i++) {
    const holder = validAddrs[i]
    const v = vals[i]
    if (poolAddresses.has(holder) || KNOWN_DEX_VAULT_AUTHORITIES.has(holder)) {
      excluded.add(holder)
      continue
    }
    const directProg = String(v?.owner || '')
    if (KNOWN_DEX_PROGRAMS.has(directProg)) {
      excluded.add(holder)
      continue
    }
    const tokenOwner = v?.data?.parsed?.info?.owner
    if (typeof tokenOwner === 'string' && isSolanaPubkey(tokenOwner)) {
      if (poolAddresses.has(tokenOwner) || KNOWN_DEX_VAULT_AUTHORITIES.has(tokenOwner)) {
        excluded.add(holder)
      } else {
        const list = ownerToHolders.get(tokenOwner) || []
        list.push(holder)
        ownerToHolders.set(tokenOwner, list)
      }
    }
  }

  const uniqueOwners = Array.from(ownerToHolders.keys()).slice(0, 10)
  if (uniqueOwners.length > 0) {
    const ownerVals = await Promise.all(uniqueOwners.map((o) => getAcct(o, 'base64')))
    for (let i = 0; i < uniqueOwners.length; i++) {
      const progOwner = String(ownerVals[i]?.owner || '')
      if (KNOWN_DEX_PROGRAMS.has(progOwner)) {
        for (const h of ownerToHolders.get(uniqueOwners[i]) || []) {
          excluded.add(h)
        }
      }
    }
  }

  return excluded
}

/**
 * Queries Solana RPC directly (with publicnode fallback) for ground-truth SPL & Token-2022 extensions:
 * Mint/Freeze authorities, permanentDelegate, transferFeeConfig, and xStocks ScaledUiAmountConfig multiplier.
 */
export async function fetchSplAuthorities(
  mint: string,
  rpcUrl = 'https://solana-rpc.publicnode.com',
): Promise<{
  mintAuthority: string | null
  freezeAuthority: string | null
  decimals: number | null
  isToken2022: boolean
  permanentDelegate: string | null
  transferFeeBps: number | null
  scaledUiAmountMultiplier: number | null
  ok: boolean
}> {
  if (!isSolanaPubkey(mint) || mint === '11111111111111111111111111111111') {
    return {
      mintAuthority: null,
      freezeAuthority: null,
      decimals: mint === '11111111111111111111111111111111' ? 9 : null,
      isToken2022: false,
      permanentDelegate: null,
      transferFeeBps: null,
      scaledUiAmountMultiplier: null,
      ok: false,
    }
  }
  const candidates = Array.from(
    new Set([rpcUrl, 'https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'].filter(Boolean)),
  )
  for (const endpoint of candidates) {
    const res = await fetchJson(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getAccountInfo',
        params: [mint, { encoding: 'jsonParsed' }],
      }),
    })
    const val = res?.result?.value
    const info = val?.data?.parsed?.info
    if (!info) continue
    const isToken2022 = String(val?.owner || '') === TOKEN_2022_PROGRAM
    const exts: Array<{ extension?: string; state?: Record<string, any> }> = Array.isArray(info.extensions)
      ? info.extensions
      : []
    let permanentDelegate: string | null = null
    let transferFeeBps: number | null = null
    let scaledUiAmountMultiplier: number | null = null
    for (const ext of exts) {
      if (ext?.extension === 'permanentDelegate' && typeof ext.state?.delegate === 'string') {
        permanentDelegate = ext.state.delegate
      }
      if (ext?.extension === 'transferFeeConfig') {
        const bps = asNum(
          ext.state?.newerTransferFee?.transferFeeBasisPoints ??
            ext.state?.olderTransferFee?.transferFeeBasisPoints,
        )
        if (bps !== null) transferFeeBps = bps
      }
      if (ext?.extension === 'scaledUiAmountConfig') {
        const mult = asNum(ext.state?.newMultiplier ?? ext.state?.multiplier)
        if (mult !== null) scaledUiAmountMultiplier = mult
      }
    }
    return {
      mintAuthority: typeof info.mintAuthority === 'string' ? info.mintAuthority : null,
      freezeAuthority: typeof info.freezeAuthority === 'string' ? info.freezeAuthority : null,
      decimals: asNum(info.decimals),
      isToken2022,
      permanentDelegate,
      transferFeeBps,
      scaledUiAmountMultiplier,
      ok: true,
    }
  }
  return {
    mintAuthority: null,
    freezeAuthority: null,
    decimals: null,
    isToken2022: false,
    permanentDelegate: null,
    transferFeeBps: null,
    scaledUiAmountMultiplier: null,
    ok: false,
  }
}

/**
 * Live Jupiter Swap V2 quote (`https://api.jup.ag/swap/v2/order`) for accurate CLMM/DLMM/xStocks exit pricing.
 * Strictly uses Jupiter Swap V2 (zero legacy v6 or v1 lite hosts).
 */
export async function quoteJupiterSwapV2ToUsdc(params: {
  inputMint: string
  rawUnits: bigint
  jupiterApiKey?: string
}): Promise<{ outUsdc: number; source: string } | null> {
  if (params.rawUnits <= 0n) return null
  const mint = params.inputMint === '11111111111111111111111111111111' ? WSOL_MINT : params.inputMint
  if (STABLECOIN_MINTS.has(mint)) return null

  const headers: Record<string, string> = {}
  if (params.jupiterApiKey) {
    headers['x-api-key'] = params.jupiterApiKey
  }

  const url = `https://api.jup.ag/swap/v2/order?inputMint=${encodeURIComponent(mint)}&outputMint=${USDC_MINT}&amount=${params.rawUnits.toString()}`
  const jup = await fetchJson(url, { headers })
  if (jup && jup.outAmount) {
    return { outUsdc: Math.round((Number(jup.outAmount) / 1e6) * 100) / 100, source: 'api.jup.ag/swap/v2/order' }
  }
  return null
}

/**
 * Deterministic multi-size exit depth simulation ($10K, $50K, $250K):
 * Queries live Jupiter Swap V2 (`/swap/v2/order`) first; falls back cleanly to CoinGecko reserve bound.
 */
export async function simulateExitDepth(params: {
  mint: string
  priceUsd: number | null
  decimals: number | null
  liquidityUsd: number | null
  sizesUsd?: number[]
  jupiterApiKey?: string
}): Promise<ExitDepthScenario[]> {
  const sizes = params.sizesUsd || [10_000, 50_000, 250_000]
  if (STABLECOIN_MINTS.has(params.mint)) {
    return sizes.map((orderUsd) => ({
      orderUsd,
      verdict: 'LIQUID',
      priceImpactPct: 0.01,
      outUsdc: orderUsd,
      source: 'stablecoin_par_reference',
    }))
  }

  const results: ExitDepthScenario[] = []
  for (const orderUsd of sizes) {
    let impactPct: number | null = null
    let outUsdc: number | null = null
    let source = 'unavailable'

    if (params.priceUsd && params.priceUsd > 0 && params.decimals !== null) {
      const units = BigInt(Math.max(1, Math.round((orderUsd / params.priceUsd) * 10 ** params.decimals)))
      const q = await quoteJupiterSwapV2ToUsdc({
        inputMint: params.mint,
        rawUnits: units,
        jupiterApiKey: params.jupiterApiKey,
      })
      if (q) {
        outUsdc = q.outUsdc
        impactPct = Math.round(Math.max(0, (1 - q.outUsdc / orderUsd) * 100) * 100) / 100
        source = q.source
      }
    }

    if (impactPct === null && params.liquidityUsd && params.liquidityUsd > 0) {
      impactPct = Math.round(Math.min(99.9, (orderUsd / (2 * params.liquidityUsd)) * 100) * 100) / 100
      outUsdc = Math.round(orderUsd * (1 - impactPct / 100) * 100) / 100
      source = 'coingecko_pool_reserve_depth_bound'
    }

    const verdict: ExitDepthScenario['verdict'] =
      impactPct === null
        ? 'UNAVAILABLE'
        : impactPct <= 2.0
          ? 'LIQUID'
          : impactPct <= 8.0
            ? 'SLIPPAGE_WARNING'
            : 'ILLIQUID_TRAP'

    results.push({ orderUsd, verdict, priceImpactPct: impactPct, outUsdc, source })
  }
  return results
}

export function scoreTreasuryDeterministically(params: {
  wallet: string
  squads?: ResolvedSquadsInfo
  policy?: Partial<TreasuryPolicyGuardrails>
  holdings: Array<{
    mint: string
    symbol: string
    balance: number
    balanceRaw?: string | null
    decimals?: number | null
    adjustedBalance?: number
    valueUsd: number | null
    realizableExitUsd?: number | null
    exitQuoteSource?: string
    xStocksMultiplier?: number | null
    permanentDelegate?: string | null
    freezeAuthority?: string | null
    transferFeeBps?: number | null
  }>
  realizedPnlUsd: number | null
  unrealizedPnlUsd: number | null
  burnRate30dUsd?: number | null
  burnPartial?: boolean
  runwayNote?: string
  splTransfers30d?: TreasuryAuditReport['splTransfers30d']
  /** False when no source could list the holdings. */
  balancesRead?: boolean
  coverageGaps?: string[]
  tokensWithoutMarket?: string[]
  mode: 'analyst_live' | 'demo_fallback'
  endpointsUsed: string[]
  nowIso?: string
}): TreasuryAuditReport {
  const now = params.nowIso || new Date().toISOString()
  const policy = resolvePolicy(params.policy)
  const squads: ResolvedSquadsInfo = params.squads || {
    isSquadsMultisig: false,
    inputAddress: params.wallet,
    multisigPda: null,
    vaultPda: params.wallet,
    vaultIndex: 0,
    threshold: null,
    membersCount: null,
    transactionIndex: null,
    staleTransactionIndex: null,
  }

  const coverageGaps = [
    ...(params.coverageGaps ?? []),
    ...params.holdings.filter((h) => h.valueUsd === null).map((h) => `${h.symbol} (${h.mint}) has no price`),
  ]
  const coverage: TreasuryAuditReport['coverage'] =
    params.balancesRead === false ? 'unavailable' : coverageGaps.length > 0 ? 'partial' : 'complete'

  // Shares use the exact sum. Dividing by a total already rounded to cents can give more than 100%.
  const exactTotal = params.holdings.reduce((s, h) => s + (h.valueUsd ?? 0), 0)
  const nominalTotal = Math.round(exactTotal * 100) / 100
  let realizableTotal = 0
  let stableUsd = 0
  let maxShare = 0
  const riskyPositions: string[] = []
  const memoFlags: string[] = []
  const xStocksPositions: TreasuryAuditReport['xStocksPositions'] = []
  let freezeActiveCount = 0

  const enriched: EnrichedHolding[] = params.holdings
    .map((h) => {
      // By mint only: anyone can name a token "USDC".
      const isStablecoin = STABLECOIN_MINTS.has(h.mint)
      const nom = h.valueUsd
      const exitUsd =
        h.realizableExitUsd !== undefined && h.realizableExitUsd !== null
          ? h.realizableExitUsd
          : nom !== null
            ? nom
            : null
      if (exitUsd !== null) realizableTotal += exitUsd
      const sharePct = exactTotal > 0 && nom !== null ? Math.min(100, Math.round((nom / exactTotal) * 10000) / 100) : null
      const haircutPct =
        nom !== null && nom > 0 && exitUsd !== null
          ? Math.round(Math.max(0, ((nom - exitUsd) / nom) * 100) * 100) / 100
          : null

      if (isStablecoin && nom) stableUsd += nom
      if (sharePct !== null && sharePct > maxShare) maxShare = sharePct
      if (!isStablecoin && sharePct !== null && sharePct > policy.maxSingleAssetPct) {
        riskyPositions.push(
          `${h.symbol} accounts for ${sharePct.toFixed(1)}% of vault NAV (single-asset concentration >${policy.maxSingleAssetPct}%)`,
        )
      }
      if (!isStablecoin && h.freezeAuthority) {
        freezeActiveCount++
        riskyPositions.push(`${h.symbol} has ACTIVE freeze authority (${h.freezeAuthority.slice(0, 8)}..)`)
      }
      if (!isStablecoin && h.permanentDelegate) {
        riskyPositions.push(`${h.symbol} has Token-2022 permanentDelegate (${h.permanentDelegate.slice(0, 8)}..)`)
      }
      if (h.xStocksMultiplier !== null && h.xStocksMultiplier !== undefined) {
        const adj = h.adjustedBalance ?? h.balance * h.xStocksMultiplier
        xStocksPositions.push({
          mint: h.mint,
          symbol: h.symbol,
          rawBalance: h.balance,
          scaledUiMultiplier: h.xStocksMultiplier,
          adjustedBalance: adj,
        })
      }

      return {
        mint: h.mint,
        symbol: h.symbol,
        balance: h.balance,
        balanceRaw: h.balanceRaw ?? null,
        decimals: h.decimals ?? null,
        adjustedBalance: h.adjustedBalance ?? h.balance,
        nominalValueUsd: nom,
        realizableExitUsd: exitUsd !== null ? Math.round(exitUsd * 100) / 100 : null,
        haircutPct,
        exitQuoteSource: h.exitQuoteSource || (isStablecoin ? 'stablecoin_par' : 'coingecko_spot'),
        sharePct,
        isStablecoin,
        xStocksMultiplier: h.xStocksMultiplier ?? null,
        permanentDelegate: h.permanentDelegate ?? null,
        freezeAuthority: h.freezeAuthority ?? null,
        transferFeeBps: h.transferFeeBps ?? null,
      }
    })
    .sort((a, b) => (b.nominalValueUsd ?? 0) - (a.nominalValueUsd ?? 0))

  realizableTotal = Math.round(realizableTotal * 100) / 100
  const haircutBps =
    nominalTotal > 0 ? Math.max(0, Math.round(((nominalTotal - realizableTotal) / nominalTotal) * 10000)) : 0
  const stableRatio = exactTotal > 0 ? Math.min(100, Math.round((stableUsd / exactTotal) * 10000) / 100) : null

  // Runway calculation from 30-day trailing burn rate
  const burn30 = params.burnRate30dUsd ?? null
  const dailyBurn = burn30 !== null && burn30 > 0 ? Math.round((burn30 / 30) * 100) / 100 : null
  const runwayDays =
    coverage !== 'unavailable' && dailyBurn !== null ? Math.round((stableUsd / dailyBurn) * 10) / 10 : null
  const runwayNote =
    params.runwayNote ?? (burn30 === 0 ? 'No stablecoin spending in the window, so there is no burn rate to divide by' : '')

  const policyBreaches: PolicyBreach[] = []
  if (coverage === 'complete') {
    if (stableRatio !== null && stableRatio < policy.targetStablePct) {
      policyBreaches.push({
        rule: 'stable_reserve',
        actual: stableRatio,
        limit: policy.targetStablePct,
        detail: `Stablecoins are ${stableRatio}% of the treasury, below the ${policy.targetStablePct}% minimum`,
      })
    }
    for (const h of enriched) {
      if (h.isStablecoin || h.sharePct === null || h.sharePct <= policy.maxSingleAssetPct) continue
      policyBreaches.push({
        rule: 'single_asset',
        actual: h.sharePct,
        limit: policy.maxSingleAssetPct,
        detail: `${h.symbol} is ${h.sharePct}% of the treasury, above the ${policy.maxSingleAssetPct}% limit`,
      })
    }
    if (runwayDays !== null && !params.burnPartial && runwayDays < policy.minRunwayDays) {
      policyBreaches.push({
        rule: 'runway',
        actual: runwayDays,
        limit: policy.minRunwayDays,
        detail: `Stablecoin runway is ${runwayDays} days, below the ${policy.minRunwayDays}-day minimum`,
      })
    }
  }

  const recommendations: string[] = []
  if (stableRatio !== null && stableRatio < policy.targetStablePct) {
    recommendations.push(
      `Stablecoin reserve alert: only ${stableRatio.toFixed(1)}% in USD stablecoins ($${Math.round(stableUsd).toLocaleString()}). Propose Squads v4 rebalance into >=${policy.targetStablePct}% USDC.`,
    )
    memoFlags.push(`STABLE<${policy.targetStablePct}%`)
  }
  if (maxShare > policy.maxSingleAssetPct && enriched[0] && !enriched[0].isStablecoin) {
    recommendations.push(
      `Cap ${enriched[0].symbol} below ${policy.maxSingleAssetPct}% via liquidity-bounded Squads v4 + Jupiter Swap V2 proposal.`,
    )
    memoFlags.push(`CONC>${policy.maxSingleAssetPct}%`)
  }
  if (freezeActiveCount > 0) memoFlags.push(`FREEZE_AUTH:${freezeActiveCount}`)
  if (xStocksPositions.length > 0) memoFlags.push(`XSTOCK_DRIP:${xStocksPositions.length}`)
  if (runwayDays !== null && runwayDays < policy.minRunwayDays) {
    recommendations.push(`Stablecoin runway is ${runwayDays} days at current $${dailyBurn}/day 30d burn rate (policy floor: ${policy.minRunwayDays}d).${params.burnPartial ? ' Some transfers could not be read.' : ''}`)
    memoFlags.push(`RUNWAY<${policy.minRunwayDays}D`)
  }

  let overallVerdict: TreasuryAuditReport['overallVerdict'] = 'HEALTHY'
  if (coverage !== 'complete' || nominalTotal <= 0) {
    overallVerdict = 'UNVERIFIED'
  } else if (
    (stableRatio !== null && stableRatio < Math.min(15, policy.targetStablePct / 2)) ||
    (maxShare > Math.max(75, policy.maxSingleAssetPct) && enriched[0] && !enriched[0].isStablecoin)
  ) {
    overallVerdict = squads.isSquadsMultisig ? 'REBALANCE_REQUIRED' : 'CRITICAL'
  } else if ((stableRatio !== null && stableRatio < policy.targetStablePct) || riskyPositions.length > 0 || policyBreaches.length > 0 || haircutBps > policy.maxSwapHaircutBps) {
    overallVerdict = 'CONCENTRATED'
  }

  // Rebalance action plan targeting policy.targetStablePct USDC reserve + liquidity-bounded TWAP tranche sizing!
  const targetStablePct = policy.targetStablePct
  const usdcDeficitUsd =
    stableRatio !== null && stableRatio < targetStablePct
      ? Math.max(0, Math.round((nominalTotal * (targetStablePct / 100) - stableUsd) * 100) / 100)
      : 0
  const topVolatile = enriched.find((h) => !h.isStablecoin && (h.nominalValueUsd ?? 0) > 0) || null
  // Sell enough to cure every breach at once. The margin keeps slippage and small price moves from
  // leaving the treasury a fraction short, which would trigger another proposal.
  const required = policyBreaches.length > 0
  const excessUsd =
    topVolatile && (topVolatile.sharePct ?? 0) > policy.maxSingleAssetPct
      ? (topVolatile.nominalValueUsd ?? 0) - (exactTotal * policy.maxSingleAssetPct) / 100
      : 0
  const runwayDeficitUsd =
    dailyBurn !== null && policyBreaches.some((b) => b.rule === 'runway')
      ? Math.max(0, policy.minRunwayDays * dailyBurn - stableUsd)
      : 0
  const recommendedTrimUsd =
    required && topVolatile
      ? Math.round(
          Math.min(
            Math.max(usdcDeficitUsd, excessUsd, runwayDeficitUsd) + (exactTotal * REBALANCE_MARGIN_PCT) / 100,
            topVolatile.nominalValueUsd ?? 0,
          ) * 100,
        ) / 100
      : 0
  const recommendedTrimRawUnits = topVolatile
    ? computeRawUnitsForUsdTrim({
        balance: topVolatile.balance,
        balanceRaw: topVolatile.balanceRaw,
        decimals: topVolatile.decimals,
        nominalValueUsd: topVolatile.nominalValueUsd,
        trimUsd: recommendedTrimUsd,
      })
    : null

  const topHaircutBps =
    topVolatile && topVolatile.haircutPct !== null ? Math.round(topVolatile.haircutPct * 100) : haircutBps
  const trimFractionOfBag =
    topVolatile && (topVolatile.nominalValueUsd ?? 0) > 0
      ? Math.min(1, recommendedTrimUsd / (topVolatile.nominalValueUsd ?? 1))
      : 1
  const estFullTrimHaircutBps =
    required && recommendedTrimUsd > 0 ? Math.max(1, Math.round(topHaircutBps * trimFractionOfBag)) : null

  let strategy: TreasuryAuditReport['rebalancePlan']['tranchePlan']['strategy'] = 'NO_REBALANCE_NEEDED'
  let requiredTranches = 0
  let tranche1Usd = 0
  let tranche1RawUnits: string | null = null

  if (required && recommendedTrimUsd > 0) {
    if (estFullTrimHaircutBps !== null && estFullTrimHaircutBps > policy.maxSwapHaircutBps) {
      strategy = 'LIQUIDITY_BOUNDED_TWAP_TRANCHE'
      requiredTranches = Math.max(2, Math.min(20, Math.ceil(estFullTrimHaircutBps / policy.maxSwapHaircutBps)))
      tranche1Usd = Math.round((recommendedTrimUsd / requiredTranches) * 100) / 100
      if (recommendedTrimRawUnits && /^\d+$/.test(recommendedTrimRawUnits)) {
        const div = BigInt(recommendedTrimRawUnits) / BigInt(requiredTranches)
        tranche1RawUnits = (div > 0n ? div : 1n).toString()
      }
      recommendations.push(
        `Liquidity guardrail triggered: full $${recommendedTrimUsd.toLocaleString()} ${topVolatile?.symbol || 'SPL'} trim estimates ~${estFullTrimHaircutBps} bps impact (> ${policy.maxSwapHaircutBps} bps cap). Sizing Proposal #1 to Tranche 1 of ${requiredTranches} ($${tranche1Usd.toLocaleString()}).`,
      )
    } else {
      strategy = 'SINGLE_ATOMIC_SWAP'
      requiredTranches = 1
      tranche1Usd = recommendedTrimUsd
      tranche1RawUnits = recommendedTrimRawUnits
    }
  }

  if (coverage !== 'complete') {
    recommendations.push(`Not assessed against the policy: ${coverageGaps.join('; ') || 'balances could not be read'}.`)
  } else if (recommendations.length === 0) {
    recommendations.push('Vault reserves, liquidity haircut, and diversification sit within institutional guardrails.')
  }

  const rebalancePlan: TreasuryAuditReport['rebalancePlan'] = {
    required,
    targetStablecoinPct: targetStablePct,
    usdcDeficitUsd,
    primaryTrimMint: topVolatile?.mint ?? null,
    primaryTrimSymbol: topVolatile?.symbol ?? null,
    recommendedTrimUsd,
    recommendedTrimRawUnits,
    tranchePlan: {
      strategy,
      maxSwapHaircutBps: policy.maxSwapHaircutBps,
      requiredTranches,
      tranche1Usd,
      tranche1RawUnits,
      estimatedFullTrimHaircutBps: estFullTrimHaircutBps,
      estimatedTranche1ImpactBps: null,
      tranche1OutUsdc: null,
    },
  }

  const nextSqdsTx = squads.transactionIndex ? String(Number(squads.transactionIndex) + 1) : '0'
  const evidenceBasis = JSON.stringify({
    vault: squads.vaultPda,
    multisig: squads.multisigPda,
    nominalTotal,
    realizableTotal,
    haircutBps,
    stableRatio,
    maxShare,
    coverage,
    burn30,
    runwayDays,
    holdingsCount: enriched.length,
    now,
  })
  const canonicalMemo = buildCanonicalMemoV2({
    vault: squads.vaultPda,
    verdict: overallVerdict,
    navUsd: nominalTotal,
    exitNavUsd: realizableTotal,
    haircutBps,
    maxConcPct: nominalTotal > 0 ? maxShare : null,
    flags: memoFlags,
    squadsTxIndex: nextSqdsTx,
    evidenceJson: evidenceBasis,
    tsSec: Math.floor(Date.parse(now) / 1000),
  })

  const primarySrc =
    params.endpointsUsed.find((e) => e.includes('coingecko') || e.includes('geckoterminal')) ||
    params.endpointsUsed[0] ||
    'pro-api.coingecko.com/api/v3/onchain/wallets/balances'
  const exitSources = enriched.filter((h) => (h.nominalValueUsd ?? 0) > 0).map((h) => h.exitQuoteSource)
  const exitSrc = Array.from(new Set(exitSources)).join(' + ') || primarySrc
  const exitPartial =
    coverage === 'partial' ||
    enriched.some((h) => !h.isStablecoin && h.exitQuoteSource === 'coingecko_spot' && (h.nominalValueUsd ?? 0) >= MIN_EXIT_QUOTE_USD)
  const known = <T>(v: T): T | null => (coverage === 'unavailable' ? null : v)
  const xferSrc = 'pro-api.coingecko.com/api/v3/onchain/networks/solana/wallets/transfers'

  return {
    wallet: squads.vaultPda,
    squads,
    mode: params.mode,
    overallVerdict,
    coverage,
    coverageGaps,
    tokensWithoutMarket: params.tokensWithoutMarket ?? [],
    policyBreaches,
    totalUsd: grounded(known(nominalTotal), primarySrc, now, coverage === 'partial'),
    realizableExitNavUsd: grounded(known(realizableTotal), exitSrc, now, exitPartial),
    liquidityHaircutBps: grounded(known(haircutBps), exitSrc, now, exitPartial),
    stablecoinRatioPct: grounded(stableRatio, primarySrc, now, coverage === 'partial'),
    topHoldingConcentrationPct: grounded(exactTotal > 0 ? maxShare : null, primarySrc, now, coverage === 'partial'),
    holdingsCount: enriched.length,
    realizedPnlUsd: grounded(params.realizedPnlUsd, 'pro-api.coingecko.com/api/v3/onchain/wallets/pnl', now),
    unrealizedPnlUsd: grounded(params.unrealizedPnlUsd, 'pro-api.coingecko.com/api/v3/onchain/wallets/pnl', now),
    burnRate30dUsd: grounded(burn30, xferSrc, now, params.burnPartial),
    dailyBurnUsd: grounded(dailyBurn, xferSrc, now, params.burnPartial),
    runwayDays: grounded(runwayDays, xferSrc, now, params.burnPartial || coverage === 'partial'),
    runwayNote,
    splTransfers30d: params.splTransfers30d || {
      windowDays: 30,
      inCount: 0,
      outCount: 0,
      uniqueTxCount: 0,
      swapTxCount: 0,
      historyDays: null,
      note: 'Transfers were not read',
    },
    xStocksPositions,
    policy,
    rebalancePlan,
    holdings: enriched.slice(0, 20),
    riskyPositions,
    recommendations,
    memoDigest: canonicalMemo.json,
    memoCompactPipe: canonicalMemo.compactPipe,
    memoByteLength: canonicalMemo.byteLength,
    evidenceSha256: canonicalMemo.evSha256,
    endpointsUsed: params.endpointsUsed,
    attribution: ATTRIBUTION,
    auditedAt: now,
  }
}

export async function auditSolanaToken(params: {
  mint: string
  proKey?: string
  rpcUrl?: string
  jupiterApiKey?: string
}): Promise<TokenRiskReport> {
  const now = new Date().toISOString()
  const key = (params.proKey || '').trim()
  const gt = 'https://api.geckoterminal.com/api/v2'
  const rpcUrl = params.rpcUrl || 'https://solana-rpc.publicnode.com'

  const [tokRes, infoRes, poolsRes, holdersRes, rpcAuth] = await Promise.all([
    cgGet(key, `/onchain/networks/solana/tokens/${params.mint}`, `${gt}/networks/solana/tokens/${params.mint}`),
    cgGet(key, `/onchain/networks/solana/tokens/${params.mint}/info`, `${gt}/networks/solana/tokens/${params.mint}/info`),
    cgGet(
      key,
      `/onchain/networks/solana/tokens/${params.mint}/pools?page=1`,
      `${gt}/networks/solana/tokens/${params.mint}/pools?page=1`,
    ),
    cgGet(key, `/onchain/networks/solana/tokens/${params.mint}/top_holders?holders=40`),
    fetchSplAuthorities(params.mint, rpcUrl),
  ])

  const tokAttr = tokRes.data?.data?.attributes || {}
  const infoAttr = infoRes.data?.data?.attributes || {}
  const poolsList: any[] = Array.isArray(poolsRes.data?.data) ? poolsRes.data.data : []

  const priceUsd = asNum(tokAttr.price_usd)
  const liquidityUsd = asNum(tokAttr.total_reserve_in_usd)
  const fdvUsd = asNum(tokAttr.fdv_usd)
  const volume24hUsd = asNum(tokAttr?.volume_usd?.h24)
  const gtScore = asNum(infoAttr.gt_score)
  const symbol = String(tokAttr.symbol || infoAttr.symbol || 'UNKNOWN').toUpperCase()
  const name = String(tokAttr.name || infoAttr.name || 'Unknown Solana Token')

  // Cross-filter DEX pool reserve addresses AND actual CLMM/DLMM/Whirlpool SPL token vaults via Solana RPC!
  const poolAddresses = new Set<string>()
  for (const p of poolsList) {
    if (typeof p?.attributes?.address === 'string') poolAddresses.add(p.attributes.address)
  }

  let top10: number | null = null
  let poolVaultsExcludedCount = 0
  const rawHolders: any[] = Array.isArray(holdersRes.data?.data?.attributes?.holders)
    ? holdersRes.data.data.attributes.holders
    : []
  const rpcExcludedVaults =
    rawHolders.length > 0
      ? await identifyDexPoolVaultHolders(
          rawHolders.slice(0, 15).map((h: any) => String(h?.address || '')),
          poolAddresses,
          rpcUrl,
        )
      : new Set<string>()

  if (rawHolders.length > 0) {
    const nonLp = []
    for (const h of rawHolders) {
      const addr = String(h?.address || '')
      const lbl = String(h?.label || '').toLowerCase()
      const isPoolVault =
        poolAddresses.has(addr) ||
        rpcExcludedVaults.has(addr) ||
        /raydium|orca|meteora|whirlpool|pump\.fun|liquidity|pool|vault|authority|amm/i.test(lbl)
      if (isPoolVault) {
        poolVaultsExcludedCount++
        continue
      }
      nonLp.push(h)
      if (nonLp.length === 10) break
    }
    const sum = nonLp.reduce((acc: number, h: any) => acc + (asNum(h?.percentage) ?? 0), 0)
    if (sum > 0) top10 = Math.round(sum * 100) / 100
  }
  if (top10 === null) {
    top10 = asNum(infoAttr?.holders?.distribution_percentage?.top_10)
  }

  const exitDepth = await simulateExitDepth({
    mint: params.mint,
    priceUsd,
    decimals: rpcAuth.decimals ?? asNum(tokAttr.decimals),
    liquidityUsd,
    jupiterApiKey: params.jupiterApiKey,
  })

  const flags: string[] = []
  let riskScore = 10
  const isStable = STABLECOIN_MINTS.has(params.mint)
  const isRegulatedXStock = rpcAuth.scaledUiAmountMultiplier !== null

  if (isRegulatedXStock) {
    flags.push(`Regulated Token-2022 xStock RWA detected (ScaledUiAmountConfig multiplier: ${rpcAuth.scaledUiAmountMultiplier}x)`)
  }
  if (!isStable && !isRegulatedXStock && rpcAuth.ok && rpcAuth.mintAuthority) {
    flags.push(`Mint authority ACTIVE: ${rpcAuth.mintAuthority}`)
    riskScore += 35
  }
  if (!isStable && !isRegulatedXStock && rpcAuth.ok && rpcAuth.freezeAuthority) {
    flags.push(`Freeze authority ACTIVE: ${rpcAuth.freezeAuthority}`)
    riskScore += 25
  }
  if (!isStable && !isRegulatedXStock && rpcAuth.ok && rpcAuth.permanentDelegate) {
    flags.push(`Token-2022 permanentDelegate ACTIVE: ${rpcAuth.permanentDelegate}`)
    riskScore += 35
  }
  if (!isStable && rpcAuth.transferFeeBps !== null && rpcAuth.transferFeeBps > 500) {
    flags.push(`High Token-2022 transfer tax: ${(rpcAuth.transferFeeBps / 100).toFixed(2)}%`)
    riskScore += 30
  }
  if (!isStable && liquidityUsd !== null && liquidityUsd < 50_000) {
    flags.push(`Thin DEX liquidity: $${Math.round(liquidityUsd).toLocaleString()}`)
    riskScore += 30
  }
  if (!isStable && top10 !== null && top10 > 50) {
    if (isRegulatedXStock && liquidityUsd !== null && liquidityUsd >= 1_000_000) {
      flags.push(
        `Regulated RWA omnibus/custodian holdings: top 10 non-LP hold ${top10.toFixed(1)}% (${poolVaultsExcludedCount} DEX vaults excluded; deep $${(liquidityUsd / 1e6).toFixed(2)}M liquidity)`,
      )
    } else {
      flags.push(`High non-LP whale concentration: top 10 hold ${top10.toFixed(1)}%`)
      riskScore += isRegulatedXStock ? 15 : 25
    }
  }
  const trap50k = exitDepth.find((d) => d.orderUsd === 50_000 && d.verdict === 'ILLIQUID_TRAP')
  if (trap50k) {
    flags.push(`$50K exit triggers ${trap50k.priceImpactPct}% slippage — illiquid for treasury sizing`)
    riskScore += 20
  }
  if (priceUsd === null && liquidityUsd === null) {
    flags.push('Upstream CoinGecko market & liquidity data unavailable — refusing to issue PASS verdict')
    riskScore = 50
  }

  riskScore = Math.min(100, riskScore)
  const verdict: TokenRiskReport['verdict'] =
    priceUsd === null && liquidityUsd === null
      ? 'UNVERIFIED'
      : riskScore >= 60
        ? 'FAIL'
        : riskScore >= 30
          ? 'WARN'
          : 'PASS'

  const memoDigest = `LG1|TOK:${symbol}|V:${verdict}|R:${riskScore}|LIQ:${Math.round(liquidityUsd ?? 0)}|LPX:${poolVaultsExcludedCount}|CG`
  const endpointsUsed = [
    tokRes.data ? tokRes.source : null,
    infoRes.data ? infoRes.source : null,
    poolsRes.data ? poolsRes.source : null,
    holdersRes.data ? holdersRes.source : null,
    rpcAuth.ok ? 'solana-rpc:getAccountInfo(jsonParsed)' : null,
    exitDepth[0]?.source || null,
  ].filter(Boolean) as string[]

  return {
    mint: params.mint,
    symbol,
    name,
    mode: tokRes.livePro || infoRes.livePro ? 'analyst_live' : 'demo_fallback',
    verdict,
    riskScore,
    priceUsd: grounded(priceUsd, tokRes.source, now),
    liquidityUsd: grounded(liquidityUsd, tokRes.source, now),
    fdvUsd: grounded(fdvUsd, tokRes.source, now),
    volume24hUsd: grounded(volume24hUsd, tokRes.source, now),
    top10HolderPct: grounded(top10, holdersRes.data ? holdersRes.source : infoRes.source, now),
    poolVaultsExcludedCount,
    gtScore: grounded(gtScore, infoRes.source, now),
    // On chain, a revoked authority is null. That is an answer, not a failed lookup.
    mintAuthority: grounded(rpcAuth.ok ? (rpcAuth.mintAuthority ?? 'revoked') : null, 'solana-rpc:getAccountInfo', now),
    freezeAuthority: grounded(rpcAuth.ok ? (rpcAuth.freezeAuthority ?? 'revoked') : null, 'solana-rpc:getAccountInfo', now),
    permanentDelegate: grounded(rpcAuth.ok ? (rpcAuth.permanentDelegate ?? 'none') : null, 'solana-rpc:token2022', now),
    transferFeeBps: grounded(rpcAuth.ok ? (rpcAuth.transferFeeBps ?? 0) : null, 'solana-rpc:token2022', now),
    xStocksScaledUiMultiplier: grounded(
      rpcAuth.ok ? rpcAuth.scaledUiAmountMultiplier : null,
      'solana-rpc:scaledUiAmountConfig',
      now,
    ),
    exitDepth,
    flags,
    memoDigest,
    endpointsUsed,
    attribution: ATTRIBUTION,
    auditedAt: now,
  }
}

interface HoldingRow {
  mint: string
  symbol: string
  balance: number
  balanceRaw: string | null
  decimals: number | null
  priceUsd: number | null
  valueUsd: number | null
  reserveUsd: number | null
}

/** Parses one CoinGecko balance row. Returns null when the balance itself can't be read. */
function parseBalanceRow(r: any): HoldingRow | null {
  const a = r?.attributes || r || {}
  const decimals = asNum(a.decimals)
  const rawStr = /^\d+$/.test(String(a.balance_raw ?? '').trim()) ? String(a.balance_raw).trim() : null
  const balance =
    asNum(a.balance ?? a.amount) ?? (rawStr !== null && decimals !== null ? Number(rawStr) / 10 ** decimals : null)
  if (balance === null) return null
  const rawMint = String(a.token_address || a.contract_address || a.mint_address || a.address || '')
  const isNativeSol = a.token_type === 'native' || rawMint === '11111111111111111111111111111111' || rawMint === ''
  const priceUsd = asNum(a.price_usd)
  return {
    mint: isNativeSol ? WSOL_MINT : rawMint,
    symbol: String(a.symbol || a.token_symbol || (isNativeSol ? 'SOL' : 'SPL')).toUpperCase(),
    balance,
    balanceRaw: rawStr,
    decimals,
    priceUsd,
    valueUsd: asNum(a.value_usd ?? a.usd_value) ?? (priceUsd !== null ? priceUsd * balance : null),
    reserveUsd: asNum(a.total_reserve_in_usd ?? a.reserve_in_usd),
  }
}

interface HoldingsResult {
  read: boolean
  livePro: boolean
  holdings: HoldingRow[]
  gaps: string[]
  withoutMarket: string[]
  sources: string[]
}

/** Lists what the vault holds, and says what is missing instead of counting it as zero. */
async function fetchHoldings(key: string, vault: string, rpcUrl: string): Promise<HoldingsResult> {
  const gaps: string[] = []
  const withoutMarket: string[] = []
  const sources: string[] = []
  const rows: any[] = []
  let livePro = false
  let total: number | null = null

  for (let page = 1; page <= BALANCE_PAGES; page++) {
    const res = await cgGet(key, `/onchain/wallets/${vault}/balances?networks=solana&per_page=100${page > 1 ? `&page=${page}` : ''}`)
    const attr = res.data?.data?.attributes
    if (!Array.isArray(attr?.balances)) break
    if (page === 1) sources.push(res.source)
    livePro = res.livePro
    total = asNum(attr.total_holdings)
    rows.push(...attr.balances)
    if (attr.balances.length < 100) break
  }

  if (sources.length === 0) {
    // Without the Wallets API only native SOL can be read, so the treasury can't be assessed.
    try {
      const lamports = await new Connection(rpcUrl, 'confirmed').getBalance(new PublicKey(vault))
      const gt = await fetchJson(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/${WSOL_MINT}`)
      const price = asNum(gt?.data?.attributes?.price_usd)
      const balance = lamports / 1e9
      return {
        read: true,
        livePro: false,
        holdings: [
          {
            mint: WSOL_MINT,
            symbol: 'SOL',
            balance,
            balanceRaw: String(lamports),
            decimals: 9,
            priceUsd: price,
            valueUsd: price !== null ? price * balance : null,
            reserveUsd: asNum(gt?.data?.attributes?.total_reserve_in_usd),
          },
        ],
        gaps: [
          key
            ? 'CoinGecko /balances did not answer, so only native SOL was read'
            : 'Only native SOL was read: token balances need COINGECKO_PRO_API_KEY (Analyst plan)',
        ],
        withoutMarket,
        sources: ['solana-rpc:getBalance', 'api.geckoterminal.com/api/v2/networks/solana/tokens/' + WSOL_MINT],
      }
    } catch {
      return { read: false, livePro: false, holdings: [], gaps: ['No source could read the balances'], withoutMarket, sources }
    }
  }

  if (total !== null && total > rows.length) gaps.push(`${total - rows.length} of ${total} holdings were not returned`)

  const holdings: HoldingRow[] = []
  const unpriced: HoldingRow[] = []
  for (const row of rows) {
    const h = parseBalanceRow(row)
    if (!h) gaps.push(`The balance of ${String(row?.symbol || row?.address || 'a token')} could not be read`)
    else if (h.balance > 0) (h.valueUsd === null ? unpriced : holdings).push(h)
  }

  if (unpriced.length > 0) {
    // Ask a second endpoint before deciding a token has no price.
    const csv = unpriced.slice(0, 50).map((h) => h.mint).join(',')
    const px = await cgGet(
      key,
      `/simple/token_price/solana?contract_addresses=${encodeURIComponent(csv)}&vs_currencies=usd`,
      `https://api.coingecko.com/api/v3/simple/token_price/solana?contract_addresses=${encodeURIComponent(csv)}&vs_currencies=usd`,
    )
    if (px.data) sources.push(px.source)
    unpriced.forEach((h, i) => {
      const usd = asNum(px.data?.[h.mint]?.usd)
      if (usd !== null) {
        holdings.push({ ...h, priceUsd: usd, valueUsd: usd * h.balance })
      } else if (px.data && i < 50 && !h.reserveUsd && !STABLECOIN_MINTS.has(h.mint) && h.mint !== WSOL_MINT) {
        withoutMarket.push(h.symbol + ' (' + h.mint + ')')
      } else {
        holdings.push(h) // stays unpriced, which makes coverage partial
      }
    })
  }
  return { read: true, livePro, holdings, gaps, withoutMarket, sources }
}

/**
 * Stablecoin spending from CoinGecko transfer rows, grouped by transaction.
 * If one token leaves and another arrives in the same transaction, it is a swap and not spending.
 * Deposits in other transactions are not netted off, so the burn rate errs on the high side.
 */
export function summarizeStablecoinBurn(rows: any[]): {
  burnUsd: number
  swapTxCount: number
  txCount: number
  inCount: number
  outCount: number
  unreadable: number
} {
  const byTx = new Map<string, Map<string, number>>()
  let inCount = 0
  let outCount = 0
  let unreadable = 0
  for (const row of rows) {
    const a = row?.attributes || {}
    const mint = String(a.token_address || '')
    const isOut = String(a.direction || '').toLowerCase() === 'out'
    if (isOut) outCount++
    else inCount++
    const raw = asNum(a.amount_raw)
    const decimals = asNum(a.decimals)
    let amount = asNum(a.amount) ?? (raw !== null && decimals !== null ? raw / 10 ** decimals : null)
    if (amount === null) {
      if (STABLECOIN_MINTS.has(mint)) {
        unreadable++
        continue
      }
      amount = raw ?? 1 // only the direction matters for other tokens
    }
    const tx = String(a.tx_hash || row?.id || '')
    const net = byTx.get(tx) ?? new Map<string, number>()
    net.set(mint, (net.get(mint) ?? 0) + (isOut ? -amount : amount))
    byTx.set(tx, net)
  }

  let burnUsd = 0
  let swapTxCount = 0
  for (const net of byTx.values()) {
    const moves = Array.from(net.values())
    if (moves.some((v) => v < 0) && moves.some((v) => v > 0)) {
      swapTxCount++
      continue
    }
    for (const [mint, v] of net) if (v < 0 && STABLECOIN_MINTS.has(mint)) burnUsd -= v
  }
  return { burnUsd: Math.round(burnUsd * 100) / 100, swapTxCount, txCount: byTx.size, inCount, outCount, unreadable }
}

/**
 * Days of vault activity we can show, capped at the transfer window. Null when no RPC answers.
 * Some public RPCs keep only a day or two of signatures, so one short answer is not proof of a young
 * vault: keep asking until one covers the window, and take the longest.
 */
async function fetchHistoryDays(vault: string, rpcUrl: string, nowSec: number): Promise<number | null> {
  let longest: number | null = null
  for (const url of rpcCandidatesFor(rpcUrl)) {
    const res = await fetchJson(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getSignaturesForAddress',
        params: [vault, { limit: SIGNATURE_LIMIT }],
      }),
    })
    if (!Array.isArray(res?.result)) continue
    longest = Math.max(longest ?? 0, daysSince(asNum(res.result[res.result.length - 1]?.blockTime), nowSec))
    if (longest >= TRANSFER_WINDOW_DAYS) break
  }
  return longest
}

function daysSince(unixSec: number | null, nowSec: number): number {
  return unixSec === null ? 0 : Math.min(TRANSFER_WINDOW_DAYS, Math.floor(((nowSec - unixSec) / 86_400) * 10) / 10)
}

async function fetchTransfers(key: string, vault: string, toUnix: number) {
  const base = `/onchain/networks/solana/wallets/${vault}/transfers?from=${toUnix - TRANSFER_WINDOW_DAYS * 86_400}&to=${toUnix}&per_page=300`
  const rows: any[] = []
  let cursor: string | null = null
  let source = ''
  for (let page = 0; page < TRANSFER_PAGES; page++) {
    const res = await cgGet(key, cursor ? base + '&cursor=' + encodeURIComponent(cursor) : base)
    if (!Array.isArray(res.data?.data)) return page === 0 ? null : { rows, source, complete: false }
    source = res.source
    rows.push(...res.data.data)
    cursor = typeof res.data.meta?.next_cursor === 'string' && res.data.meta.next_cursor ? res.data.meta.next_cursor : null
    if (!cursor) return { rows, source, complete: true }
  }
  return { rows, source, complete: false }
}

export async function auditSolanaTreasury(params: {
  wallet: string
  vaultIndex?: number
  proKey?: string
  rpcUrl?: string
  jupiterApiKey?: string
  policy?: Partial<TreasuryPolicyGuardrails>
}): Promise<TreasuryAuditReport> {
  const key = (params.proKey || '').trim()
  const rpcUrl = params.rpcUrl || 'https://solana-rpc.publicnode.com'

  const squads = await resolveSquadsMultisigOrVault({ address: params.wallet, vaultIndex: params.vaultIndex ?? 0, rpcUrl })
  if (squads.accountStatus === 'other_program') throw new NotATreasuryError(params.wallet)
  if (squads.accountStatus === 'unreadable') {
    // The address might be a multisig. Auditing it as a plain wallet would describe the wrong account.
    return scoreTreasuryDeterministically({
      wallet: params.wallet,
      squads,
      policy: params.policy,
      holdings: [],
      realizedPnlUsd: null,
      unrealizedPnlUsd: null,
      balancesRead: false,
      coverageGaps: ['No Solana RPC could read this address'],
      runwayNote: 'Not computed: the address could not be read',
      mode: key ? 'analyst_live' : 'demo_fallback',
      endpointsUsed: [],
    })
  }
  const targetVault = squads.vaultPda

  // Rounded to the minute so repeated audits can share CoinGecko's cached answer.
  const nowSec = Math.floor(Date.now() / 1000)
  const toUnix = nowSec - (nowSec % 60)

  const [held, pnlRes, transfers, signatureDays] = await Promise.all([
    fetchHoldings(key, targetVault, rpcUrl),
    cgGet(key, `/onchain/wallets/${targetVault}/pnl?networks=solana`),
    fetchTransfers(key, targetVault, toUnix),
    fetchHistoryDays(targetVault, rpcUrl, nowSec),
  ])

  const endpointsUsed: string[] = []
  if (squads.isSquadsMultisig) endpointsUsed.push('solana-rpc:squads-v4-multisig-pda')
  endpointsUsed.push(...held.sources)
  const rawHoldings = held.holdings

  // Step 2: Inspect top 5 non-stablecoin positions on Solana RPC (Token-2022 xStocks/freeze/delegate) + Jupiter Swap V2 exit haircut
  const sortedForEnrichment = [...rawHoldings].sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0))
  const topVolatileMints = sortedForEnrichment
    .filter((h) => !STABLECOIN_MINTS.has(h.mint) && (h.valueUsd ?? 0) >= MIN_EXIT_QUOTE_USD)
    .slice(0, 5)

  const enrichmentMap = new Map<
    string,
    {
      realizableExitUsd: number | null
      exitQuoteSource: string
      xStocksMultiplier: number | null
      permanentDelegate: string | null
      freezeAuthority: string | null
      transferFeeBps: number | null
    }
  >()

  let jupUsed = false
  let rpcInspected = false

  await Promise.all(
    topVolatileMints.map(async (h) => {
      const rpcInfo = await fetchSplAuthorities(h.mint, rpcUrl)
      if (rpcInfo.ok) rpcInspected = true
      const dec = rpcInfo.decimals ?? h.decimals ?? (h.symbol === 'SOL' ? 9 : 6)
      let realizableExitUsd: number | null = h.valueUsd
      let exitQuoteSource = 'coingecko_spot'

      // Precision fix: pass exact integer BigInt(balance_raw) directly into Jupiter Swap V2
      // (avoids Number.MAX_SAFE_INTEGER overflow on >90B meme bags AND avoids scaling raw SPL units by xStocks UI multiplier)
      let rawUnits: bigint | null = null
      if (h.balanceRaw && /^\d+$/.test(h.balanceRaw) && h.balanceRaw !== '0') {
        rawUnits = BigInt(h.balanceRaw)
      } else if (h.balance > 0 && dec !== null) {
        const wholeStr = h.balance.toFixed(Math.min(dec, 9))
        const [intPart, fracPart = ''] = wholeStr.split('.')
        const paddedFrac = fracPart.padEnd(dec, '0').slice(0, dec)
        const combined = `${intPart}${paddedFrac}`.replace(/^0+/, '') || '0'
        if (combined !== '0') rawUnits = BigInt(combined)
      }

      if (rawUnits && rawUnits > 0n) {
        const q = await quoteJupiterSwapV2ToUsdc({
          inputMint: h.mint,
          rawUnits,
          jupiterApiKey: params.jupiterApiKey,
        })
        if (q) {
          jupUsed = true
          realizableExitUsd = q.outUsdc
          exitQuoteSource = q.source
        } else if (h.valueUsd && h.reserveUsd && h.reserveUsd > 0) {
          const slip = Math.min(0.95, h.valueUsd / (2 * h.reserveUsd))
          realizableExitUsd = Math.round(h.valueUsd * (1 - slip) * 100) / 100
          exitQuoteSource = 'coingecko_pool_reserve_depth_bound'
        }
      }

      enrichmentMap.set(h.mint, {
        realizableExitUsd,
        exitQuoteSource,
        xStocksMultiplier: rpcInfo.scaledUiAmountMultiplier,
        permanentDelegate: rpcInfo.permanentDelegate,
        freezeAuthority: rpcInfo.freezeAuthority,
        transferFeeBps: rpcInfo.transferFeeBps,
      })
    }),
  )

  if (jupUsed) endpointsUsed.push('api.jup.ag/swap/v2/order')
  if (rpcInspected) endpointsUsed.push('solana-rpc:getAccountInfo(token2022/xStocks)')

  // Step 3: stablecoin burn and runway
  const burn = transfers ? summarizeStablecoinBurn(transfers.rows) : null
  const oldestTransfer = Math.min(
    ...(transfers?.rows ?? []).map((r) => Date.parse(r?.attributes?.block_timestamp) / 1000).filter(Number.isFinite),
  )
  const historyDays = Number.isFinite(oldestTransfer)
    ? Math.max(signatureDays ?? 0, daysSince(oldestTransfer, nowSec))
    : signatureDays
  if (transfers) endpointsUsed.push(transfers.source)
  if (signatureDays !== null) endpointsUsed.push('solana-rpc:getSignaturesForAddress')
  const burnPartial = transfers !== null && burn !== null && (!transfers.complete || burn.unreadable > 0)

  let burnRate30dUsd: number | null = null
  let runwayNote: string
  if (!burn) runwayNote = 'Transfers could not be read from CoinGecko'
  else if (historyDays === null) runwayNote = 'The age of the vault could not be confirmed, so no burn rate is given'
  else if (historyDays < MIN_HISTORY_DAYS) {
    runwayNote = `Insufficient history (${Math.floor(historyDays)} days found, ${MIN_HISTORY_DAYS} needed)`
  } else {
    burnRate30dUsd = Math.round((burn.burnUsd / historyDays) * 30 * 100) / 100
    runwayNote = burnPartial
      ? 'Some transfers could not be read, so real spending may be higher'
      : burn.burnUsd === 0
        ? `No stablecoin spending in the last ${Math.floor(historyDays)} days, so there is no burn rate to divide by`
        : `Stablecoin spending over ${Math.floor(historyDays)} days, excluding swaps`
  }

  let realizedPnlUsd: number | null = null
  let unrealizedPnlUsd: number | null = null
  if (pnlRes.data) {
    endpointsUsed.push(pnlRes.source)
    const p = pnlRes.data?.data?.attributes || pnlRes.data?.data || pnlRes.data || {}
    realizedPnlUsd = asNum(p.realized_pnl_usd ?? p.total_realized_pnl_usd)
    unrealizedPnlUsd = asNum(p.unrealized_pnl_usd ?? p.total_unrealized_pnl_usd)
  }

  const enrichedInputs = rawHoldings.map((h) => {
    const extra = enrichmentMap.get(h.mint)
    const mult = extra?.xStocksMultiplier ?? null
    return {
      mint: h.mint,
      symbol: h.symbol,
      balance: h.balance,
      balanceRaw: h.balanceRaw,
      decimals: h.decimals,
      adjustedBalance: mult ? h.balance * mult : h.balance,
      valueUsd: h.valueUsd,
      realizableExitUsd: extra?.realizableExitUsd ?? h.valueUsd,
      exitQuoteSource: extra?.exitQuoteSource,
      xStocksMultiplier: mult,
      permanentDelegate: extra?.permanentDelegate ?? null,
      freezeAuthority: extra?.freezeAuthority ?? null,
      transferFeeBps: extra?.transferFeeBps ?? null,
    }
  })

  const report = scoreTreasuryDeterministically({
    wallet: targetVault,
    squads,
    policy: params.policy,
    holdings: enrichedInputs,
    realizedPnlUsd,
    unrealizedPnlUsd,
    burnRate30dUsd,
    burnPartial,
    runwayNote,
    splTransfers30d: {
      windowDays: TRANSFER_WINDOW_DAYS,
      inCount: burn?.inCount ?? 0,
      outCount: burn?.outCount ?? 0,
      uniqueTxCount: burn?.txCount ?? 0,
      swapTxCount: burn?.swapTxCount ?? 0,
      historyDays,
      note: !transfers
        ? 'CoinGecko /transfers could not be read'
        : (transfers.complete ? 'All' : 'Only the most recent') +
          ' token transfers in the window, from CoinGecko /transfers. It does not cover native SOL, so a swap paid out in native SOL can look like spending.',
    },
    balancesRead: held.read,
    coverageGaps: held.gaps,
    tokensWithoutMarket: held.withoutMarket,
    mode: held.livePro ? 'analyst_live' : 'demo_fallback',
    endpointsUsed,
  })

  // Price the exact tranche we would sell
  const tp = report.rebalancePlan.tranchePlan
  if (report.rebalancePlan.required && report.rebalancePlan.primaryTrimMint && /^[1-9]\d*$/.test(tp.tranche1RawUnits ?? '')) {
    const t1Quote = await quoteJupiterSwapV2ToUsdc({
      inputMint: report.rebalancePlan.primaryTrimMint,
      rawUnits: BigInt(tp.tranche1RawUnits!),
      jupiterApiKey: params.jupiterApiKey,
    })
    if (t1Quote) {
      tp.tranche1OutUsdc = t1Quote.outUsdc
      tp.estimatedTranche1ImpactBps =
        tp.tranche1Usd > 0 ? Math.max(0, Math.round((1 - t1Quote.outUsdc / tp.tranche1Usd) * 10000)) : null
    }
  }

  return report
}

/**
 * What the proposal builder should sell. The amount is null when the policy is met or the audit is
 * incomplete, so a healthy or unverified treasury never produces a sale.
 */
export function rebalanceDirectiveFrom(audit: TreasuryAuditReport) {
  const plan = audit.rebalancePlan
  return {
    primaryTrimMint: plan.primaryTrimMint,
    primaryTrimSymbol: plan.primaryTrimSymbol,
    recommendedTrimUsd: plan.tranchePlan.tranche1Usd,
    usdcDeficitUsd: plan.usdcDeficitUsd,
    nominalNavUsd: audit.totalUsd.value ?? 0,
    realizableExitNavUsd: audit.realizableExitNavUsd.value ?? audit.totalUsd.value ?? 0,
    trimRawUnits: plan.required ? plan.tranchePlan.tranche1RawUnits : null,
    trancheNumber: 1,
    totalTranches: plan.tranchePlan.requiredTranches,
    maxPriceShortfallBps: audit.policy.maxSwapHaircutBps,
  }
}
