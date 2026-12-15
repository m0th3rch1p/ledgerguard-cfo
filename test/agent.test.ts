import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import * as multisig from '@sqds/multisig'
import { Keypair, PublicKey, TransactionMessage, VersionedTransaction } from '@solana/web3.js'
import {
  type AgentDeps,
  type AgentEnv,
  memoryStore,
  parseAgentKeypair,
  type ProposalRecord,
  readIncidents,
  readProposals,
  readRuns,
  tick,
} from '../src/agent.ts'
import { scoreTreasuryDeterministically } from '../src/treasury-auditor.ts'
import worker from '../src/worker.ts'

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const SOL = 'So11111111111111111111111111111111111111112'
const MULTISIG = Keypair.generate().publicKey.toBase58()
const agent = Keypair.generate()
const agentKey = agent.publicKey.toBase58()
const KEYPAIR = JSON.stringify(Array.from(agent.secretKey))
const KEY = 'incident:' + MULTISIG + ':0'
const MINUTE = 60_000

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

/** One multisig on a pretend chain, with the agent's clock, storage and Telegram under test control. */
function world(over: { mask?: number; env?: AgentEnv } = {}) {
  const data: Record<string, string> = {}
  const w = {
    stableUsd: 0,
    solUsd: 100,
    gaps: [] as string[],
    mask: over.mask ?? 1,
    clock: Date.parse('2026-12-15T12:00:00Z'),
    chain: new Map<string, ProposalRecord>(),
    lastIndex: 7,
    swapOk: true,
    filingOk: true,
    lands: true,
    telegramUp: true,
    sendError: null as string | null,
    log: [] as string[],
    alerts: [] as string[],
    data,
    incident: () => (data[KEY] ? JSON.parse(data[KEY]) : null),
    set: (index: number, status: string) => w.chain.set(String(index), { status, creator: agentKey, vaultIndex: 0 }),
    tick: (dryRun = false, minutes = 10) => {
      w.clock += minutes * MINUTE
      return tick(env, { dryRun, store, trigger: 'cron', targets: [{ multisig: MULTISIG, label: 'Demo' }], now: () => w.clock, deps })
    },
  }
  const env: AgentEnv = { AGENT_KEYPAIR: KEYPAIR, TELEGRAM_BOT_TOKEN: 'bot-token-secret', TELEGRAM_CHAT_ID: '-100555777', ...over.env }
  const memory = memoryStore(data)
  const store = {
    get: memory.get,
    put: async (key: string, value: any) => {
      if (key === KEY) w.log.push('save ' + (value?.state ?? 'closed'))
      await memory.put(key, value)
    },
  }
  const squads = () => ({
    isSquadsMultisig: true,
    inputAddress: MULTISIG,
    multisigPda: MULTISIG,
    vaultPda: multisig.getVaultPda({ multisigPda: new PublicKey(MULTISIG), index: 0 })[0].toBase58(),
    vaultIndex: 0,
    threshold: 2,
    membersCount: 1,
    transactionIndex: String(w.lastIndex),
    staleTransactionIndex: '0',
    accountStatus: 'squads' as const,
    members: [{ key: agentKey, permissionMask: w.mask }],
  })
  const deps: Partial<AgentDeps> = {
    audit: async () =>
      scoreTreasuryDeterministically({
        wallet: MULTISIG,
        squads: squads(),
        holdings: [
          { mint: USDC, symbol: 'USDC', balance: w.stableUsd, valueUsd: w.stableUsd },
          { mint: SOL, symbol: 'SOL', balance: 1, balanceRaw: '1000000000', decimals: 9, valueUsd: w.solUsd },
        ],
        coverageGaps: w.gaps,
        realizedPnlUsd: null,
        unrealizedPnlUsd: null,
        mode: 'analyst_live',
        endpointsUsed: [],
      }),
    readMultisig: async () => squads(),
    readProposals: async (_m, indexes) => new Map(indexes.map((i) => [String(i), w.chain.get(String(i)) ?? null])),
    propose: async (p) => {
      assert.match(p.rebalanceDirective?.trimRawUnits ?? '', /^[1-9]\d*$/)
      const message = new TransactionMessage({
        payerKey: new PublicKey(p.proposerPubkey),
        recentBlockhash: PublicKey.default.toBase58(),
        instructions: [],
      }).compileToV0Message()
      return {
        proposalPayloadKind: 'atomic_jupiter_swap',
        blockedReason: null,
        transactionIndex: String(w.lastIndex + 1),
        squadsUiUrl: 'https://app.squads.so/squads/x/transactions/' + (w.lastIndex + 1),
        unsignedTransactionBase64: Buffer.from(new VersionedTransaction(message).serialize()).toString('base64'),
        innerSwapBase64: 'c3dhcA==',
        innerSimulation: { ok: true, error: null },
        createSimulation: w.filingOk ? { ok: true, error: null } : { ok: false, error: 'insufficient lamports' },
        jupiterSwapProbe: { estimatedOutUsdc: 60, minOutUsdc: 59 },
      } as any
    },
    simulate: async () => (w.swapOk ? { ok: true, error: null } : { ok: false, error: 'slippage' }),
    send: async (tx) => {
      w.log.push('send')
      assert.ok(tx.signatures[0].some((b) => b !== 0), 'the transaction must be signed')
      if (w.lands) w.set(++w.lastIndex, 'Active')
      if (w.sendError) throw new Error(w.sendError)
      return 'signature'
    },
    alert: async (text) => {
      if (w.telegramUp) w.alerts.push(text)
      return w.telegramUp
    },
    sleep: async () => {},
  }
  return w
}

const outcome = async (run: ReturnType<typeof tick>) => (await run).results[0].outcome
const sends = (w: ReturnType<typeof world>) => w.log.filter((l) => l === 'send').length

test('a treasury inside its policy is left alone', async () => {
  const w = world()
  Object.assign(w, { stableUsd: 65, solUsd: 35 })
  assert.equal(await outcome(w.tick()), 'policy_met')
  assert.deepEqual([w.log, w.alerts], [[], []])
})

test('files on the second sighting, saves before it sends, alerts once and never files twice', async () => {
  const w = world()
  assert.equal(await outcome(w.tick()), 'suspected')
  assert.deepEqual(w.alerts, [])
  assert.equal(await outcome(w.tick()), 'filed')
  assert.deepEqual(w.log.slice(0, 4), ['save suspected', 'save filing', 'send', 'save proposed'])
  assert.equal(w.alerts.length, 1)
  assert.match(w.alerts[0], /SOL is 100% of the treasury[\s\S]*Filed proposal #8: sell about \$61\.00 of SOL/)
  for (let i = 0; i < 3; i++) assert.equal(await outcome(w.tick()), 'waiting')
  assert.deepEqual([sends(w), w.alerts.length], [1, 1])
})

test('a blip that is gone by the next tick files and alerts nothing', async () => {
  const w = world()
  await w.tick()
  Object.assign(w, { stableUsd: 65, solUsd: 35 })
  assert.equal(await outcome(w.tick()), 'policy_met')
  assert.equal(w.incident(), null)
  assert.deepEqual([sends(w), w.alerts], [0, []])
})

test('an interrupted filing is adopted if it landed', async () => {
  const w = world()
  await w.tick()
  w.sendError = 'connection reset'
  assert.equal(await outcome(w.tick()), 'filing')
  assert.deepEqual(w.alerts, [])
  assert.equal(await outcome(w.tick()), 'waiting')
  assert.equal(w.incident().state, 'proposed')
  assert.match(w.alerts[0], /Filed proposal #8/)
  assert.equal(sends(w), 1)
})

test('a filing that never landed is sent again, but only once its blockhash has expired', async () => {
  const w = world()
  await w.tick()
  w.lands = false
  assert.equal(await outcome(w.tick()), 'filing')
  assert.equal(await outcome(w.tick(false, 1)), 'waiting')
  assert.equal(sends(w), 1)
  w.lands = true
  assert.equal(await outcome(w.tick()), 'filed')
  assert.equal(sends(w), 2)
})

test('finds its own open proposal on chain when its state is lost', async () => {
  const w = world()
  w.set(6, 'Active')
  await w.tick()
  assert.equal(await outcome(w.tick()), 'waiting')
  assert.equal(w.incident().proposal.transactionIndex, '6')
  assert.equal(sends(w), 0)
})

test('a rejection is respected for 24 hours', async () => {
  const w = world()
  await w.tick()
  await w.tick()
  w.set(8, 'Rejected')
  assert.equal(await outcome(w.tick()), 'cooldown')
  assert.equal(await outcome(w.tick(false, 23 * 60)), 'cooldown')
  assert.equal(sends(w), 1)
  assert.equal(await outcome(w.tick(false, 60)), 'filed')
  assert.equal(sends(w), 2)
})

test('warns once when the swap would fail, and replaces it without a cooldown once rejected', async () => {
  const w = world()
  await w.tick()
  await w.tick()
  w.swapOk = false
  await w.tick()
  await w.tick()
  assert.equal(w.alerts.filter((a) => /would fail/.test(a)).length, 1)
  w.swapOk = true
  w.set(8, 'Rejected')
  assert.equal(await outcome(w.tick()), 'reassessing')
  assert.equal(await outcome(w.tick()), 'filed')
})

test('after an execution it closes the incident, or files the next part', async () => {
  const done = world()
  await done.tick()
  await done.tick()
  done.set(8, 'Executed')
  Object.assign(done, { stableUsd: 61, solUsd: 39 })
  assert.equal(await outcome(done.tick()), 'policy_met')
  assert.match(done.alerts.join('\n'), /was executed[\s\S]*Back inside its policy/)
  const { open, closed } = await readIncidents(memoryStore(done.data), { WATCHLIST: JSON.stringify([{ multisig: MULTISIG }]) })
  assert.deepEqual([open.length, closed.length], [0, 1])

  const more = world()
  await more.tick()
  await more.tick()
  more.set(8, 'Executed')
  assert.equal(await outcome(more.tick()), 'reassessing')
  assert.equal(await outcome(more.tick()), 'filed')
  assert.equal(more.incident().proposal.transactionIndex, '9')
})

test('never acts on incomplete figures', async () => {
  const w = world()
  await w.tick()
  w.gaps = ['2 of 5 holdings were not returned']
  for (let i = 0; i < 3; i++) assert.equal(await outcome(w.tick()), 'unverified')
  assert.deepEqual([sends(w), w.alerts], [0, []])
})

test('without a key it alerts once and files nothing', async () => {
  const w = world({ env: { AGENT_KEYPAIR: '' } })
  for (let i = 0; i < 4; i++) await w.tick()
  assert.equal(w.alerts.length, 1)
  assert.match(w.alerts[0], /no agent key is configured/)
  assert.equal(sends(w), 0)
})

test('refuses to run with a key that can vote or execute', async () => {
  for (const mask of [3, 5, 7]) {
    const w = world({ mask })
    for (let i = 0; i < 3; i++) assert.equal(await outcome(w.tick()), 'refused')
    assert.equal(sends(w), 0)
    assert.equal(w.alerts.length, 1)
  }
})

test('does not send a filing that fails simulation', async () => {
  const w = world()
  w.filingOk = false
  await w.tick()
  assert.equal(await outcome(w.tick()), 'alerted')
  assert.match(w.alerts[0], /insufficient lamports/)
  assert.equal(sends(w), 0)
})

test('a dry run shows what it would do and changes nothing', async () => {
  const w = world()
  const run = await w.tick(true)
  assert.equal(run.results[0].outcome, 'would_file')
  assert.match(run.results[0].wouldAlert![0], /Filed proposal #8/)
  assert.deepEqual([w.log, w.alerts, w.data], [[], [], {}])
})

test('an undelivered alert is tried again', async () => {
  const w = world({ env: { AGENT_KEYPAIR: '' } })
  w.telegramUp = false
  for (let i = 0; i < 3; i++) await w.tick()
  assert.deepEqual([w.alerts.length, w.incident().notified], [0, []])
  w.telegramUp = true
  for (let i = 0; i < 2; i++) await w.tick()
  assert.equal(w.alerts.length, 1)
})

test('secrets never reach the run log, even inside an error', async () => {
  const env: AgentEnv = {
    AGENT_KEYPAIR: KEYPAIR,
    TELEGRAM_BOT_TOKEN: 'bot-token-secret',
    COINGECKO_PRO_API_KEY: 'cg-secret-key',
    SOLANA_RPC_URL: 'https://rpc.test/?api-key=rpc-secret',
  }
  const store = memoryStore()
  const audit = async () => {
    throw new Error(Object.values(env).join(' '))
  }
  await tick(env, { dryRun: false, store, trigger: 'cron', targets: [{ multisig: MULTISIG }], deps: { audit } })
  const stored = JSON.stringify(await readRuns(store))
  assert.match(stored, /redacted/)
  for (const secret of Object.values(env)) assert.ok(!stored.includes(secret!))
  const broken = '[1,2,3,4,5]'
  assert.throws(() => parseAgentKeypair(broken), (e: Error) => !e.message.includes('1,2'))
})

test('reads proposal status and creator from real Squads account data', async () => {
  const creator = Keypair.generate().publicKey
  const [proposal] = multisig.accounts.Proposal.fromArgs({
    multisig: new PublicKey(MULTISIG),
    transactionIndex: 3,
    status: { __kind: 'Approved', timestamp: 1 },
    bump: 1,
    approved: [],
    rejected: [],
    cancelled: [],
  } as any).serialize()
  const [transaction] = multisig.accounts.VaultTransaction.fromArgs({
    multisig: new PublicKey(MULTISIG),
    creator,
    index: 3,
    bump: 1,
    vaultIndex: 2,
    vaultBump: 1,
    ephemeralSignerBumps: new Uint8Array(),
    message: {
      numSigners: 1,
      numWritableSigners: 1,
      numWritableNonSigners: 0,
      accountKeys: [creator],
      instructions: [],
      addressTableLookups: [],
    },
  } as any).serialize()
  const account = (b: Buffer) => ({ data: [b.toString('base64'), 'base64'] })
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ result: { value: [account(proposal), account(transaction), null, null] } }))) as typeof fetch
  const found = await readProposals(MULTISIG, [3n, 4n], 'https://rpc.test')
  assert.deepEqual(found?.get('3'), { status: 'Approved', creator: creator.toBase58(), vaultIndex: 2 })
  assert.equal(found?.get('4'), null)

  globalThis.fetch = (async () => new Response('{}', { status: 503 })) as typeof fetch
  assert.equal(await readProposals(MULTISIG, [3n], 'https://rpc.test'), null)
})

test('the Worker runs without the STATE binding, and its agent endpoints are read-only', async () => {
  globalThis.fetch = (() => assert.fail('must not call out')) as typeof fetch
  await worker.scheduled({}, { AGENT_KEYPAIR: KEYPAIR })
  const get = async (path: string, env = {}, method = 'GET') =>
    worker.fetch(new Request('https://ledgerguard.test' + path, { method }), env)
  assert.deepEqual(await (await get('/api/agent/runs')).json(), { configured: false, runs: [] })
  assert.equal((await get('/api/agent/runs', {}, 'POST')).status, 404)

  const data: Record<string, string> = {}
  const STATE = { get: async (k: string) => data[k] ?? null, put: async (k: string, v: string) => void (data[k] = v) }
  await worker.scheduled({}, { STATE, WATCHLIST: 'not json', AGENT_KEYPAIR: KEYPAIR })
  const body = await (await get('/api/agent/runs', { STATE, AGENT_KEYPAIR: KEYPAIR })).text()
  assert.match(body, /WATCHLIST is not valid JSON/)
  assert.ok(body.includes(agentKey) && !body.includes(KEYPAIR))

  const html = await (await get('/')).text()
  for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(script)
})
