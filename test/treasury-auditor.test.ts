import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  isSolanaPubkey,
  scoreTreasuryDeterministically,
  simulateExitDepth,
} from '../src/treasury-auditor.ts'
import { buildCanonicalMemoV2 } from '../src/squads-proposal.ts'
import { buildG4SubscribeFrames, parseG4Event } from '../src/g4-sentinel.ts'

test('validates Solana base58 pubkeys strictly', () => {
  assert.equal(isSolanaPubkey('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'), true)
  assert.equal(isSolanaPubkey('0xdeadbeef'), false)
  assert.equal(isSolanaPubkey(''), false)
})

test('flags CRITICAL when DAO treasury holds <15% stablecoins and >75% single volatile asset', () => {
  const report = scoreTreasuryDeterministically({
    wallet: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
    holdings: [
      { mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', symbol: 'BONK', balance: 1e9, valueUsd: 88_000 },
      { mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'USDC', balance: 12_000, valueUsd: 12_000 },
    ],
    realizedPnlUsd: 4200,
    unrealizedPnlUsd: -11500,
    mode: 'analyst_live',
    endpointsUsed: ['pro-api.coingecko.com/api/v3/onchain/wallets/balances'],
    nowIso: '2026-12-13T00:00:00.000Z',
  })

  assert.equal(report.overallVerdict, 'CRITICAL')
  assert.equal(report.totalUsd.value, 100_000)
  assert.equal(report.stablecoinRatioPct.value, 12)
  assert.equal(report.topHoldingConcentrationPct.value, 88)
  assert.ok(report.riskyPositions.length >= 1)
})

test('scores HEALTHY for diversified treasury with >=30% stablecoins', () => {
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

test('builds deterministic <=566-byte canonical SPL Memo v2 JSON with SHA-256 evidence digest', () => {
  const m = buildCanonicalMemoV2({
    vault: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
    verdict: 'REBALANCE_REQUIRED',
    navUsd: 1_482_500.42,
    stablePct: 14.2,
    maxConcPct: 64.2,
    flags: ['CONC>40%', 'FREEZE_AUTH:1', 'XSTOCK_DRIP:2'],
    squadsTxIndex: '14',
    evidenceJson: '{"sample":true}',
    tsSec: 1797292800,
  })
  assert.ok(m.byteLength <= 566, `Memo too large: ${m.byteLength}`)
  assert.equal(m.evSha256.length, 64)
  assert.ok(m.json.startsWith('{"ev_sha256":'))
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
