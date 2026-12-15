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
 * Generates a 600x600 editorial dark-mode vector SVG CFO Card for Solana Actions v2.2 Blinks
 * and the LedgerGuard CFO Judge Verifier UI. Zero external asset dependencies.
 */
export function renderTreasuryCardSvg(rep: TreasuryAuditReport): string {
  const v = rep.overallVerdict
  const badgeColor =
    v === 'HEALTHY' ? '#10B981' : v === 'CONCENTRATED' || v === 'UNVERIFIED' ? '#F59E0B' : '#F43F5E'
  const badgeBg =
    v === 'HEALTHY' ? '#052E22' : v === 'CONCENTRATED' || v === 'UNVERIFIED' ? '#2E1A04' : '#350B16'

  const sqdsLabel = rep.squads.isSquadsMultisig
    ? `SQUADS V4 • ${rep.squads.threshold}-OF-${rep.squads.membersCount} • TX #${rep.squads.transactionIndex}`
    : 'SOLANA TREASURY VAULT'

  const nom = rep.totalUsd.value
  const exit = rep.realizableExitNavUsd.value
  const haircutBps = rep.liquidityHaircutBps.value ?? 0
  const haircutPct = (haircutBps / 100).toFixed(2)
  const stablePct = rep.stablecoinRatioPct.value ?? 0
  const stableBarW = Math.max(4, Math.min(484, Math.round((stablePct / 100) * 484)))
  const concPct = rep.topHoldingConcentrationPct.value ?? 0
  const concBarW = Math.max(4, Math.min(484, Math.round((concPct / 100) * 484)))
  const runwayTxt =
    rep.runwayDays.value !== null
      ? `${rep.runwayDays.value}d runway ($${rep.dailyBurnUsd.value ?? 0}/d burn)`
      : rep.runwayNote.slice(0, 60) || 'n/a'

  const tp = rep.rebalancePlan.tranchePlan
  const actionLine = rep.coverage !== 'complete'
    ? `Not assessed: ${rep.coverageGaps[0] ?? 'balances could not be read'}`
    : !rep.rebalancePlan.required
    ? `Within guardrails (USDC ≥${rep.policy.targetStablePct}%, Haircut ≤${rep.policy.maxSwapHaircutBps} bps)`
    : tp.strategy === 'LIQUIDITY_BOUNDED_TWAP_TRANCHE'
      ? `Tranche 1/${tp.requiredTranches}: Trim ${fmtUsd(tp.tranche1Usd)} ${rep.rebalancePlan.primaryTrimSymbol || 'SPL'} → USDC (≤${tp.maxSwapHaircutBps} bps cap)`
      : `Atomic Trim: ${fmtUsd(rep.rebalancePlan.recommendedTrimUsd)} ${rep.rebalancePlan.primaryTrimSymbol || 'SPL'} → USDC (Deficit: ${fmtUsd(rep.rebalancePlan.usdcDeficitUsd)})`

  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
  <rect width="600" height="600" rx="20" fill="#090B10"/>
  <rect x="14" y="14" width="572" height="572" rx="16" fill="none" stroke="#1E2636" stroke-width="1.5"/>

  <!-- Top Rail -->
  <rect x="34" y="34" width="292" height="28" rx="6" fill="#111827" stroke="#283449" stroke-width="1"/>
  <text x="46" y="52" fill="#93C5FD" font-family="DejaVu Sans Mono,monospace" font-size="11.5" font-weight="700">${esc(sqdsLabel)}</text>

  <rect x="376" y="32" width="190" height="32" rx="6" fill="${badgeBg}" stroke="${badgeColor}" stroke-width="1.25"/>
  <text x="471" y="52" text-anchor="middle" fill="${badgeColor}" font-family="DejaVu Sans,Arial,sans-serif" font-size="12" font-weight="800" letter-spacing="0.5">${esc(v)}</text>

  <text x="34" y="98" fill="#F8FAFC" font-family="DejaVu Sans,Arial,sans-serif" font-size="25" font-weight="900">LedgerGuard CFO</text>
  <text x="34" y="120" fill="#94A3B8" font-family="DejaVu Sans Mono,monospace" font-size="12">Vault 0: ${esc(shortAddr(rep.wallet))}  |  ${rep.holdingsCount} Holdings  |  ${esc(rep.mode.toUpperCase())}</text>

  <!-- Nominal vs Realizable Exit NAV -->
  <rect x="34" y="140" width="258" height="106" rx="10" fill="#0F141F" stroke="#1E2636" stroke-width="1"/>
  <text x="50" y="164" fill="#64748B" font-family="DejaVu Sans,Arial,sans-serif" font-size="10.5" font-weight="800" letter-spacing="0.5">NOMINAL SPOT NAV (COINGECKO)</text>
  <text x="50" y="202" fill="#F8FAFC" font-family="DejaVu Sans,Arial,sans-serif" font-size="28" font-weight="900">${esc(fmtUsd(nom))}</text>
  <text x="50" y="228" fill="#94A3B8" font-family="DejaVu Sans,Arial,sans-serif" font-size="11">Dec 1 Solana Wallets API</text>

  <rect x="308" y="140" width="258" height="106" rx="10" fill="#0F141F" stroke="${haircutBps > rep.policy.maxSwapHaircutBps ? '#F43F5E' : '#10B981'}" stroke-width="1.25"/>
  <text x="324" y="164" fill="#64748B" font-family="DejaVu Sans,Arial,sans-serif" font-size="10.5" font-weight="800" letter-spacing="0.5">REALIZABLE EXIT NAV (JUP V2)</text>
  <text x="324" y="202" fill="${haircutBps > rep.policy.maxSwapHaircutBps ? '#FDA4AF' : '#6EE7B7'}" font-family="DejaVu Sans,Arial,sans-serif" font-size="28" font-weight="900">${esc(fmtUsd(exit))}</text>
  <text x="324" y="228" fill="${haircutBps > rep.policy.maxSwapHaircutBps ? '#FB7185' : '#34D399'}" font-family="DejaVu Sans Mono,monospace" font-size="11.5" font-weight="700">Haircut: ${haircutBps} bps (${haircutPct}%)</text>

  <!-- Policy Gauges -->
  <rect x="34" y="264" width="532" height="148" rx="10" fill="#0F141F" stroke="#1E2636" stroke-width="1"/>

  <text x="52" y="290" fill="#CBD5E1" font-family="DejaVu Sans,Arial,sans-serif" font-size="11" font-weight="700">USD STABLECOIN RESERVE (POLICY ≥${rep.policy.targetStablePct}%)</text>
  <text x="544" y="290" text-anchor="end" fill="${stablePct < rep.policy.targetStablePct ? '#FB7185' : '#34D399'}" font-family="DejaVu Sans Mono,monospace" font-size="12.5" font-weight="800">${stablePct.toFixed(1)}%</text>
  <rect x="52" y="300" width="492" height="10" rx="5" fill="#1B2333"/>
  <rect x="52" y="300" width="${stableBarW}" height="10" rx="5" fill="${stablePct < rep.policy.targetStablePct ? '#F43F5E' : '#10B981'}"/>

  <text x="52" y="340" fill="#CBD5E1" font-family="DejaVu Sans,Arial,sans-serif" font-size="11" font-weight="700">TOP SINGLE-ASSET CONCENTRATION (CAP ${rep.policy.maxSingleAssetPct}%)</text>
  <text x="544" y="340" text-anchor="end" fill="${concPct > rep.policy.maxSingleAssetPct ? '#FCD34D' : '#6EE7B7'}" font-family="DejaVu Sans Mono,monospace" font-size="12.5" font-weight="800">${concPct.toFixed(1)}%</text>
  <rect x="52" y="350" width="492" height="10" rx="5" fill="#1B2333"/>
  <rect x="52" y="350" width="${concBarW}" height="10" rx="5" fill="${concPct > 65 ? '#F43F5E' : concPct > rep.policy.maxSingleAssetPct ? '#F59E0B' : '#38BDF8'}"/>

  <text x="52" y="394" fill="#64748B" font-family="DejaVu Sans,Arial,sans-serif" font-size="11.5" font-weight="700">30d Burn &amp; Runway: <tspan fill="#E2E8F0">${esc(runwayTxt)}</tspan></text>

  <!-- Squads Proposal & Proof -->
  <rect x="34" y="428" width="532" height="100" rx="10" fill="#111728" stroke="#3B82F6" stroke-width="1"/>
  <text x="52" y="454" fill="#93C5FD" font-family="DejaVu Sans,Arial,sans-serif" font-size="10.5" font-weight="800" letter-spacing="0.5">POLICY-BOUNDED SQUADS V4 PROPOSAL &amp; SHA-256 MEMO</text>
  <text x="52" y="480" fill="#F8FAFC" font-family="DejaVu Sans,Arial,sans-serif" font-size="12.8" font-weight="700">${esc(actionLine.slice(0, 68))}</text>
  <text x="52" y="508" fill="#38BDF8" font-family="DejaVu Sans Mono,monospace" font-size="10.8">SHA-256: ${esc(rep.evidenceSha256.slice(0, 44))}.. (${rep.memoByteLength}B)</text>

  <!-- Attribution Footer -->
  <text x="34" y="560" fill="#94A3B8" font-family="DejaVu Sans,Arial,sans-serif" font-size="11">Data provided by CoinGecko API • Jupiter Swap V2 • Squads v4</text>
  <text x="566" y="560" text-anchor="end" fill="#64748B" font-family="DejaVu Sans Mono,monospace" font-size="10.5">${esc(rep.auditedAt.slice(0, 16))}Z</text>
</svg>`
}

export function renderTokenCardSvg(rep: TokenRiskReport): string {
  const v = rep.verdict
  const badgeColor = v === 'PASS' ? '#10B981' : v === 'WARN' ? '#F59E0B' : '#F43F5E'
  const badgeBg = v === 'PASS' ? '#052E22' : v === 'WARN' ? '#2E1A04' : '#350B16'
  const d10 = rep.exitDepth[0]
  const d50 = rep.exitDepth[1]
  const d250 = rep.exitDepth[2]
  const isXStock = rep.xStocksScaledUiMultiplier.value !== null

  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
  <rect width="600" height="600" rx="20" fill="#090B10"/>
  <rect x="14" y="14" width="572" height="572" rx="16" fill="none" stroke="#1E2636" stroke-width="1.5"/>

  <rect x="34" y="34" width="330" height="28" rx="6" fill="#111827" stroke="#283449" stroke-width="1"/>
  <text x="46" y="52" fill="#93C5FD" font-family="DejaVu Sans Mono,monospace" font-size="11" font-weight="700">${isXStock ? 'TOKEN-2022 XSTOCK RWA • EXIT-DEPTH AUDIT' : 'LEDGERGUARD CFO • TOKEN-2022 &amp; EXIT AUDIT'}</text>

  <rect x="418" y="32" width="148" height="32" rx="6" fill="${badgeBg}" stroke="${badgeColor}" stroke-width="1.25"/>
  <text x="492" y="53" text-anchor="middle" fill="${badgeColor}" font-family="DejaVu Sans,Arial,sans-serif" font-size="13.5" font-weight="900">${esc(v)} (${rep.riskScore}/100)</text>

  <text x="34" y="108" fill="#F8FAFC" font-family="DejaVu Sans,Arial,sans-serif" font-size="28" font-weight="900">${esc(rep.symbol)} <tspan fill="#94A3B8" font-size="15" font-weight="600">${esc(rep.name.slice(0, 24))}</tspan></text>
  <text x="34" y="132" fill="#64748B" font-family="DejaVu Sans Mono,monospace" font-size="11.5">${esc(rep.mint)}</text>

  <rect x="34" y="156" width="258" height="96" rx="10" fill="#0F141F" stroke="#1E2636"/>
  <text x="50" y="180" fill="#64748B" font-family="DejaVu Sans,Arial,sans-serif" font-size="10.5" font-weight="800" letter-spacing="0.5">SPOT PRICE &amp; DEX LIQUIDITY</text>
  <text x="50" y="214" fill="#F8FAFC" font-family="DejaVu Sans,Arial,sans-serif" font-size="23" font-weight="900">${esc(fmtUsd(rep.priceUsd.value))}</text>
  <text x="50" y="238" fill="#34D399" font-family="DejaVu Sans Mono,monospace" font-size="11.5">DEX Liq: ${esc(fmtUsd(rep.liquidityUsd.value))}</text>

  <rect x="308" y="156" width="258" height="96" rx="10" fill="#0F141F" stroke="#1E2636"/>
  <text x="324" y="180" fill="#64748B" font-family="DejaVu Sans,Arial,sans-serif" font-size="10.5" font-weight="800" letter-spacing="0.5">${isXStock ? 'RWA CUSTODY &amp; LP EXCLUSION' : 'NON-LP TOP-10 &amp; LP VAULTS'}</text>
  <text x="324" y="214" fill="#F8FAFC" font-family="DejaVu Sans,Arial,sans-serif" font-size="23" font-weight="900">${rep.top10HolderPct.value !== null ? `${rep.top10HolderPct.value.toFixed(1)}%` : 'n/a'}</text>
  <text x="324" y="238" fill="#93C5FD" font-family="DejaVu Sans Mono,monospace" font-size="11.2">${isXStock ? `Mult: ${rep.xStocksScaledUiMultiplier.value!.toFixed(4)}x | LPX: ${rep.poolVaultsExcludedCount}` : `DEX LP Vaults Excl: ${rep.poolVaultsExcludedCount}`}</text>

  <rect x="34" y="272" width="532" height="170" rx="10" fill="#0F141F" stroke="#1E2636"/>
  <text x="52" y="300" fill="#38BDF8" font-family="DejaVu Sans,Arial,sans-serif" font-size="11.5" font-weight="800" letter-spacing="0.5">3-TIER JUPITER SWAP V2 EXIT DEPTH ($10K / $50K / $250K)</text>
  <text x="52" y="336" fill="#E2E8F0" font-family="DejaVu Sans Mono,monospace" font-size="13.5">$10,000  →  ${esc(d10?.verdict || 'n/a')} (${d10?.priceImpactPct ?? 'n/a'}% | Out: ${esc(fmtUsd(d10?.outUsdc ?? null))})</text>
  <text x="52" y="374" fill="#E2E8F0" font-family="DejaVu Sans Mono,monospace" font-size="13.5">$50,000  →  ${esc(d50?.verdict || 'n/a')} (${d50?.priceImpactPct ?? 'n/a'}% | Out: ${esc(fmtUsd(d50?.outUsdc ?? null))})</text>
  <text x="52" y="412" fill="#E2E8F0" font-family="DejaVu Sans Mono,monospace" font-size="13.5">$250,000 →  ${esc(d250?.verdict || 'n/a')} (${d250?.priceImpactPct ?? 'n/a'}% | Out: ${esc(fmtUsd(d250?.outUsdc ?? null))})</text>

  <rect x="34" y="460" width="532" height="68" rx="10" fill="#111728" stroke="#3B82F6"/>
  <text x="52" y="486" fill="#93C5FD" font-family="DejaVu Sans,Arial,sans-serif" font-size="10.5" font-weight="800" letter-spacing="0.5">SPL MEMO V2 VERDICT DIGEST</text>
  <text x="52" y="510" fill="#E2E8F0" font-family="DejaVu Sans Mono,monospace" font-size="11.5">${esc(rep.memoDigest.slice(0, 64))}</text>

  <text x="34" y="560" fill="#94A3B8" font-family="DejaVu Sans,Arial,sans-serif" font-size="11">Data provided by CoinGecko API • Jupiter Swap V2 • Solana RPC</text>
  <text x="566" y="560" text-anchor="end" fill="#64748B" font-family="DejaVu Sans Mono,monospace" font-size="10.5">${esc(rep.auditedAt.slice(0, 16))}Z</text>
</svg>`
}
