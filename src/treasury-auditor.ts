import { Connection, PublicKey } from '@solana/web3.js'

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
  verdict: 'PASS' | 'WARN' | 'FAIL'
  riskScore: number // 0 = safest, 100 = highest risk
  priceUsd: GroundedMetric<number>
  liquidityUsd: GroundedMetric<number>
  fdvUsd: GroundedMetric<number>
  volume24hUsd: GroundedMetric<number>
  top10HolderPct: GroundedMetric<number>
  gtScore: GroundedMetric<number>
  mintAuthority: GroundedMetric<string | null>
  freezeAuthority: GroundedMetric<string | null>
  exitDepth: ExitDepthScenario[]
  flags: string[]
  attribution: {
    text: string
    url: string
  }
  auditedAt: string
}

export interface TreasuryAuditReport {
  wallet: string
  mode: 'analyst_live' | 'demo_fallback'
  overallVerdict: 'HEALTHY' | 'CONCENTRATED' | 'CRITICAL'
  totalUsd: GroundedMetric<number>
  stablecoinRatioPct: GroundedMetric<number>
  topHoldingConcentrationPct: GroundedMetric<number>
  holdingsCount: number
  realizedPnlUsd: GroundedMetric<number>
  unrealizedPnlUsd: GroundedMetric<number>
  holdings: Array<{
    mint: string
    symbol: string
    balance: number
    valueUsd: number | null
    sharePct: number | null
    isStablecoin: boolean
  }>
  riskyPositions: string[]
  recommendations: string[]
  memoDigest: string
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

async function fetchJson(url: string, headers: Record<string, string> = {}): Promise<any | null> {
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'LedgerGuard-MCP/1.0', ...headers },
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
): Promise<{ data: any | null; source: string; livePro: boolean }> {
  if (proKey) {
    const data = await fetchJson(`https://pro-api.coingecko.com/api/v3${proPath}`, {
      'x-cg-pro-api-key': proKey,
    })
    if (data !== null) {
      return { data, source: `pro-api.coingecko.com/api/v3${proPath.split('?')[0]}`, livePro: true }
    }
  }
  if (fallbackUrl) {
    const data = await fetchJson(fallbackUrl)
    if (data !== null) {
      return { data, source: fallbackUrl.replace(/^https?:\/\//, '').split('?')[0], livePro: false }
    }
  }
  return { data: null, source: proPath.split('?')[0], livePro: false }
}

/**
 * Queries Solana RPC directly for ground-truth SPL & Token-2022 extensions:
 * Mint/Freeze authorities, permanentDelegate, and xStocks ScaledUiAmountConfig multiplier.
 */
export async function fetchSplAuthorities(
  mint: string,
  rpcUrl = 'https://api.mainnet-beta.solana.com',
): Promise<{
  mintAuthority: string | null
  freezeAuthority: string | null
  decimals: number | null
  permanentDelegate: string | null
  scaledUiAmountMultiplier: number | null
  ok: boolean
}> {
  try {
    const conn = new Connection(rpcUrl, 'confirmed')
    const parsed = await conn.getParsedAccountInfo(new PublicKey(mint))
    const info = (parsed.value?.data as { parsed?: { info?: Record<string, unknown> } })?.parsed?.info
    if (!info) {
      return {
        mintAuthority: null,
        freezeAuthority: null,
        decimals: null,
        permanentDelegate: null,
        scaledUiAmountMultiplier: null,
        ok: false,
      }
    }
    const exts = Array.isArray(info.extensions) ? (info.extensions as Array<{ extension?: string; state?: Record<string, unknown> }>) : []
    let permanentDelegate: string | null = null
    let scaledUiAmountMultiplier: number | null = null
    for (const ext of exts) {
      if (ext?.extension === 'permanentDelegate' && typeof ext.state?.delegate === 'string') {
        permanentDelegate = ext.state.delegate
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
      permanentDelegate,
      scaledUiAmountMultiplier,
      ok: true,
    }
  } catch {
    return {
      mintAuthority: null,
      freezeAuthority: null,
      decimals: null,
      permanentDelegate: null,
      scaledUiAmountMultiplier: null,
      ok: false,
    }
  }
}

/**
 * Deterministic multi-size exit depth simulation ($10K, $50K, $250K):
 * Queries Jupiter Quote API first; falls back cleanly to AMM reserve depth math grounded in CoinGecko reserve_in_usd.
 */
export async function simulateExitDepth(params: {
  mint: string
  priceUsd: number | null
  decimals: number | null
  liquidityUsd: number | null
  sizesUsd?: number[]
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

    // Try live Jupiter lite quote endpoint when price + decimals known
    if (params.priceUsd && params.priceUsd > 0 && params.decimals !== null) {
      const tokenUnits = Math.max(1, Math.round((orderUsd / params.priceUsd) * 10 ** params.decimals))
      const jup = await fetchJson(
        `https://lite-api.jup.ag/swap/v1/quote?inputMint=${params.mint}&outputMint=${USDC_MINT}&amount=${tokenUnits}&slippageBps=100`,
      )
      if (jup && jup.outAmount) {
        outUsdc = Math.round((Number(jup.outAmount) / 1e6) * 100) / 100
        const pi = asNum(jup.priceImpactPct)
        impactPct = pi !== null ? Math.round(Math.abs(pi) * 10000) / 100 : null
        source = 'lite-api.jup.ag/swap/v1/quote'
      }
    }

    // Fallback to conservative constant-product reserve bound from CoinGecko pool reserve_in_usd
    if (impactPct === null && params.liquidityUsd && params.liquidityUsd > 0) {
      impactPct = Math.round(Math.min(99.9, (orderUsd / (2 * params.liquidityUsd)) * 100) * 100) / 100
      outUsdc = Math.round(orderUsd * (1 - impactPct / 100) * 100) / 100
      source = 'coingecko_pool_reserve_amm_bound'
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
  holdings: Array<{ mint: string; symbol: string; balance: number; valueUsd: number | null }>
  realizedPnlUsd: number | null
  unrealizedPnlUsd: number | null
  mode: 'analyst_live' | 'demo_fallback'
  endpointsUsed: string[]
  nowIso?: string
}): TreasuryAuditReport {
  const now = params.nowIso || new Date().toISOString()
  const totalUsd = Math.round(params.holdings.reduce((s, h) => s + (h.valueUsd ?? 0), 0) * 100) / 100

  let stableUsd = 0
  let maxShare = 0
  const riskyPositions: string[] = []
  const enriched = params.holdings
    .map((h) => {
      const isStablecoin = STABLECOIN_MINTS.has(h.mint) || ['USDC', 'USDT', 'PYUSD', 'USDS'].includes(h.symbol.toUpperCase())
      const sharePct = totalUsd > 0 && h.valueUsd !== null ? Math.round((h.valueUsd / totalUsd) * 10000) / 100 : null
      if (isStablecoin && h.valueUsd) stableUsd += h.valueUsd
      if (sharePct !== null && sharePct > maxShare) maxShare = sharePct
      if (!isStablecoin && sharePct !== null && sharePct > 45) {
        riskyPositions.push(`${h.symbol} accounts for ${sharePct.toFixed(1)}% of total treasury (volatile single-asset concentration)`)
      }
      return { ...h, sharePct, isStablecoin }
    })
    .sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0))

  const stableRatio = totalUsd > 0 ? Math.round((stableUsd / totalUsd) * 10000) / 100 : null
  const recommendations: string[] = []

  if (stableRatio !== null && stableRatio < 25) {
    recommendations.push(
      `Treasury runway alert: only ${stableRatio.toFixed(1)}% in USD stablecoins. Rebalance volatile SPL exposure to >=30% USDC for operating runway.`,
    )
  }
  if (maxShare > 65 && riskyPositions.length > 0) {
    recommendations.push('Cap single non-stablecoin asset below 40% via staged Jupiter/Squads TWAP swaps.')
  }
  if (recommendations.length === 0) {
    recommendations.push('Treasury reserve balance and diversification sit within conservative operating guardrails.')
  }

  let overallVerdict: TreasuryAuditReport['overallVerdict'] = 'HEALTHY'
  if ((stableRatio !== null && stableRatio < 15) || riskyPositions.some((r) => r.includes('concentration')) && maxShare > 75) {
    overallVerdict = 'CRITICAL'
  } else if ((stableRatio !== null && stableRatio < 30) || riskyPositions.length > 0) {
    overallVerdict = 'CONCENTRATED'
  }

  const walletShort = `${params.wallet.slice(0, 6)}..${params.wallet.slice(-4)}`
  const memoDigest = `LEDGERGUARD|TREASURY|${walletShort}|${overallVerdict}|USD:${Math.round(totalUsd)}|STABLE:${stableRatio ?? 'na'}%|CG`

  const primarySrc = params.endpointsUsed[0] || 'pro-api.coingecko.com/api/v3/onchain/wallets'

  return {
    wallet: params.wallet,
    mode: params.mode,
    overallVerdict,
    totalUsd: grounded(totalUsd, primarySrc, now),
    stablecoinRatioPct: grounded(stableRatio, primarySrc, now),
    topHoldingConcentrationPct: grounded(totalUsd > 0 ? maxShare : null, primarySrc, now),
    holdingsCount: enriched.length,
    realizedPnlUsd: grounded(params.realizedPnlUsd, 'pro-api.coingecko.com/api/v3/onchain/wallets/pnl', now),
    unrealizedPnlUsd: grounded(params.unrealizedPnlUsd, 'pro-api.coingecko.com/api/v3/onchain/wallets/pnl', now),
    holdings: enriched.slice(0, 20),
    riskyPositions,
    recommendations,
    memoDigest,
    endpointsUsed: params.endpointsUsed,
    attribution: ATTRIBUTION,
    auditedAt: now,
  }
}

export async function auditSolanaToken(params: {
  mint: string
  proKey?: string
  rpcUrl?: string
}): Promise<TokenRiskReport> {
  const now = new Date().toISOString()
  const key = (params.proKey || '').trim()
  const gt = 'https://api.geckoterminal.com/api/v2'

  const [tokRes, infoRes, holdersRes, rpcAuth] = await Promise.all([
    cgGet(key, `/onchain/networks/solana/tokens/${params.mint}`, `${gt}/networks/solana/tokens/${params.mint}`),
    cgGet(key, `/onchain/networks/solana/tokens/${params.mint}/info`, `${gt}/networks/solana/tokens/${params.mint}/info`),
    cgGet(key, `/onchain/networks/solana/tokens/${params.mint}/top_holders`),
    fetchSplAuthorities(params.mint, params.rpcUrl),
  ])

  const tokAttr = tokRes.data?.data?.attributes || {}
  const infoAttr = infoRes.data?.data?.attributes || {}

  const priceUsd = asNum(tokAttr.price_usd)
  const liquidityUsd = asNum(tokAttr.total_reserve_in_usd)
  const fdvUsd = asNum(tokAttr.fdv_usd)
  const volume24hUsd = asNum(tokAttr?.volume_usd?.h24)
  const gtScore = asNum(infoAttr.gt_score)

  let top10: number | null = asNum(infoAttr?.holders?.distribution_percentage?.top_10)
  if (top10 === null && Array.isArray(holdersRes.data?.data?.attributes?.holders)) {
    const sum = holdersRes.data.data.attributes.holders
      .slice(0, 10)
      .reduce((acc: number, h: any) => acc + (asNum(h?.percentage) ?? 0), 0)
    if (sum > 0) top10 = Math.round(sum * 100) / 100
  }

  const exitDepth = await simulateExitDepth({
    mint: params.mint,
    priceUsd,
    decimals: rpcAuth.decimals ?? asNum(tokAttr.decimals),
    liquidityUsd,
  })

  const flags: string[] = []
  let riskScore = 10
  const isStable = STABLECOIN_MINTS.has(params.mint)

  if (!isStable && rpcAuth.ok && rpcAuth.mintAuthority) {
    flags.push(`Mint authority STILL ACTIVE: ${rpcAuth.mintAuthority}`)
    riskScore += 35
  }
  if (!isStable && rpcAuth.ok && rpcAuth.freezeAuthority) {
    flags.push(`Freeze authority STILL ACTIVE: ${rpcAuth.freezeAuthority}`)
    riskScore += 25
  }
  if (!isStable && liquidityUsd !== null && liquidityUsd < 50_000) {
    flags.push(`Thin DEX liquidity: $${Math.round(liquidityUsd).toLocaleString()}`)
    riskScore += 30
  }
  if (!isStable && top10 !== null && top10 > 50) {
    flags.push(`High whale concentration: top 10 hold ${top10.toFixed(1)}%`)
    riskScore += 25
  }
  const trap50k = exitDepth.find((d) => d.orderUsd === 50_000 && d.verdict === 'ILLIQUID_TRAP')
  if (trap50k) {
    flags.push(`$50K exit causes ${trap50k.priceImpactPct}% slippage — illiquid for treasury sizing`)
    riskScore += 20
  }

  riskScore = Math.min(100, riskScore)
  const verdict: TokenRiskReport['verdict'] = riskScore >= 60 ? 'FAIL' : riskScore >= 30 ? 'WARN' : 'PASS'

  return {
    mint: params.mint,
    symbol: String(tokAttr.symbol || infoAttr.symbol || 'UNKNOWN').toUpperCase(),
    name: String(tokAttr.name || infoAttr.name || 'Unknown Solana Token'),
    verdict,
    riskScore,
    priceUsd: grounded(priceUsd, tokRes.source, now),
    liquidityUsd: grounded(liquidityUsd, tokRes.source, now),
    fdvUsd: grounded(fdvUsd, tokRes.source, now),
    volume24hUsd: grounded(volume24hUsd, tokRes.source, now),
    top10HolderPct: grounded(top10, holdersRes.data ? holdersRes.source : infoRes.source, now),
    gtScore: grounded(gtScore, infoRes.source, now),
    mintAuthority: grounded(rpcAuth.ok ? rpcAuth.mintAuthority : null, 'solana-rpc:getParsedAccountInfo', now),
    freezeAuthority: grounded(rpcAuth.ok ? rpcAuth.freezeAuthority : null, 'solana-rpc:getParsedAccountInfo', now),
    exitDepth,
    flags,
    attribution: ATTRIBUTION,
    auditedAt: now,
  }
}

export async function auditSolanaTreasury(params: {
  wallet: string
  proKey?: string
  rpcUrl?: string
}): Promise<TreasuryAuditReport> {
  const key = (params.proKey || '').trim()
  const [balRes, pnlRes] = await Promise.all([
    cgGet(key, `/onchain/wallets/${params.wallet}/balances?networks=solana`),
    cgGet(key, `/onchain/wallets/${params.wallet}/pnl?networks=solana`),
  ])

  const endpointsUsed: string[] = []
  let holdings: Array<{ mint: string; symbol: string; balance: number; valueUsd: number | null }> = []

  if (balRes.data) {
    endpointsUsed.push(balRes.source)
    const balAttr = balRes.data?.data?.attributes || balRes.data?.attributes || {}
    const rows: any[] =
      balAttr.balances ||
      balRes.data?.data?.balances ||
      balRes.data?.balances ||
      (Array.isArray(balRes.data?.data) ? balRes.data.data : [])
    holdings = rows.map((r: any) => {
      const a = r?.attributes || r || {}
      const decimals = asNum(a.decimals) ?? 0
      const parsedBal = asNum(a.balance ?? a.amount)
      const rawBal = asNum(a.balance_raw)
      return {
        mint: String(a.token_address || a.contract_address || a.mint_address || a.address || ''),
        symbol: String(a.symbol || a.token_symbol || (a.token_type === 'native' ? 'SOL' : 'SPL')).toUpperCase(),
        balance: parsedBal !== null ? parsedBal : rawBal !== null && decimals > 0 ? rawBal / 10 ** decimals : 0,
        valueUsd: asNum(a.value_usd ?? a.usd_value),
      }
    })
  } else {
    // Public fallback via Solana RPC SOL balance + GeckoTerminal SOL price so judges without Pro key still get live data
    try {
      const conn = new Connection(params.rpcUrl || 'https://api.mainnet-beta.solana.com', 'confirmed')
      const lamports = await conn.getBalance(new PublicKey(params.wallet))
      const solBal = lamports / 1e9
      const gtSol = await fetchJson(
        'https://api.geckoterminal.com/api/v2/networks/solana/tokens/So11111111111111111111111111111111111111112',
      )
      const solPrice = asNum(gtSol?.data?.attributes?.price_usd)
      endpointsUsed.push('solana-rpc:getBalance', 'api.geckoterminal.com/api/v2/networks/solana/tokens/So111...1112')
      holdings = [
        {
          mint: 'So11111111111111111111111111111111111111112',
          symbol: 'SOL',
          balance: Math.round(solBal * 10000) / 10000,
          valueUsd: solPrice !== null ? Math.round(solBal * solPrice * 100) / 100 : null,
        },
      ]
    } catch {
      // zero fabrication
    }
  }

  let realizedPnlUsd: number | null = null
  let unrealizedPnlUsd: number | null = null
  if (pnlRes.data) {
    endpointsUsed.push(pnlRes.source)
    const p = pnlRes.data?.data?.attributes || pnlRes.data?.data || pnlRes.data || {}
    realizedPnlUsd = asNum(p.realized_pnl_usd ?? p.total_realized_pnl_usd)
    unrealizedPnlUsd = asNum(p.unrealized_pnl_usd ?? p.total_unrealized_pnl_usd)
  }

  return scoreTreasuryDeterministically({
    wallet: params.wallet,
    holdings,
    realizedPnlUsd,
    unrealizedPnlUsd,
    mode: balRes.livePro ? 'analyst_live' : 'demo_fallback',
    endpointsUsed,
  })
}
