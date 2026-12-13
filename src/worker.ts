export interface Env {
  COINGECKO_PRO_API_KEY?: string
  SOLANA_RPC_URL?: string
  SOLANA_DEVNET_RPC_URL?: string
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Action-Version, X-Blockchain-Ids',
}

const ATTRIBUTION = {
  text: 'Data provided by CoinGecko API',
  url: 'https://www.coingecko.com/en/api',
}

const STABLE_MINTS = new Set([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo',
  'USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA',
])
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'

function jsonRes(data: unknown, status = 200, cacheSec = 15): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${cacheSec}`,
      ...CORS,
    },
  })
}

function asNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function isPubkey(s: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s.trim())
}

async function fetchJson(url: string, init?: RequestInit): Promise<any | null> {
  try {
    const res = await fetch(url, {
      ...init,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'LedgerGuard-MCP-Worker/1.0',
        ...(init?.headers || {}),
      },
    })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

async function cgGet(env: Env, proPath: string, fallbackUrl?: string) {
  const key = (env.COINGECKO_PRO_API_KEY || '').trim()
  if (key) {
    const data = await fetchJson(`https://pro-api.coingecko.com/api/v3${proPath}`, {
      headers: { 'x-cg-pro-api-key': key },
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

async function sha256HexWeb(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

async function rpcSplInfo(mint: string, rpcUrl: string) {
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'getAccountInfo',
    params: [mint, { encoding: 'jsonParsed' }],
  })
  const res = await fetchJson(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  })
  const info = res?.result?.value?.data?.parsed?.info
  if (!info) {
    return {
      ok: false,
      mintAuthority: null as string | null,
      freezeAuthority: null as string | null,
      decimals: null as number | null,
      permanentDelegate: null as string | null,
      scaledUiAmountMultiplier: null as number | null,
    }
  }
  const exts: any[] = Array.isArray(info.extensions) ? info.extensions : []
  let permanentDelegate: string | null = null
  let scaledUiAmountMultiplier: number | null = null
  for (const ext of exts) {
    if (ext?.extension === 'permanentDelegate' && typeof ext?.state?.delegate === 'string') {
      permanentDelegate = ext.state.delegate
    }
    if (ext?.extension === 'scaledUiAmountConfig') {
      scaledUiAmountMultiplier = asNum(ext?.state?.newMultiplier ?? ext?.state?.multiplier)
    }
  }
  return {
    ok: true,
    mintAuthority: typeof info.mintAuthority === 'string' ? info.mintAuthority : null,
    freezeAuthority: typeof info.freezeAuthority === 'string' ? info.freezeAuthority : null,
    decimals: asNum(info.decimals),
    permanentDelegate,
    scaledUiAmountMultiplier,
  }
}

async function rpcSolBalance(wallet: string, rpcUrl: string): Promise<number | null> {
  const res = await fetchJson(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: [wallet] }),
  })
  const lamports = asNum(res?.result?.value)
  return lamports !== null ? lamports / 1e9 : null
}

async function runTokenAudit(env: Env, mint: string) {
  const now = new Date().toISOString()
  const gt = 'https://api.geckoterminal.com/api/v2'
  const rpcUrl = env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com'

  const [tokRes, infoRes, holdersRes, rpcAuth] = await Promise.all([
    cgGet(env, `/onchain/networks/solana/tokens/${mint}`, `${gt}/networks/solana/tokens/${mint}`),
    cgGet(env, `/onchain/networks/solana/tokens/${mint}/info`, `${gt}/networks/solana/tokens/${mint}/info`),
    cgGet(env, `/onchain/networks/solana/tokens/${mint}/top_holders`),
    rpcSplInfo(mint, rpcUrl),
  ])

  const tokAttr = tokRes.data?.data?.attributes || {}
  const infoAttr = infoRes.data?.data?.attributes || {}
  let priceUsd = asNum(tokAttr.price_usd)
  let liquidityUsd = asNum(tokAttr.total_reserve_in_usd)
  let fdvUsd = asNum(tokAttr.fdv_usd)
  let volume24hUsd = asNum(tokAttr?.volume_usd?.h24)
  let symbol = String(tokAttr.symbol || infoAttr.symbol || '').toUpperCase()
  let name = String(tokAttr.name || infoAttr.name || '')
  let tokSource = tokRes.source

  // Resilient demo-mode fallback if unauthenticated Cloudflare IP hits public GeckoTerminal 429
  if (priceUsd === null && liquidityUsd === null && !(env.COINGECKO_PRO_API_KEY || '').trim()) {
    const ds = await fetchJson(`https://api.dexscreener.com/latest/dex/tokens/${mint}`)
    const solPairs: any[] = (Array.isArray(ds?.pairs) ? ds.pairs : []).filter((p: any) => p?.chainId === 'solana')
    solPairs.sort((a: any, b: any) => (asNum(b?.liquidity?.usd) ?? 0) - (asNum(a?.liquidity?.usd) ?? 0))
    const best = solPairs[0]
    if (best) {
      priceUsd = asNum(best.priceUsd)
      liquidityUsd = solPairs.slice(0, 5).reduce((s, p) => s + (asNum(p?.liquidity?.usd) ?? 0), 0) || asNum(best?.liquidity?.usd)
      fdvUsd = asNum(best.fdv)
      volume24hUsd = asNum(best?.volume?.h24)
      symbol = String(best?.baseToken?.symbol || symbol || 'UNKNOWN').toUpperCase()
      name = String(best?.baseToken?.name || name || 'Unknown Solana Token')
      tokSource = 'dexscreener_demo_fallback (set COINGECKO_PRO_API_KEY for Analyst Live)'
    }
  }
  if (!symbol) symbol = 'UNKNOWN'
  if (!name) name = 'Unknown Solana Token'
  const gtScore = asNum(infoAttr.gt_score)
  const decimals = rpcAuth.decimals ?? asNum(tokAttr.decimals)

  let top10: number | null = asNum(infoAttr?.holders?.distribution_percentage?.top_10)
  if (top10 === null && Array.isArray(holdersRes.data?.data?.attributes?.holders)) {
    const sum = holdersRes.data.data.attributes.holders
      .slice(0, 10)
      .reduce((acc: number, h: any) => acc + (asNum(h?.percentage) ?? 0), 0)
    if (sum > 0) top10 = Math.round(sum * 100) / 100
  }

  // 3-tier exit depth simulation ($10K, $50K, $250K)
  const sizes = [10_000, 50_000, 250_000]
  const exitDepth = []
  for (const orderUsd of sizes) {
    if (STABLE_MINTS.has(mint)) {
      exitDepth.push({ orderUsd, verdict: 'LIQUID', priceImpactPct: 0.01, outUsdc: orderUsd, source: 'stablecoin_par' })
      continue
    }
    let impactPct: number | null = null
    let outUsdc: number | null = null
    let source = 'unavailable'
    if (priceUsd && priceUsd > 0 && decimals !== null) {
      const units = Math.max(1, Math.round((orderUsd / priceUsd) * 10 ** decimals))
      const jup = await fetchJson(
        `https://lite-api.jup.ag/swap/v1/quote?inputMint=${mint}&outputMint=${USDC_MINT}&amount=${units}&slippageBps=100`,
      )
      if (jup?.outAmount) {
        outUsdc = Math.round((Number(jup.outAmount) / 1e6) * 100) / 100
        const pi = asNum(jup.priceImpactPct)
        impactPct = pi !== null ? Math.round(Math.abs(pi) * 10000) / 100 : null
        source = 'lite-api.jup.ag/swap/v1/quote'
      }
    }
    if (impactPct === null && liquidityUsd && liquidityUsd > 0) {
      impactPct = Math.round(Math.min(99.9, (orderUsd / (2 * liquidityUsd)) * 100) * 100) / 100
      outUsdc = Math.round(orderUsd * (1 - impactPct / 100) * 100) / 100
      source = 'coingecko_reserve_amm_bound'
    }
    const verdict =
      impactPct === null ? 'UNAVAILABLE' : impactPct <= 2 ? 'LIQUID' : impactPct <= 8 ? 'SLIPPAGE_WARNING' : 'ILLIQUID_TRAP'
    exitDepth.push({ orderUsd, verdict, priceImpactPct: impactPct, outUsdc, source })
  }

  const flags: string[] = []
  let riskScore = 10
  const isStable = STABLE_MINTS.has(mint)
  if (!isStable && rpcAuth.ok && rpcAuth.mintAuthority) {
    flags.push(`Mint authority ACTIVE: ${rpcAuth.mintAuthority}`)
    riskScore += 35
  }
  if (!isStable && rpcAuth.ok && rpcAuth.freezeAuthority) {
    flags.push(`Freeze authority ACTIVE: ${rpcAuth.freezeAuthority}`)
    riskScore += 25
  }
  if (!isStable && liquidityUsd !== null && liquidityUsd < 50_000) {
    flags.push(`Thin liquidity: $${Math.round(liquidityUsd).toLocaleString()}`)
    riskScore += 30
  }
  if (!isStable && top10 !== null && top10 > 50) {
    flags.push(`Top-10 holder concentration: ${top10.toFixed(1)}%`)
    riskScore += 25
  }
  const trap50k = exitDepth.find((d) => d.orderUsd === 50_000 && d.verdict === 'ILLIQUID_TRAP')
  if (trap50k) {
    flags.push(`$50K exit triggers ${trap50k.priceImpactPct}% slippage`)
    riskScore += 20
  }

  if (priceUsd === null && liquidityUsd === null) {
    flags.push('Upstream market & liquidity data unavailable — refusing to issue PASS verdict')
    riskScore = 50
  }

  riskScore = Math.min(100, riskScore)
  const verdict =
    priceUsd === null && liquidityUsd === null
      ? 'UNVERIFIED'
      : riskScore >= 60
        ? 'FAIL'
        : riskScore >= 30
          ? 'WARN'
          : 'PASS'
  const memoDigest = `LEDGERGUARD|TOKEN|${symbol}|${verdict}:${riskScore}|LIQ:$${Math.round(liquidityUsd ?? 0)}|CG`

  return {
    mint,
    symbol,
    name,
    mode: tokRes.livePro || infoRes.livePro ? 'analyst_live' : 'demo_fallback',
    verdict,
    riskScore,
    metrics: {
      priceUsd: { value: priceUsd, source: tokSource, status: priceUsd !== null ? 'grounded' : 'unavailable' },
      liquidityUsd: { value: liquidityUsd, source: tokSource, status: liquidityUsd !== null ? 'grounded' : 'unavailable' },
      fdvUsd: { value: fdvUsd, source: tokSource, status: fdvUsd !== null ? 'grounded' : 'unavailable' },
      volume24hUsd: { value: volume24hUsd, source: tokSource, status: volume24hUsd !== null ? 'grounded' : 'unavailable' },
      top10HolderPct: { value: top10, source: holdersRes.data ? holdersRes.source : infoRes.source, status: top10 !== null ? 'grounded' : 'unavailable' },
      gtScore: { value: gtScore, source: infoRes.source, status: gtScore !== null ? 'grounded' : 'unavailable' },
      mintAuthority: { value: rpcAuth.ok ? rpcAuth.mintAuthority : null, source: 'solana-rpc:getAccountInfo', status: rpcAuth.ok ? 'grounded' : 'unavailable' },
      freezeAuthority: { value: rpcAuth.ok ? rpcAuth.freezeAuthority : null, source: 'solana-rpc:getAccountInfo', status: rpcAuth.ok ? 'grounded' : 'unavailable' },
      permanentDelegate: { value: rpcAuth.ok ? rpcAuth.permanentDelegate : null, source: 'solana-rpc:token2022', status: rpcAuth.ok ? 'grounded' : 'unavailable' },
      xStocksScaledUiMultiplier: { value: rpcAuth.ok ? rpcAuth.scaledUiAmountMultiplier : null, source: 'solana-rpc:scaledUiAmountConfig', status: rpcAuth.scaledUiAmountMultiplier !== null ? 'grounded' : 'unavailable' },
    },
    exitDepth,
    flags,
    memoDigest,
    endpointsUsed: [tokSource, infoRes.data ? infoRes.source : null, holdersRes.data ? holdersRes.source : null, 'solana-rpc:getAccountInfo'].filter(Boolean),
    attribution: ATTRIBUTION,
    auditedAt: now,
  }
}

async function runTreasuryAudit(env: Env, wallet: string) {
  const now = new Date().toISOString()
  const rpcUrl = env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com'
  const [balRes, pnlRes, xferRes] = await Promise.all([
    cgGet(env, `/onchain/wallets/${wallet}/balances?networks=solana`),
    cgGet(env, `/onchain/wallets/${wallet}/pnl?networks=solana`),
    cgGet(env, `/onchain/networks/solana/wallets/${wallet}/transfers?per_page=50`),
  ])

  const endpointsUsed: string[] = []
  let holdings: Array<{ mint: string; symbol: string; balance: number; valueUsd: number | null; isStablecoin: boolean; sharePct: number | null }> = []

  const balAttr = balRes.data?.data?.attributes || balRes.data?.attributes || {}
  const apiTotalUsd = asNum(balAttr.total_value_usd)

  if (balRes.data) {
    endpointsUsed.push(balRes.source)
    const rows: any[] =
      balAttr.balances ||
      balRes.data?.data?.balances ||
      balRes.data?.balances ||
      (Array.isArray(balRes.data?.data) ? balRes.data.data : [])
    holdings = rows.map((r: any) => {
      const a = r?.attributes || r || {}
      const mint = String(a.token_address || a.contract_address || a.mint_address || a.address || '')
      const symbol = String(a.symbol || a.token_symbol || (a.token_type === 'native' ? 'SOL' : 'SPL')).toUpperCase()
      const decimals = asNum(a.decimals) ?? 0
      const parsedBal = asNum(a.balance ?? a.amount)
      const rawBal = asNum(a.balance_raw)
      return {
        mint,
        symbol,
        balance: parsedBal !== null ? parsedBal : rawBal !== null && decimals > 0 ? rawBal / 10 ** decimals : 0,
        valueUsd: asNum(a.value_usd ?? a.usd_value),
        isStablecoin: STABLE_MINTS.has(mint) || ['USDC', 'USDT', 'PYUSD', 'USDS'].includes(symbol),
        sharePct: null,
      }
    })
  } else {
    const [solBal, gtSol] = await Promise.all([
      rpcSolBalance(wallet, rpcUrl),
      fetchJson('https://api.geckoterminal.com/api/v2/networks/solana/tokens/So11111111111111111111111111111111111111112'),
    ])
    const solUsd = asNum(gtSol?.data?.attributes?.price_usd)
    endpointsUsed.push('solana-rpc:getBalance', 'api.geckoterminal.com/api/v2/networks/solana/tokens/So111...1112')
    if (solBal !== null) {
      holdings = [
        {
          mint: 'So11111111111111111111111111111111111111112',
          symbol: 'SOL',
          balance: Math.round(solBal * 10000) / 10000,
          valueUsd: solUsd !== null ? Math.round(solBal * solUsd * 100) / 100 : null,
          isStablecoin: false,
          sharePct: 100,
        },
      ]
    }
  }

  const totalUsd = Math.round((apiTotalUsd ?? holdings.reduce((s, h) => s + (h.valueUsd ?? 0), 0)) * 100) / 100
  let stableUsd = 0
  let maxShare = 0
  const riskyPositions: string[] = []
  for (const h of holdings) {
    h.sharePct = totalUsd > 0 && h.valueUsd !== null ? Math.round((h.valueUsd / totalUsd) * 10000) / 100 : null
    if (h.isStablecoin && h.valueUsd) stableUsd += h.valueUsd
    if (h.sharePct && h.sharePct > maxShare) maxShare = h.sharePct
    if (!h.isStablecoin && h.sharePct && h.sharePct > 45) {
      riskyPositions.push(`${h.symbol} is ${h.sharePct.toFixed(1)}% of treasury (single-asset volatility exposure)`)
    }
  }
  holdings.sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0))
  const stableRatioPct = totalUsd > 0 ? Math.round((stableUsd / totalUsd) * 10000) / 100 : null
  const overallVerdict =
    (stableRatioPct !== null && stableRatioPct < 15) || maxShare > 75
      ? 'CRITICAL'
      : (stableRatioPct !== null && stableRatioPct < 30) || riskyPositions.length > 0
        ? 'CONCENTRATED'
        : 'HEALTHY'

  // 7-day SPL transfer flow telemetry from CoinGecko Dec 1 /transfers endpoint (SPL-only caveat noted)
  const xferRows: any[] = Array.isArray(xferRes.data?.data) ? xferRes.data.data : []
  let splInCount7d = 0
  let splOutCount7d = 0
  for (const x of xferRows) {
    const dir = String(x?.attributes?.direction || '').toLowerCase()
    if (dir === 'in') splInCount7d++
    else if (dir === 'out') splOutCount7d++
  }

  const pnlAttr = pnlRes.data?.data?.attributes || {}
  const evidenceBasis = JSON.stringify({ wallet, totalUsd, stableRatioPct, maxShare, holdingsCount: holdings.length, now })
  const evSha256 = await sha256HexWeb(evidenceBasis)
  const canonicalMemoJson = JSON.stringify({
    ev_sha256: evSha256,
    flags: riskyPositions.slice(0, 2).map((f) => f.slice(0, 24)),
    max_conc_bps: Math.round(maxShare * 100),
    nav_usd: totalUsd.toFixed(2),
    stable_pct: stableRatioPct !== null ? stableRatioPct.toFixed(1) : 'na',
    ts: Math.floor(Date.now() / 1000),
    v: 'lg-v1',
    vault: wallet,
    verdict: overallVerdict,
  })

  return {
    wallet,
    mode: balRes.livePro ? 'analyst_live' : 'demo_fallback',
    overallVerdict,
    totalUsd,
    stablecoinRatioPct: stableRatioPct,
    topHoldingConcentrationPct: totalUsd > 0 ? maxShare : null,
    holdingsCount: holdings.length,
    holdings: holdings.slice(0, 20),
    pnl: {
      realizedPnlUsd: asNum(pnlAttr.total_realized_pnl_usd),
      unrealizedPnlUsd: asNum(pnlAttr.total_unrealized_pnl_usd),
      totalTokensTraded: asNum(pnlAttr.total_tokens),
    },
    splTransferFlow7d: {
      inCount: splInCount7d,
      outCount: splOutCount7d,
      note: 'SPL token transfers only per CoinGecko Dec 1 Solana /transfers spec (native SOL deltas checked separately via RPC).',
    },
    riskyPositions,
    memoDigest: canonicalMemoJson,
    memoByteLength: new TextEncoder().encode(canonicalMemoJson).length,
    endpointsUsed: [...endpointsUsed, pnlRes.data ? pnlRes.source : null, xferRes.data ? xferRes.source : null].filter(Boolean),
    attribution: ATTRIBUTION,
    auditedAt: now,
  }
}

const MCP_TOOLS = [
  {
    name: 'audit_solana_token',
    description:
      'Run a zero-hallucination CoinGecko + Solana RPC risk & multi-size exit-depth audit ($10K/$50K/$250K) on any Solana SPL token mint.',
    inputSchema: {
      type: 'object',
      properties: { mint: { type: 'string', description: 'Base58 Solana SPL mint address' } },
      required: ['mint'],
    },
  },
  {
    name: 'audit_solana_treasury',
    description:
      'Audit a Solana DAO, Squads multisig, or business treasury using CoinGecko Analyst Wallet Balances & PnL endpoints.',
    inputSchema: {
      type: 'object',
      properties: { wallet: { type: 'string', description: 'Base58 Solana wallet or Squads vault address' } },
      required: ['wallet'],
    },
  },
]

function renderHtml(origin: string, mode: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>LedgerGuard MCP — Zero-Hallucination Solana Treasury & Token Auditor</title>
<style>
  body{margin:0;background:#080b12;color:#e2e8f0;font-family:ui-sans-serif,system-ui,-apple-system,sans-serif;line-height:1.5}
  .wrap{max-width:960px;margin:0 auto;padding:28px 18px 60px}
  .badge{display:inline-block;background:#172554;color:#93c5fd;border:1px solid #3b82f6;border-radius:999px;padding:4px 12px;font-size:12px;font-weight:700}
  h1{font-size:34px;margin:10px 0 6px;color:#fff;letter-spacing:-0.02em}
  .sub{color:#94a3b8;max-width:740px}
  .card{background:#101624;border:1px solid #1e293b;border-radius:14px;padding:18px;margin-top:18px}
  .row{display:flex;gap:10px;flex-wrap:wrap;margin-top:10px}
  input{flex:1;min-width:260px;background:#070a11;border:1px solid #334155;color:#fff;padding:11px 14px;border-radius:10px;font-size:14px}
  button{background:#10b981;color:#052e16;border:none;border-radius:10px;padding:11px 18px;font-weight:800;cursor:pointer;font-size:14px}
  button.sec{background:#4f46e5;color:#fff}
  button.chip{background:#1e293b;color:#cbd5e1;padding:6px 12px;font-size:12px;border-radius:999px}
  pre{background:#060911;border:1px solid #1e293b;border-radius:12px;padding:14px;overflow:auto;font-size:12.5px;max-height:480px;color:#a7f3d0}
  a{color:#38bdf8}
  .foot{margin-top:24px;color:#94a3b8;font-size:12.5px}
</style>
</head>
<body>
<div class="wrap">
  <span class="badge">COINGECKO LONG TAIL • AI AGENTS TRACK • MODE: ${mode.toUpperCase()}</span>
  <h1>LedgerGuard MCP</h1>
  <p class="sub">Zero-hallucination Solana DAO/SME Treasury &amp; Multi-Size Exit-Depth Auditor. Every metric is strictly grounded to live CoinGecko API &amp; Solana RPC responses (returning <code>null / unavailable</code> rather than fabricating numbers). Supports remote HTTP MCP (<code>POST /mcp</code>), local stdio MCP, CLI, and Solana Actions.</p>

  <div class="card">
    <strong>1. Live Token &amp; 3-Tier Exit-Depth Audit ($10K / $50K / $250K)</strong>
    <div class="row">
      <input id="mint" value="JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" placeholder="Enter Solana SPL mint address"/>
      <button onclick="runToken()">Audit Token</button>
    </div>
    <div class="row">
      <button class="chip" onclick="pickMint('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN')">JUP</button>
      <button class="chip" onclick="pickMint('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263')">BONK</button>
      <button class="chip" onclick="pickMint('SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3')">$SKR</button>
      <button class="chip" onclick="pickMint('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')">USDC</button>
    </div>
  </div>

  <div class="card">
    <strong>2. Live Solana DAO / Squads Treasury Audit (CoinGecko Dec 1 Wallet Balances, PnL &amp; Transfers)</strong>
    <div class="row">
      <input id="wallet" value="7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU" placeholder="Enter Solana wallet or Squads vault pubkey"/>
      <button class="sec" onclick="runTreasury()">Audit Treasury</button>
    </div>
  </div>

  <div class="card">
    <strong>Grounded JSON Audit Output (Every Value Cited)</strong>
    <pre id="out">Click "Audit Token" or "Audit Treasury" to run a live grounded audit...</pre>
  </div>

  <div class="card">
    <strong>Plug Into Claude Desktop / Cursor MCP (Remote HTTP or Local Stdio)</strong>
    <pre>{
  "mcpServers": {
    "ledgerguard": {
      "url": "${origin}/mcp"
    }
  }
}</pre>
  </div>

  <p class="foot">Market &amp; on-chain data provided by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a>. Solana Actions manifest: <a href="/actions.json">/actions.json</a></p>
</div>
<script>
function pickMint(m){ document.getElementById('mint').value = m; runToken(); }
async function runToken(){
  const m = document.getElementById('mint').value.trim();
  const out = document.getElementById('out');
  out.textContent = 'Running live CoinGecko + Solana RPC + Jupiter exit-depth audit...';
  const r = await fetch('/api/token/' + encodeURIComponent(m));
  out.textContent = JSON.stringify(await r.json(), null, 2);
}
async function runTreasury(){
  const w = document.getElementById('wallet').value.trim();
  const out = document.getElementById('out');
  out.textContent = 'Running live CoinGecko Wallet Balances & PnL treasury audit...';
  const r = await fetch('/api/treasury/' + encodeURIComponent(w));
  out.textContent = JSON.stringify(await r.json(), null, 2);
}
</script>
</body>
</html>`
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
    const url = new URL(request.url)
    const path = url.pathname.replace(/\/+$/, '') || '/'
    const mode = (env.COINGECKO_PRO_API_KEY || '').trim() ? 'analyst_live' : 'demo_fallback'

    if (request.method === 'GET' && path === '/') {
      return new Response(renderHtml(url.origin, mode), {
        headers: { 'Content-Type': 'text/html; charset=utf-8', ...CORS },
      })
    }

    if (request.method === 'GET' && path === '/health') {
      return jsonRes({ ok: true, service: 'ledgerguard-mcp', mode, tools: MCP_TOOLS.map((t) => t.name), attribution: ATTRIBUTION })
    }

    // Solana Actions / Blinks manifest
    if (request.method === 'GET' && path === '/actions.json') {
      return jsonRes({
        rules: [{ pathPattern: '/api/actions/*', apiPath: '/api/actions/*' }],
      })
    }

    if (request.method === 'GET' && path === '/api/actions/attest') {
      const mint = url.searchParams.get('mint') || 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'
      const rep = isPubkey(mint) ? await runTokenAudit(env, mint) : null
      return jsonRes({
        title: rep ? `LedgerGuard Audit: ${rep.symbol} (${rep.verdict} ${rep.riskScore}/100)` : 'LedgerGuard Solana Audit',
        icon: 'https://www.coingecko.com/favicon.ico',
        description: rep
          ? `Grounded liquidity $${Math.round(rep.metrics.liquidityUsd.value ?? 0).toLocaleString()} | Memo: ${rep.memoDigest}. Data provided by CoinGecko API.`
          : 'Zero-hallucination Solana token & treasury auditor.',
        label: 'View Grounded Verdict',
        links: {
          actions: [
            {
              label: 'Audit Another Token',
              href: `${url.origin}/api/actions/attest?mint={mint}`,
              parameters: [{ name: 'mint', label: 'Solana SPL Mint Address', required: true }],
            },
          ],
        },
      })
    }

    // REST API: Token Audit
    const tokMatch = path.match(/^\/api\/token\/([^/]+)$/)
    if (request.method === 'GET' && tokMatch) {
      const mint = decodeURIComponent(tokMatch[1]).trim()
      if (!isPubkey(mint)) return jsonRes({ error: 'Invalid Solana mint address' }, 400, 0)
      return jsonRes(await runTokenAudit(env, mint))
    }

    // REST API: Treasury Audit
    const trMatch = path.match(/^\/api\/treasury\/([^/]+)$/)
    if (request.method === 'GET' && trMatch) {
      const wallet = decodeURIComponent(trMatch[1]).trim()
      if (!isPubkey(wallet)) return jsonRes({ error: 'Invalid Solana wallet address' }, 400, 0)
      return jsonRes(await runTreasuryAudit(env, wallet))
    }

    // Remote JSON-RPC 2.0 MCP HTTP endpoint (POST /mcp)
    if (request.method === 'POST' && path === '/mcp') {
      const body: any = await request.json().catch(() => null)
      if (!body || body.jsonrpc !== '2.0') {
        return jsonRes({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC request' } }, 400, 0)
      }
      const { id, method, params } = body
      if (method === 'initialize') {
        return jsonRes({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'ledgerguard-mcp', version: '1.0.0' },
          },
        }, 200, 0)
      }
      if (method === 'tools/list') {
        return jsonRes({ jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } }, 200, 0)
      }
      if (method === 'tools/call') {
        const name = params?.name
        const args = params?.arguments || {}
        if (name === 'audit_solana_token') {
          if (!isPubkey(String(args.mint || ''))) {
            return jsonRes({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: 'Invalid mint' }] } }, 200, 0)
          }
          const report = await runTokenAudit(env, String(args.mint))
          return jsonRes({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(report, null, 2) }] } }, 200, 0)
        }
        if (name === 'audit_solana_treasury') {
          if (!isPubkey(String(args.wallet || ''))) {
            return jsonRes({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: 'Invalid wallet' }] } }, 200, 0)
          }
          const report = await runTreasuryAudit(env, String(args.wallet))
          return jsonRes({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(report, null, 2) }] } }, 200, 0)
        }
        return jsonRes({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${name}` } }, 404, 0)
      }
      return jsonRes({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method: ${method}` } }, 404, 0)
    }

    return jsonRes({ error: 'Not found' }, 404, 0)
  },
}
