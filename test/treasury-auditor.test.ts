import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  isSolanaPubkey,
  scoreTreasuryDeterministically,
  simulateExitDepth,
} from '../src/treasury-auditor.ts'
import { buildCanonicalMemoV2 } from '../src/squads-proposal.ts'
import { buildG4SubscribeFrames, parseG4Event } from '../src/g4-sentinel.ts'
import { renderTreasuryCardSvg } from '../src/card-svg.ts'

test('validates Solana base58 pubkeys strictly', () => {
  assert.equal(isSolanaPubkey('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'), true)
  assert.equal(isSolanaPubkey('0xdeadbeef'), false)
  assert.equal(isSolanaPubkey(''), false)
})

test('computes Squads v4 REBALANCE_REQUIRED, liquidity haircut bps, 30d burn runway, and xStocks adjustments', () => {
  const report = scoreTreasuryDeterministically({
    wallet: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
    squads: {
      isSquadsMultisig: true,
      inputAddress: 'SqdsMultisig1111111111111111111111111111111',
      multisigPda: 'SqdsMultisig1111111111111111111111111111111',
      vaultPda: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
      vaultIndex: 0,
      threshold: 2,
      membersCount: 3,
      transactionIndex: '13',
      staleTransactionIndex: '0',
    },
    holdings: [
      {
        mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
        symbol: 'BONK',
        balance: 1e9,
        valueUsd: 78_000,
        realizableExitUsd: 72_000,
        exitQuoteSource: 'api.jup.ag/swap/v2/order',
      },
      {
        mint: 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
        symbol: 'NVDAx',
        balance: 100,
        adjustedBalance: 102.5,
        valueUsd: 12_000,
        realizableExitUsd: 11_800,
        xStocksMultiplier: 1.025,
      },
      {
        mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
        symbol: 'USDC',
        balance: 10_000,
        valueUsd: 10_000,
        realizableExitUsd: 10_000,
      },
    ],
    realizedPnlUsd: 4200,
    unrealizedPnlUsd: -11500,
    burnRate30dUsd: 6000, // $200/day -> 50 days runway on $10K USDC
    mode: 'analyst_live',
    endpointsUsed: ['pro-api.coingecko.com/api/v3/onchain/wallets/balances'],
    nowIso: '2026-12-13T00:00:00.000Z',
  })

  assert.equal(report.overallVerdict, 'REBALANCE_REQUIRED')
  assert.equal(report.totalUsd.value, 100_000)
  assert.equal(report.realizableExitNavUsd.value, 93_800)
  assert.equal(report.liquidityHaircutBps.value, 620)
  assert.equal(report.stablecoinRatioPct.value, 10)
  assert.equal(report.dailyBurnUsd.value, 200)
  assert.equal(report.runwayDays.value, 50)
  assert.equal(report.xStocksPositions.length, 1)
  assert.equal(report.xStocksPositions[0].scaledUiMultiplier, 1.025)
  assert.equal(report.rebalancePlan.required, true)
  assert.equal(report.rebalancePlan.usdcDeficitUsd, 20_000)
  assert.ok(report.rebalancePlan.recommendedTrimRawUnits && /^\d+$/.test(report.rebalancePlan.recommendedTrimRawUnits))
  assert.ok(report.memoByteLength <= 566)
  assert.ok(report.memoDigest.includes('"haircut_bps":620'))
  assert.ok(report.memoDigest.includes('"sqds_tx":"14"'))
})

test('computes liquidity-bounded TWAP tranche sizing and BigInt raw units when full dump exceeds maxSwapHaircutBps', () => {
  const report = scoreTreasuryDeterministically({
    wallet: '5uQ5bHd37dezXPcRaWNYiPfYYXyr2vcgUR5ogJZeC4NP',
    policy: { targetStablePct: 30, maxSingleAssetPct: 40, maxSwapHaircutBps: 300 },
    holdings: [
      {
        mint: 'FUWA4W5jqJgmyUjr2BaxWDu1pD4zkj7HXSDo5zTqpump',
        symbol: 'NEMO',
        balance: 9_000_000,
        balanceRaw: '9000000000000',
        decimals: 6,
        valueUsd: 2400,
        realizableExitUsd: 1780, // 25.83% haircut (2583 bps)
      },
    ],
    realizedPnlUsd: null,
    unrealizedPnlUsd: null,
    mode: 'analyst_live',
    endpointsUsed: ['pro-api.coingecko.com/api/v3/onchain/wallets/balances'],
  })

  assert.equal(report.rebalancePlan.required, true)
  // 100% in one token against a 40% cap: sell 60% of $2,400, plus the 1% margin
  assert.equal(report.rebalancePlan.recommendedTrimUsd, 1464)
  assert.equal(report.rebalancePlan.recommendedTrimRawUnits, '5490000000000')
  assert.equal(report.rebalancePlan.tranchePlan.strategy, 'LIQUIDITY_BOUNDED_TWAP_TRANCHE')
  assert.ok(report.rebalancePlan.tranchePlan.requiredTranches >= 3)
  assert.ok(report.rebalancePlan.tranchePlan.tranche1Usd < 1464)
  assert.ok(report.rebalancePlan.tranchePlan.tranche1RawUnits && BigInt(report.rebalancePlan.tranchePlan.tranche1RawUnits) > 0n)
})

test('scores HEALTHY for diversified treasury with >=30% stablecoins and zero fabricated PnL', () => {
  const report = scoreTreasuryDeterministically({
    wallet: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
    holdings: [
      { mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'USDC', balance: 60_000, valueUsd: 60_000 },
      { mint: 'So11111111111111111111111111111111111111112', symbol: 'SOL', balance: 400, valueUsd: 24_000 },
      { mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', symbol: 'JUP', balance: 80_000, valueUsd: 16_000 },
    ],
    realizedPnlUsd: null,
    unrealizedPnlUsd: null,
    mode: 'demo_fallback',
    endpointsUsed: ['solana-rpc:getBalance'],
  })

  assert.equal(report.overallVerdict, 'HEALTHY')
  assert.equal(report.stablecoinRatioPct.value, 60)
  assert.equal(report.realizedPnlUsd.status, 'unavailable')
  assert.equal(report.realizedPnlUsd.value, null)
  assert.equal(report.runwayDays.status, 'unavailable')
})

test('simulates 3-tier exit depth verdicts deterministically from pool liquidity', async () => {
  const scenarios = await simulateExitDepth({
    mint: 'FakeMintNotLive11111111111111111111111111111',
    priceUsd: null,
    decimals: null,
    liquidityUsd: 400_000,
    sizesUsd: [10_000, 50_000, 250_000],
  })

  assert.equal(scenarios.length, 3)
  assert.equal(scenarios[0].verdict, 'LIQUID')
  assert.equal(scenarios[1].verdict, 'SLIPPAGE_WARNING')
  assert.equal(scenarios[2].verdict, 'ILLIQUID_TRAP')
})

test('builds deterministic ~347-byte <=566B canonical SPL Memo v2 JSON with SHA-256 evidence digest', () => {
  const m = buildCanonicalMemoV2({
    vault: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
    verdict: 'REBALANCE_REQUIRED',
    navUsd: 1_482_500.42,
    exitNavUsd: 1_391_040.18,
    haircutBps: 617,
    maxConcPct: 64.2,
    flags: ['CONC>40%', 'FREEZE_AUTH:1', 'XSTOCK_DRIP:2'],
    squadsTxIndex: '14',
    evidenceJson: '{"sample":true}',
    tsSec: 1797292800,
  })
  assert.ok(m.byteLength <= 566, `Memo too large: ${m.byteLength}`)
  assert.equal(m.evSha256.length, 64)
  assert.ok(m.json.startsWith('{"ev_sha256":'))
  assert.ok(m.json.includes('"exit_usd":"1391040.18"'))
  assert.ok(m.json.includes('"haircut_bps":617'))
  assert.ok(m.compactPipe.startsWith('LG1|V:REBALANCE_REQUIRED|'))
})

test('encodes double-serialized CoinGecko G4 OnchainNewToken frames and parses events', () => {
  const frames = buildG4SubscribeFrames(['solana'])
  const sub = JSON.parse(frames.subscribe)
  assert.equal(sub.command, 'subscribe')
  assert.equal(JSON.parse(sub.identifier).channel, 'OnchainNewToken')

  const rawEvent = JSON.stringify({
    c: 'G4',
    ty: 'launchpad_graduated',
    n: 'solana',
    ta: '3Py1u2FKYbscebH4S4nGPKb3CD25NvfhpYNiNZReNQVi',
    tn: 'GradToken',
    tsy: 'GRAD',
    pa: 'Hw5TXSpFuoqFt8yzyh39gFmivHYr5JjYzkrxk5Zfxjp',
    fpa: 'BcpAmGwh7cbTpEUipQR9MBMwpoGETVAAeZVk3uvStaV7',
    t: 1796616848,
  })
  const ev = parseG4Event(rawEvent)
  assert.ok(ev)
  assert.equal(ev.ty, 'launchpad_graduated')
  assert.equal(ev.tsy, 'GRAD')
})

test('renders crisp 600x600 SVG CFO Blink card with Squads M-of-N badge, haircut bps, and CoinGecko attribution', () => {
  const rep = scoreTreasuryDeterministically({
    wallet: '5uQ5bHd37dezXPcRaWNYiPfYYXyr2vcgUR5ogJZeC4NP',
    squads: {
      isSquadsMultisig: true,
      inputAddress: 'DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT',
      multisigPda: 'DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT',
      vaultPda: '5uQ5bHd37dezXPcRaWNYiPfYYXyr2vcgUR5ogJZeC4NP',
      vaultIndex: 0,
      threshold: 2,
      membersCount: 3,
      transactionIndex: '3',
      staleTransactionIndex: '0',
    },
    holdings: [
      { mint: 'FUWA4W5jqJgmyUjr2BaxWDu1pD4zkj7HXSDo5zTqpump', symbol: 'NEMO', balance: 1000, valueUsd: 2466, realizableExitUsd: 1819.6 },
    ],
    realizedPnlUsd: null,
    unrealizedPnlUsd: null,
    mode: 'analyst_live',
    endpointsUsed: ['pro-api.coingecko.com/api/v3/onchain/wallets/balances'],
  })
  const svg = renderTreasuryCardSvg(rep)
  assert.ok(svg.startsWith('<svg'))
  assert.ok(svg.includes('width="600" height="600"'))
  assert.ok(svg.includes('SQUADS V4 • 2-OF-3'))
  assert.ok(svg.includes('2621 bps'))
  assert.ok(svg.includes('Data provided by CoinGecko API'))
})
