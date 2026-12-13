import { Connection, PublicKey } from '@solana/web3.js'
import {
  buildCanonicalMemoV2,
  type ResolvedSquadsInfo,
  resolveSquadsMultisigOrVault,
} from './squads-proposal.ts'

export interface GroundedMetric<T> {
  value: T | null
  source: string
  fetchedAt: string
  status: 'grounded' | 'unavailable'
}

export interface ExitDepthScenario {
  orderUsd: number
  verdict: 'LIQUID' | 'SLIPPAGE_WARNING' | 'ILLIQUID_TRAP' | 'UNAVAILABLE'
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

export interface TreasuryAuditReport {
  wallet: string
  squads: ResolvedSquadsInfo
  mode: 'analyst_live' | 'demo_fallback'
  overallVerdict: 'HEALTHY' | 'CONCENTRATED' | 'CRITICAL' | 'REBALANCE_REQUIRED'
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
  splTransfers30d: {
    windowDays: number
    inCount: number
    outCount: number
    uniqueTxCount: number
    nativeSolSignaturesSampled: number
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

function grounded<T>(value: T | null, source: string, now: string): GroundedMetric<T> {
  return {
    value,
    source,
    fetchedAt: now,
    status: value !== null ? 'grounded' : 'unavailable',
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
}): Promise<{ outUsdc: number; priceImpactPct: number | null; source: string } | null> {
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
    const outUsdc = Math.round((Number(jup.outAmount) / 1e6) * 100) / 100
    const pi = asNum(jup.priceImpactPct)
    // Jupiter Swap V2 priceImpactPct is returned as a decimal fraction (e.g. -0.00093 = 0.09%) or percent; normalize cleanly
    const impactPct =
      pi !== null ? Math.round(Math.abs(pi <= 1 && pi >= -1 ? pi * 100 : pi) * 100) / 100 : null
    return { outUsdc, priceImpactPct: impactPct, source: 'api.jup.ag/swap/v2/order' }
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
        // Effective haircut relative to nominal order size if priceImpactPct wasn't supplied
        impactPct =
          q.priceImpactPct !== null
            ? q.priceImpactPct
            : Math.round(Math.max(0, ((orderUsd - q.outUsdc) / orderUsd) * 100) * 100) / 100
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
  splTransfers30d?: TreasuryAuditReport['splTransfers30d']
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

  const nominalTotal = Math.round(params.holdings.reduce((s, h) => s + (h.valueUsd ?? 0), 0) * 100) / 100
  let realizableTotal = 0
  let stableUsd = 0
  let maxShare = 0
  const riskyPositions: string[] = []
  const memoFlags: string[] = []
  const xStocksPositions: TreasuryAuditReport['xStocksPositions'] = []
  let freezeActiveCount = 0

  const enriched: EnrichedHolding[] = params.holdings
    .map((h) => {
      const isStablecoin =
        STABLECOIN_MINTS.has(h.mint) || ['USDC', 'USDT', 'PYUSD', 'USDS'].includes(h.symbol.toUpperCase())
      const nom = h.valueUsd
      const exitUsd =
        h.realizableExitUsd !== undefined && h.realizableExitUsd !== null
          ? h.realizableExitUsd
          : nom !== null
            ? nom
            : null
      if (exitUsd !== null) realizableTotal += exitUsd
      const sharePct = nominalTotal > 0 && nom !== null ? Math.round((nom / nominalTotal) * 10000) / 100 : null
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
  const stableRatio = nominalTotal > 0 ? Math.round((stableUsd / nominalTotal) * 10000) / 100 : null

  // Runway calculation from 30-day trailing burn rate
  const burn30 = params.burnRate30dUsd ?? null
  const dailyBurn = burn30 !== null && burn30 > 0 ? Math.round((burn30 / 30) * 100) / 100 : null
  const runwayDays = dailyBurn !== null && dailyBurn > 0 ? Math.round((stableUsd / dailyBurn) * 10) / 10 : null

  const recommendations: string[] = []
  if (stableRatio !== null && stableRatio < policy.targetStablePct) {
    recommendations.push(
      `Treasury runway alert: only ${stableRatio.toFixed(1)}% in USD stablecoins ($${Math.round(stableUsd).toLocaleString()}). Propose Squads v4 rebalance into >=${policy.targetStablePct}% USDC.`,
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
    recommendations.push(`Stablecoin runway is ${runwayDays} days at current $${dailyBurn}/day 30d burn rate (policy floor: ${policy.minRunwayDays}d).`)
    memoFlags.push(`RUNWAY<${policy.minRunwayDays}D`)
  }

  let overallVerdict: TreasuryAuditReport['overallVerdict'] = 'HEALTHY'
  if ((stableRatio !== null && stableRatio < Math.min(15, policy.targetStablePct / 2)) || (maxShare > 75 && enriched[0] && !enriched[0].isStablecoin)) {
    overallVerdict = squads.isSquadsMultisig ? 'REBALANCE_REQUIRED' : 'CRITICAL'
  } else if ((stableRatio !== null && stableRatio < policy.targetStablePct) || riskyPositions.length > 0 || haircutBps > policy.maxSwapHaircutBps) {
    overallVerdict = 'CONCENTRATED'
  }

  // Rebalance action plan targeting policy.targetStablePct USDC reserve + liquidity-bounded TWAP tranche sizing!
  const targetStablePct = policy.targetStablePct
  const usdcDeficitUsd =
    stableRatio !== null && stableRatio < targetStablePct
      ? Math.max(0, Math.round((nominalTotal * (targetStablePct / 100) - stableUsd) * 100) / 100)
      : 0
  const topVolatile = enriched.find((h) => !h.isStablecoin && (h.nominalValueUsd ?? 0) > 0) || null
  const recommendedTrimUsd = topVolatile
    ? Math.round(
        Math.min(
          usdcDeficitUsd || Math.round((topVolatile.nominalValueUsd ?? 0) * 0.25),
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

  const required = usdcDeficitUsd > 0 || overallVerdict === 'CRITICAL' || overallVerdict === 'REBALANCE_REQUIRED'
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

  if (recommendations.length === 0) {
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
  const xferSrc = 'pro-api.coingecko.com/api/v3/onchain/networks/solana/wallets/transfers'

  return {
    wallet: squads.vaultPda,
    squads,
    mode: params.mode,
    overallVerdict,
    totalUsd: grounded(nominalTotal, primarySrc, now),
    realizableExitNavUsd: grounded(realizableTotal, 'api.jup.ag/swap/v2/order+coingecko', now),
    liquidityHaircutBps: grounded(haircutBps, 'api.jup.ag/swap/v2/order+coingecko', now),
    stablecoinRatioPct: grounded(stableRatio, primarySrc, now),
    topHoldingConcentrationPct: grounded(nominalTotal > 0 ? maxShare : null, primarySrc, now),
    holdingsCount: enriched.length,
    realizedPnlUsd: grounded(params.realizedPnlUsd, 'pro-api.coingecko.com/api/v3/onchain/wallets/pnl', now),
    unrealizedPnlUsd: grounded(params.unrealizedPnlUsd, 'pro-api.coingecko.com/api/v3/onchain/wallets/pnl', now),
    burnRate30dUsd: grounded(burn30, xferSrc, now),
    dailyBurnUsd: grounded(dailyBurn, xferSrc, now),
    runwayDays: grounded(runwayDays, xferSrc, now),
    splTransfers30d: params.splTransfers30d || {
      windowDays: 30,
      inCount: 0,
      outCount: 0,
      uniqueTxCount: 0,
      nativeSolSignaturesSampled: 0,
      note: 'SPL token transfers via CoinGecko Dec 1 /transfers (paired 30d window); native SOL tx activity sampled via Solana RPC.',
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
    mintAuthority: grounded(rpcAuth.ok ? rpcAuth.mintAuthority : null, 'solana-rpc:getAccountInfo', now),
    freezeAuthority: grounded(rpcAuth.ok ? rpcAuth.freezeAuthority : null, 'solana-rpc:getAccountInfo', now),
    permanentDelegate: grounded(rpcAuth.ok ? rpcAuth.permanentDelegate : null, 'solana-rpc:token2022', now),
    transferFeeBps: grounded(rpcAuth.ok ? rpcAuth.transferFeeBps : null, 'solana-rpc:token2022', now),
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

export async function auditSolanaTreasury(params: {
  wallet: string
  proKey?: string
  rpcUrl?: string
  jupiterApiKey?: string
  policy?: Partial<TreasuryPolicyGuardrails>
}): Promise<TreasuryAuditReport> {
  const key = (params.proKey || '').trim()
  const rpcUrl = params.rpcUrl || 'https://solana-rpc.publicnode.com'

  // Step 1: Detect Squads v4 Multisig PDA -> derive Vault 0 PDA automatically!
  const squads = await resolveSquadsMultisigOrVault({ address: params.wallet, vaultIndex: 0, rpcUrl })
  const targetVault = squads.vaultPda

  // Paired 30-day integer UNIX timestamps for CoinGecko Dec 1 /transfers (avoids timezone ambiguity; <=30 days)
  const toUnix = Math.floor(Date.now() / 1000)
  const fromUnix = toUnix - 29 * 86_400

  const [balRes, pnlRes, xferRes, sigsRes] = await Promise.all([
    cgGet(key, `/onchain/wallets/${targetVault}/balances?networks=solana&per_page=100`),
    cgGet(key, `/onchain/wallets/${targetVault}/pnl?networks=solana`),
    cgGet(
      key,
      `/onchain/networks/solana/wallets/${targetVault}/transfers?from=${fromUnix}&to=${toUnix}&per_page=100`,
    ),
    fetchJson(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getSignaturesForAddress',
        params: [targetVault, { limit: 20 }],
      }),
    }),
  ])

  const endpointsUsed: string[] = []
  if (squads.isSquadsMultisig) endpointsUsed.push('solana-rpc:squads-v4-multisig-pda')

  let rawHoldings: Array<{
    mint: string
    symbol: string
    balance: number
    balanceRaw: string | null
    decimals: number | null
    priceUsd: number | null
    valueUsd: number | null
    reserveUsd: number | null
  }> = []

  if (balRes.data) {
    endpointsUsed.push(balRes.source)
    const balAttr = balRes.data?.data?.attributes || balRes.data?.attributes || {}
    const rows: any[] =
      balAttr.balances ||
      balRes.data?.data?.balances ||
      balRes.data?.balances ||
      (Array.isArray(balRes.data?.data) ? balRes.data.data : [])
    rawHoldings = rows.map((r: any) => {
      const a = r?.attributes || r || {}
      const decimals = asNum(a.decimals)
      const parsedBal = asNum(a.balance ?? a.amount)
      const rawStr =
        typeof a.balance_raw === 'string' && /^\d+$/.test(a.balance_raw.trim())
          ? a.balance_raw.trim()
          : typeof a.balance_raw === 'number' && Number.isSafeInteger(a.balance_raw)
            ? String(a.balance_raw)
            : null
      const rawBalNum = asNum(a.balance_raw)
      const rawMint = String(a.token_address || a.contract_address || a.mint_address || a.address || '')
      const isNativeSol = a.token_type === 'native' || rawMint === '11111111111111111111111111111111' || rawMint === ''
      return {
        mint: isNativeSol ? WSOL_MINT : rawMint,
        symbol: String(a.symbol || a.token_symbol || (isNativeSol ? 'SOL' : 'SPL')).toUpperCase(),
        balance:
          parsedBal !== null ? parsedBal : rawBalNum !== null && decimals && decimals > 0 ? rawBalNum / 10 ** decimals : 0,
        balanceRaw: rawStr,
        decimals,
        priceUsd: asNum(a.price_usd),
        valueUsd: asNum(a.value_usd ?? a.usd_value),
        reserveUsd: asNum(a.total_reserve_in_usd ?? a.reserve_in_usd),
      }
    })
  } else {
    try {
      const conn = new Connection(rpcUrl, 'confirmed')
      const lamports = await conn.getBalance(new PublicKey(targetVault))
      const solBal = lamports / 1e9
      const gtSol = await fetchJson(
        `https://api.geckoterminal.com/api/v2/networks/solana/tokens/${WSOL_MINT}`,
      )
      const solPrice = asNum(gtSol?.data?.attributes?.price_usd)
      endpointsUsed.push('solana-rpc:getBalance', 'api.geckoterminal.com/api/v2/networks/solana/tokens/So111...1112')
      rawHoldings = [
        {
          mint: WSOL_MINT,
          symbol: 'SOL',
          balance: Math.round(solBal * 10000) / 10000,
          balanceRaw: String(lamports),
          decimals: 9,
          priceUsd: solPrice,
          valueUsd: solPrice !== null ? Math.round(solBal * solPrice * 100) / 100 : null,
          reserveUsd: 500_000_000,
        },
      ]
    } catch {
      // zero fabrication
    }
  }

  // Price map for valuing 30-day SPL transfers
  const priceByMint = new Map<string, number>()
  for (const sm of STABLECOIN_MINTS) priceByMint.set(sm, 1.0)
  for (const h of rawHoldings) {
    if (h.mint && h.priceUsd && h.priceUsd > 0) priceByMint.set(h.mint, h.priceUsd)
  }

  // Step 2: Inspect top 5 non-stablecoin positions on Solana RPC (Token-2022 xStocks/freeze/delegate) + Jupiter Swap V2 exit haircut
  const sortedForEnrichment = [...rawHoldings].sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0))
  const topVolatileMints = sortedForEnrichment
    .filter((h) => !STABLECOIN_MINTS.has(h.mint) && (h.valueUsd ?? 0) >= 10)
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

  // Step 3: 30-Day SPL Transfer Burn Rate & Runway (deduplicated on tx_hash + fallback pricing for fully depleted tokens!)
  const xferRows: any[] = Array.isArray(xferRes.data?.data) ? xferRes.data.data : []
  let inCount = 0
  let outCount = 0
  let burn30dUsd = 0
  const seenOutTx = new Set<string>()
  const uniqueTxs = new Set<string>()
  if (xferRes.data) endpointsUsed.push(xferRes.source)

  // Batch-price any outgoing transfer mints no longer present in current holdings (e.g., fully spent SPL reserves)
  const missingOutMints = new Set<string>()
  for (const row of xferRows) {
    const a = row?.attributes || {}
    if (String(a.direction || '').toLowerCase() === 'out') {
      const m = String(a.token_address || '')
      if (m && isSolanaPubkey(m) && !priceByMint.has(m)) {
        missingOutMints.add(m)
      }
    }
  }
  if (missingOutMints.size > 0) {
    const csv = Array.from(missingOutMints).slice(0, 20).join(',')
    const pxRes = await cgGet(
      key,
      `/simple/token_price/solana?contract_addresses=${encodeURIComponent(csv)}&vs_currencies=usd`,
      `https://api.coingecko.com/api/v3/simple/token_price/solana?contract_addresses=${encodeURIComponent(csv)}&vs_currencies=usd`,
    )
    if (pxRes.data && typeof pxRes.data === 'object') {
      endpointsUsed.push(pxRes.source)
      for (const [addr, obj] of Object.entries(pxRes.data as Record<string, any>)) {
        const usd = asNum(obj?.usd)
        if (usd !== null && usd > 0) priceByMint.set(addr, usd)
      }
    }
  }

  for (const row of xferRows) {
    const a = row?.attributes || {}
    const txHash = String(a.tx_hash || row?.id || '')
    if (txHash) uniqueTxs.add(txHash)
    const dir = String(a.direction || '').toLowerCase()
    if (dir === 'in') {
      inCount++
    } else if (dir === 'out') {
      outCount++
      const mint = String(a.token_address || '')
      const dedupeKey = `${txHash}:${mint}`
      if (seenOutTx.has(dedupeKey)) continue
      seenOutTx.add(dedupeKey)
      const dec = asNum(a.decimals) ?? 6
      const amt = asNum(a.amount) ?? (asNum(a.amount_raw) !== null ? Number(a.amount_raw) / 10 ** dec : 0)
      const px = priceByMint.get(mint) ?? 0
      if (amt > 0 && px > 0) {
        burn30dUsd += amt * px
      }
    }
  }
  const nativeSigsCount = Array.isArray(sigsRes?.result) ? sigsRes.result.length : 0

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
    burnRate30dUsd: xferRes.data ? Math.round(burn30dUsd * 100) / 100 : null,
    splTransfers30d: {
      windowDays: 30,
      inCount,
      outCount,
      uniqueTxCount: uniqueTxs.size,
      nativeSolSignaturesSampled: nativeSigsCount,
      note: 'CoinGecko Dec 1 /transfers covers SPL token outflows over 30d (deduped by tx_hash); native SOL tx signatures sampled separately via Solana RPC.',
    },
    mode: balRes.livePro ? 'analyst_live' : 'demo_fallback',
    endpointsUsed,
  })

  // Live Jupiter Swap V2 verification on Tranche 1 when liquidity-bounded tranche sizing triggers!
  const tp = report.rebalancePlan.tranchePlan
  if (
    report.rebalancePlan.required &&
    report.rebalancePlan.primaryTrimMint &&
    tp.tranche1RawUnits &&
    /^\d+$/.test(tp.tranche1RawUnits) &&
    tp.tranche1RawUnits !== '0'
  ) {
    const t1Quote = await quoteJupiterSwapV2ToUsdc({
      inputMint: report.rebalancePlan.primaryTrimMint,
      rawUnits: BigInt(tp.tranche1RawUnits),
      jupiterApiKey: params.jupiterApiKey,
    })
    if (t1Quote) {
      tp.tranche1OutUsdc = t1Quote.outUsdc
      tp.estimatedTranche1ImpactBps =
        t1Quote.priceImpactPct !== null
          ? Math.round(t1Quote.priceImpactPct * 100)
          : tp.tranche1Usd > 0
            ? Math.max(0, Math.round(((tp.tranche1Usd - t1Quote.outUsdc) / tp.tranche1Usd) * 10000))
            : null
    }
  }

  return report
}
