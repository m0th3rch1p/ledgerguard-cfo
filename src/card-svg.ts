import type { TokenRiskReport, TreasuryAuditReport } from './treasury-auditor.ts'

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] || c)
}

function fmtUsd(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return 'n/a'
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`
  if (v >= 1_000) return `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
  return `$${v.toFixed(2)}`
}

function shortAddr(a: string): string {
  return a.length > 14 ? `${a.slice(0, 6)}..${a.slice(-6)}` : a
}

/**
 * Generates a crisp 600x600 dark-mode vector SVG CFO Card for Solana Actions v2.2 Blinks
 * and the LedgerGuard CFO Judge Verifier UI. Zero external asset dependencies.
 */
export function renderTreasuryCardSvg(rep: TreasuryAuditReport): string {
  const v = rep.overallVerdict
  const badgeColor =
    v === 'HEALTHY' ? '#10B981' : v === 'CONCENTRATED' ? '#F59E0B' : '#F43F5E'
  const badgeBg =
    v === 'HEALTHY' ? '#064E3B' : v === 'CONCENTRATED' ? '#451A03' : '#4C0519'

  const sqdsLabel = rep.squads.isSquadsMultisig
    ? `SQUADS V4 • ${rep.squads.threshold}-OF-${rep.squads.membersCount} • TX #${rep.squads.transactionIndex}`
    : 'SOLANA TREASURY VAULT'

  const nom = rep.totalUsd.value ?? 0
  const exit = rep.realizableExitNavUsd.value ?? nom
  const haircutBps = rep.liquidityHaircutBps.value ?? 0
  const haircutPct = (haircutBps / 100).toFixed(2)
  const stablePct = rep.stablecoinRatioPct.value ?? 0
  const stableBarW = Math.max(4, Math.min(484, Math.round((stablePct / 100) * 484)))
  const concPct = rep.topHoldingConcentrationPct.value ?? 0
  const concBarW = Math.max(4, Math.min(484, Math.round((concPct / 100) * 484)))
  const runwayTxt =
    rep.runwayDays.value !== null
      ? `${rep.runwayDays.value} days ($${rep.dailyBurnUsd.value ?? 0}/d)`
      : rep.burnRate30dUsd.value === 0
        ? 'No 30d SPL outflow'
        : 'n/a'

  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#070A12"/>
      <stop offset="100%" stop-color="#11182B"/>
    </linearGradient>
  </defs>
  <rect width="600" height="600" rx="28" fill="url(#bg)"/>
  <rect x="16" y="16" width="568" height="568" rx="22" fill="none" stroke="#1E293B" stroke-width="2"/>

  <!-- Header -->
  <rect x="36" y="36" width="290" height="28" rx="14" fill="#172554" stroke="#3B82F6" stroke-width="1"/>
  <text x="50" y="55" fill="#93C5FD" font-family="DejaVu Sans,Arial,sans-serif" font-size="12" font-weight="700">${esc(sqdsLabel)}</text>

  <rect x="380" y="34" width="184" height="32" rx="10" fill="${badgeBg}" stroke="${badgeColor}" stroke-width="1.5"/>
  <text x="472" y="55" text-anchor="middle" fill="${badgeColor}" font-family="DejaVu Sans,Arial,sans-serif" font-size="12.5" font-weight="900">${esc(v)}</text>

  <text x="36" y="102" fill="#FFFFFF" font-family="DejaVu Sans,Arial,sans-serif" font-size="26" font-weight="900">LedgerGuard CFO</text>
  <text x="36" y="124" fill="#94A3B8" font-family="DejaVu Sans,Arial,sans-serif" font-size="13">Vault 0: ${esc(shortAddr(rep.wallet))}  •  ${rep.holdingsCount} Holdings  •  ${esc(rep.mode.toUpperCase())}</text>

  <!-- Nominal vs Realizable Exit NAV -->
  <rect x="36" y="144" width="256" height="106" rx="14" fill="#0B1120" stroke="#1E293B" stroke-width="1.5"/>
  <text x="52" y="169" fill="#94A3B8" font-family="DejaVu Sans,Arial,sans-serif" font-size="11.5" font-weight="700">NOMINAL SPOT NAV (COINGECKO)</text>
  <text x="52" y="206" fill="#FFFFFF" font-family="DejaVu Sans,Arial,sans-serif" font-size="28" font-weight="900">${esc(fmtUsd(nom))}</text>
  <text x="52" y="232" fill="#64748B" font-family="DejaVu Sans,Arial,sans-serif" font-size="11.5">Dec 1 Solana Wallets API</text>

  <rect x="308" y="144" width="256" height="106" rx="14" fill="#0B1120" stroke="${haircutBps > 500 ? '#F43F5E' : '#10B981'}" stroke-width="1.5"/>
  <text x="324" y="169" fill="#94A3B8" font-family="DejaVu Sans,Arial,sans-serif" font-size="11.5" font-weight="700">REALIZABLE EXIT NAV (JUP V2)</text>
  <text x="324" y="206" fill="${haircutBps > 500 ? '#FDA4AF' : '#6EE7B7'}" font-family="DejaVu Sans,Arial,sans-serif" font-size="28" font-weight="900">${esc(fmtUsd(exit))}</text>
  <text x="324" y="232" fill="${haircutBps > 500 ? '#FB7185' : '#34D399'}" font-family="DejaVu Sans,Arial,sans-serif" font-size="12" font-weight="700">Haircut: ${haircutBps} bps (${haircutPct}%)</text>

  <!-- Gauges -->
  <rect x="36" y="268" width="528" height="148" rx="14" fill="#0B1120" stroke="#1E293B" stroke-width="1.5"/>

  <text x="54" y="294" fill="#CBD5E1" font-family="DejaVu Sans,Arial,sans-serif" font-size="12" font-weight="700">USD STABLECOIN RESERVE (TARGET ≥30%)</text>
  <text x="542" y="294" text-anchor="end" fill="${stablePct < 25 ? '#FB7185' : '#34D399'}" font-family="DejaVu Sans,Arial,sans-serif" font-size="13" font-weight="900">${stablePct.toFixed(1)}%</text>
  <rect x="54" y="304" width="484" height="12" rx="6" fill="#1E293B"/>
  <rect x="54" y="304" width="${stableBarW}" height="12" rx="6" fill="${stablePct < 25 ? '#F43F5E' : '#10B981'}"/>

  <text x="54" y="344" fill="#CBD5E1" font-family="DejaVu Sans,Arial,sans-serif" font-size="12" font-weight="700">TOP SINGLE-ASSET CONCENTRATION (CAP 40%)</text>
  <text x="542" y="344" text-anchor="end" fill="${concPct > 40 ? '#FCD34D' : '#6EE7B7'}" font-family="DejaVu Sans,Arial,sans-serif" font-size="13" font-weight="900">${concPct.toFixed(1)}%</text>
  <rect x="54" y="354" width="484" height="12" rx="6" fill="#1E293B"/>
  <rect x="54" y="354" width="${concBarW}" height="12" rx="6" fill="${concPct > 65 ? '#F43F5E' : concPct > 40 ? '#F59E0B' : '#38BDF8'}"/>

  <text x="54" y="398" fill="#94A3B8" font-family="DejaVu Sans,Arial,sans-serif" font-size="12.5" font-weight="700">30d Burn &amp; Runway: <tspan fill="#E2E8F0">${esc(runwayTxt)}</tspan></text>

  <!-- Rebalance Action & SHA-256 Proof -->
  <rect x="36" y="432" width="528" height="96" rx="14" fill="#10182C" stroke="#4F46E5" stroke-width="1.5"/>
  <text x="54" y="458" fill="#A5B4FC" font-family="DejaVu Sans,Arial,sans-serif" font-size="12" font-weight="800">SQUADS V4 REBALANCE ACTION &amp; SPL MEMO V2 PROOF</text>
  <text x="54" y="482" fill="#FFFFFF" font-family="DejaVu Sans,Arial,sans-serif" font-size="13.5" font-weight="700">${esc(
    rep.rebalancePlan.required
      ? `Trim ${fmtUsd(rep.rebalancePlan.recommendedTrimUsd)} ${rep.rebalancePlan.primaryTrimSymbol || 'SPL'} → USDC (Deficit: ${fmtUsd(rep.rebalancePlan.usdcDeficitUsd)})`
      : 'No rebalance required — vault satisfies ≥30% USDC guardrail',
  )}</text>
  <text x="54" y="508" fill="#38BDF8" font-family="DejaVu Sans Mono,monospace" font-size="11">SHA-256: ${esc(rep.evidenceSha256.slice(0, 44))}... (${rep.memoByteLength}B)</text>

  <!-- Attribution Footer -->
  <text x="36" y="560" fill="#94A3B8" font-family="DejaVu Sans,Arial,sans-serif" font-size="11.5">Data provided by CoinGecko API • Jupiter Swap V2 • Squads v4 • SPL Memo v2</text>
  <text x="564" y="560" text-anchor="end" fill="#64748B" font-family="DejaVu Sans,Arial,sans-serif" font-size="11">${esc(rep.auditedAt.slice(0, 16))}Z</text>
</svg>`
}

export function renderTokenCardSvg(rep: TokenRiskReport): string {
  const v = rep.verdict
  const badgeColor = v === 'PASS' ? '#10B981' : v === 'WARN' ? '#F59E0B' : '#F43F5E'
  const badgeBg = v === 'PASS' ? '#064E3B' : v === 'WARN' ? '#451A03' : '#4C0519'
  const d10 = rep.exitDepth[0]
  const d50 = rep.exitDepth[1]
  const d250 = rep.exitDepth[2]

  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
  <rect width="600" height="600" rx="28" fill="#070A12"/>
  <rect x="16" y="16" width="568" height="568" rx="22" fill="none" stroke="#1E293B" stroke-width="2"/>
  <text x="36" y="64" fill="#93C5FD" font-family="DejaVu Sans,Arial,sans-serif" font-size="12" font-weight="700">LEDGERGUARD CFO • TOKEN-2022 &amp; EXIT-DEPTH AUDIT</text>
  <rect x="424" y="38" width="140" height="34" rx="10" fill="${badgeBg}" stroke="${badgeColor}" stroke-width="1.5"/>
  <text x="494" y="60" text-anchor="middle" fill="${badgeColor}" font-family="DejaVu Sans,Arial,sans-serif" font-size="14" font-weight="900">${esc(v)} (${rep.riskScore}/100)</text>

  <text x="36" y="114" fill="#FFFFFF" font-family="DejaVu Sans,Arial,sans-serif" font-size="30" font-weight="900">${esc(rep.symbol)} <tspan fill="#94A3B8" font-size="16" font-weight="600">${esc(rep.name.slice(0, 22))}</tspan></text>
  <text x="36" y="140" fill="#64748B" font-family="DejaVu Sans Mono,monospace" font-size="12">${esc(rep.mint)}</text>

  <rect x="36" y="164" width="256" height="92" rx="14" fill="#0B1120" stroke="#1E293B"/>
  <text x="52" y="190" fill="#94A3B8" font-family="DejaVu Sans,Arial,sans-serif" font-size="11.5" font-weight="700">SPOT PRICE &amp; LIQUIDITY</text>
  <text x="52" y="222" fill="#FFFFFF" font-family="DejaVu Sans,Arial,sans-serif" font-size="22" font-weight="900">${esc(fmtUsd(rep.priceUsd.value))}</text>
  <text x="52" y="244" fill="#34D399" font-family="DejaVu Sans,Arial,sans-serif" font-size="12">Liq: ${esc(fmtUsd(rep.liquidityUsd.value))}</text>

  <rect x="308" y="164" width="256" height="92" rx="14" fill="#0B1120" stroke="#1E293B"/>
  <text x="324" y="190" fill="#94A3B8" font-family="DejaVu Sans,Arial,sans-serif" font-size="11.5" font-weight="700">NON-LP WHALES &amp; XSTOCKS</text>
  <text x="324" y="222" fill="#FFFFFF" font-family="DejaVu Sans,Arial,sans-serif" font-size="22" font-weight="900">${rep.top10HolderPct.value !== null ? `${rep.top10HolderPct.value.toFixed(1)}%` : 'n/a'}</text>
  <text x="324" y="244" fill="#A5B4FC" font-family="DejaVu Sans,Arial,sans-serif" font-size="12">${rep.xStocksScaledUiMultiplier.value !== null ? `xStock Mult: ${rep.xStocksScaledUiMultiplier.value.toFixed(4)}x` : `LP Vaults Excl: ${rep.poolVaultsExcludedCount}`}</text>

  <rect x="36" y="276" width="528" height="170" rx="14" fill="#0B1120" stroke="#1E293B"/>
  <text x="54" y="304" fill="#38BDF8" font-family="DejaVu Sans,Arial,sans-serif" font-size="12.5" font-weight="800">3-TIER JUPITER SWAP V2 EXIT DEPTH ($10K / $50K / $250K)</text>
  <text x="54" y="340" fill="#E2E8F0" font-family="DejaVu Sans Mono,monospace" font-size="14">$10,000  →  ${esc(d10?.verdict || 'n/a')} (${d10?.priceImpactPct ?? 'n/a'}% impact | Out: ${esc(fmtUsd(d10?.outUsdc ?? null))})</text>
  <text x="54" y="378" fill="#E2E8F0" font-family="DejaVu Sans Mono,monospace" font-size="14">$50,000  →  ${esc(d50?.verdict || 'n/a')} (${d50?.priceImpactPct ?? 'n/a'}% impact | Out: ${esc(fmtUsd(d50?.outUsdc ?? null))})</text>
  <text x="54" y="416" fill="#E2E8F0" font-family="DejaVu Sans Mono,monospace" font-size="14">$250,000 →  ${esc(d250?.verdict || 'n/a')} (${d250?.priceImpactPct ?? 'n/a'}% impact | Out: ${esc(fmtUsd(d250?.outUsdc ?? null))})</text>

  <rect x="36" y="464" width="528" height="62" rx="12" fill="#10182C" stroke="#4F46E5"/>
  <text x="52" y="490" fill="#A5B4FC" font-family="DejaVu Sans,Arial,sans-serif" font-size="11.5" font-weight="800">SPL MEMO V2 DIGEST</text>
  <text x="52" y="512" fill="#E2E8F0" font-family="DejaVu Sans Mono,monospace" font-size="11.5">${esc(rep.memoDigest.slice(0, 62))}</text>

  <text x="36" y="560" fill="#94A3B8" font-family="DejaVu Sans,Arial,sans-serif" font-size="11.5">Data provided by CoinGecko API • Jupiter Swap V2 • Solana RPC Token-2022</text>
</svg>`
}
