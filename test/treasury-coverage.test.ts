import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import * as multisig from '@sqds/multisig'
import { Keypair, PublicKey } from '@solana/web3.js'
import {
  auditSolanaToken,
  auditSolanaTreasury,
  NotATreasuryError,
  rebalanceDirectiveFrom,
  scoreTreasuryDeterministically,
  simulateExitDepth,
  summarizeStablecoinBurn,
} from '../src/treasury-auditor.ts'
import { SQUADS_V4_PROGRAM_ID } from '../src/squads-proposal.ts'

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const SOL = 'So11111111111111111111111111111111111111112'
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const multisigPda = Keypair.generate().publicKey
const vault = (index: number) => multisig.getVaultPda({ multisigPda, index })[0].toBase58()
const [multisigData] = multisig.accounts.Multisig.fromArgs({
  createKey: multisigPda,
  configAuthority: PublicKey.default,
  threshold: 1,
  timeLock: 0,
  transactionIndex: 0,
  staleTransactionIndex: 0,
  rentCollector: null,
  bump: 255,
  members: [{ key: multisigPda, permissions: multisig.types.Permissions.all() }],
} as any).serialize()

const row = (tx: string, direction: 'in' | 'out', token_address: string, amount: string | null) => ({
  attributes: { tx_hash: tx, direction, token_address, amount, amount_raw: null, decimals: 6 },
})
const held = (symbol: string, address: string, value: number | null, extra: object = {}) => ({
  symbol,
  address,
  token_type: address === SOL ? 'native' : 'spl',
  balance: '100',
  balance_raw: '100000000',
  decimals: 6,
  price_usd: value === null ? null : String(value / 100),
  value_usd: value === null ? null : String(value),
  total_reserve_in_usd: '1000000',
  ...extra,
})

interface World {
  balances?: object[] | null
  totalHoldings?: number
  transfers?: Array<{ data: object[]; next: string | null }>
  tokenPrices?: object | null
  historyDays?: number
  account?: 'squads' | 'sysvar' | 'down'
}

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

function mockWorld(w: World) {
  const urls: string[] = []
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
  let page = 0
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input)
    urls.push(url)
    if (url.includes('/balances')) {
      if (!w.balances) return reply({}, 503)
      return reply({ data: { attributes: { total_holdings: w.totalHoldings ?? w.balances.length, balances: w.balances } } })
    }
    if (url.includes('/transfers')) {
      const p = w.transfers ? w.transfers[Math.min(page++, w.transfers.length - 1)] : { data: [], next: null }
      return reply({ data: p.data, meta: { next_cursor: p.next } })
    }
    if (url.includes('/simple/token_price')) return w.tokenPrices === null ? reply({}, 503) : reply(w.tokenPrices ?? {})
    if (url.includes('/pnl')) return reply({}, 404)
    if (url.includes('api.jup.ag')) return reply({}, 404)
    const { method, params } = JSON.parse(init.body)
    if (w.account === 'down') return reply({}, 503)
    if (method === 'getAccountInfo') {
      if (params[1].encoding === 'jsonParsed') {
        const info = { decimals: 6, mintAuthority: null, freezeAuthority: null }
        return reply({ result: { value: { owner: TOKEN_PROGRAM, data: { parsed: { info } } } } })
      }
      const owner = w.account === 'sysvar' ? 'Sysvar1111111111111111111111111111111111111' : SQUADS_V4_PROGRAM_ID.toBase58()
      return reply({ result: { value: { owner, data: [multisigData.toString('base64'), 'base64'] } } })
    }
    if (method === 'getSignaturesForAddress') {
      const blockTime = Math.floor(Date.now() / 1000) - (w.historyDays ?? 60) * 86_400
      return reply({ result: [{ signature: 'x', blockTime }] })
    }
    return reply({}, 404)
  }) as typeof fetch
  return urls
}

const audit = (extra: object = {}) =>
  auditSolanaTreasury({ wallet: multisigPda.toBase58(), proKey: 'test-key', rpcUrl: 'https://rpc.test', ...extra })

test('a swap is not spending, even when stablecoins leave in it', () => {
  const b = summarizeStablecoinBurn([
    row('swap', 'out', USDC, '500'),
    row('swap', 'in', BONK, '1000000'),
    row('payroll', 'out', USDC, '120'),
    row('payroll', 'out', USDC, '30'),
    row('deposit', 'in', USDC, '9000'),
    row('airdrop-burn', 'out', BONK, null),
  ])
  assert.equal(b.burnUsd, 150)
  assert.equal(b.swapTxCount, 1)
  assert.equal(b.unreadable, 0)
})

test('follows the transfer cursor, and marks burn partial when pages remain', async () => {
  const spend = (tx: string) => row(tx, 'out', USDC, '290')
  const urls = mockWorld({
    balances: [held('USDC', USDC, 900), held('SOL', SOL, 100)],
    transfers: [
      { data: [spend('a')], next: 'cursor-2' },
      { data: [spend('b')], next: null },
    ],
  })
  const whole = await audit()
  assert.ok(urls.some((u) => u.includes('cursor=cursor-2')))
  assert.equal(whole.dailyBurnUsd.value, 20)
  assert.equal(whole.runwayDays.value, 45)
  assert.equal(whole.runwayDays.status, 'grounded')
  assert.deepEqual(whole.policyBreaches.map((b) => b.rule), ['runway'])

  mockWorld({ balances: [held('USDC', USDC, 900), held('SOL', SOL, 100)], transfers: [{ data: [spend('a')], next: 'more' }] })
  const cut = await audit()
  assert.equal(cut.burnRate30dUsd.status, 'partial')
  assert.equal(cut.coverage, 'complete')
  assert.deepEqual(cut.policyBreaches, [])
})

test('a new vault has insufficient history, and is still protected', async () => {
  mockWorld({ balances: [held('SOL', SOL, 15), held('USDC', USDC, 5)], historyDays: 2 })
  const r = await audit({ policy: { maxSingleAssetPct: 50, targetStablePct: 20 } })
  assert.equal(r.runwayDays.value, null)
  assert.match(r.runwayNote, /Insufficient history \(2 days found/)
  assert.equal(r.coverage, 'complete')
  assert.deepEqual(r.policyBreaches.map((b) => b.rule), ['single_asset'])
  // 75% down to 50% of $20, plus the 1% margin
  assert.equal(r.rebalancePlan.recommendedTrimUsd, 5.2)
})

test('transfers can show more history than an RPC that prunes old signatures', async () => {
  const old = row('a', 'out', USDC, '290')
  Object.assign(old.attributes, { block_timestamp: new Date(Date.now() - 20.05 * 86_400_000).toISOString() })
  mockWorld({ balances: [held('USDC', USDC, 900)], historyDays: 1, transfers: [{ data: [old], next: null }] })
  const r = await audit()
  assert.equal(r.splTransfers30d.historyDays, 20)
  assert.equal(r.dailyBurnUsd.value, 14.5)
})

test('a token with a market but no price makes the total partial, and nothing is sold', async () => {
  mockWorld({ balances: [held('SOL', SOL, 900), held('MYST', BONK, null)], tokenPrices: {} })
  const r = await audit()
  assert.equal(r.coverage, 'partial')
  assert.equal(r.totalUsd.status, 'partial')
  assert.equal(r.overallVerdict, 'UNVERIFIED')
  assert.match(r.coverageGaps.join(), /MYST .* has no price/)
  assert.deepEqual(r.policyBreaches, [])
  assert.equal(rebalanceDirectiveFrom(r).trimRawUnits, null)
})

test('an unpriced airdrop with no pool does not stop the agent, unless the second lookup fails', async () => {
  const balances = [held('SOL', SOL, 900), held('SPAM', BONK, null, { total_reserve_in_usd: null })]
  mockWorld({ balances, tokenPrices: {} })
  const r = await audit()
  assert.equal(r.coverage, 'complete')
  assert.deepEqual(r.tokensWithoutMarket, ['SPAM (' + BONK + ')'])
  mockWorld({ balances, tokenPrices: null })
  assert.equal((await audit()).coverage, 'partial')
})

test('missing holdings and unreadable balances are gaps, not zeros', async () => {
  mockWorld({ balances: [held('USDC', USDC, 900), held('SOL', SOL, 1, { balance: null, balance_raw: null })], totalHoldings: 5 })
  const r = await audit()
  assert.equal(r.coverage, 'partial')
  assert.match(r.coverageGaps.join(), /3 of 5 holdings were not returned/)
  assert.match(r.coverageGaps.join(), /balance of SOL could not be read/)
})

test('refuses system accounts, and does not guess when no RPC answers', async () => {
  mockWorld({ account: 'sysvar' })
  await assert.rejects(audit(), NotATreasuryError)
  mockWorld({ account: 'down' })
  const r = await audit()
  assert.equal(r.coverage, 'unavailable')
  assert.equal(r.overallVerdict, 'UNVERIFIED')
  assert.equal(r.totalUsd.value, null)
})

test('audits the vault index it was asked for', async () => {
  const urls = mockWorld({ balances: [held('USDC', USDC, 10)] })
  const r = await audit({ vaultIndex: 1 })
  assert.equal(r.wallet, vault(1))
  assert.ok(urls.some((u) => u.includes(vault(1) + '/balances')))
})

test('a revoked authority is reported as revoked, and a failed lookup as unavailable', async () => {
  mockWorld({})
  const ok = await auditSolanaToken({ mint: BONK, rpcUrl: 'https://rpc.test' })
  assert.deepEqual([ok.mintAuthority.value, ok.mintAuthority.status], ['revoked', 'grounded'])
  mockWorld({ account: 'down' })
  const down = await auditSolanaToken({ mint: BONK, rpcUrl: 'https://rpc.test' })
  assert.deepEqual([down.mintAuthority.value, down.mintAuthority.status], [null, 'unavailable'])
})

test('exit depth uses what the sale loses, not the price impact Jupiter reports', async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ outAmount: '248275000000', priceImpactPct: '-0.0008' }))) as typeof fetch
  const [d] = await simulateExitDepth({ mint: BONK, priceUsd: 1, decimals: 6, liquidityUsd: null, sizesUsd: [250_000] })
  assert.equal(d.priceImpactPct, 0.69)
})

const score = (holdings: any[], extra: object = {}) =>
  scoreTreasuryDeterministically({
    wallet: vault(0),
    holdings,
    realizedPnlUsd: null,
    unrealizedPnlUsd: null,
    mode: 'analyst_live',
    endpointsUsed: [],
    ...extra,
  })

test('concentration never exceeds 100%, and exit value names the source it came from', () => {
  const r = score([{ mint: SOL, symbol: 'SOL', balance: 0.1, valueUsd: 5.5149 }])
  assert.equal(r.topHoldingConcentrationPct.value, 100)
  assert.equal(r.realizableExitNavUsd.source, 'coingecko_spot')
  assert.equal(r.realizableExitNavUsd.status, 'partial')
})

test('a token that only calls itself USDC is not a stablecoin', () => {
  const r = score([{ mint: BONK, symbol: 'USDC', balance: 1, valueUsd: 100 }])
  assert.equal(r.stablecoinRatioPct.value, 0)
})

test('a treasury inside its policy has nothing to sell', () => {
  const r = score([
    { mint: USDC, symbol: 'USDC', balance: 65, valueUsd: 65 },
    { mint: SOL, symbol: 'SOL', balance: 1, balanceRaw: '1000000000', decimals: 9, valueUsd: 35 },
  ])
  assert.equal(r.overallVerdict, 'HEALTHY')
  assert.equal(r.rebalancePlan.recommendedTrimUsd, 0)
  assert.equal(rebalanceDirectiveFrom(r).trimRawUnits, null)
})
