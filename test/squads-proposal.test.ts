import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import * as multisig from '@sqds/multisig'
import { Keypair, PublicKey, TransactionMessage, VersionedTransaction } from '@solana/web3.js'
import { buildUnsignedSquadsRebalanceAndMemo, SQUADS_V4_PROGRAM_ID } from '../src/squads-proposal.ts'

const { Permission, Permissions } = multisig.types
const SOL_MINT = 'So11111111111111111111111111111111111111112'
const multisigPda = Keypair.generate().publicKey
const [vaultPda] = multisig.getVaultPda({ multisigPda, index: 0 })
const agent = Keypair.generate().publicKey // Initiate only, as the agent key should be
const voter = Keypair.generate().publicKey // Vote only
const marketMaker = Keypair.generate().publicKey
const swapProgram = Keypair.generate().publicKey

const [multisigData] = multisig.accounts.Multisig.fromArgs({
  createKey: Keypair.generate().publicKey,
  configAuthority: PublicKey.default,
  threshold: 2,
  timeLock: 0,
  transactionIndex: 7,
  staleTransactionIndex: 0,
  rentCollector: null,
  bump: 255,
  members: [
    { key: agent, permissions: Permissions.fromPermissions([Permission.Initiate]) },
    { key: voter, permissions: Permissions.fromPermissions([Permission.Vote]) },
  ],
} as any).serialize()

interface MockOptions {
  extraSigner?: boolean
  outAmount?: string
  build?: unknown
  simulations?: Array<{ err: unknown; logs?: string[] } | null>
}

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

function mockNetwork(opts: MockOptions = {}) {
  const calls: string[] = []
  const simulations = [...(opts.simulations ?? [])]
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input)
    calls.push(url)
    if (url.startsWith('https://api.jup.ag/')) {
      if (opts.build) return reply(opts.build)
      const accounts = [{ pubkey: vaultPda.toBase58(), isSigner: true, isWritable: true }]
      if (opts.extraSigner) accounts.push({ pubkey: marketMaker.toBase58(), isSigner: true, isWritable: false })
      return reply({
        setupInstructions: [],
        swapInstruction: { programId: swapProgram.toBase58(), accounts, data: Buffer.from([1, 2, 3]).toString('base64') },
        cleanupInstruction: null,
        otherInstructions: [],
        outAmount: opts.outAmount ?? '99500000',
        otherAmountThreshold: '98000000',
        routePlan: [{ swapInfo: { label: 'Whirlpool' } }],
        addressesByLookupTableAddress: {},
      })
    }
    const { method } = JSON.parse(init.body)
    if (method === 'getAccountInfo') {
      return reply({
        result: { value: { owner: SQUADS_V4_PROGRAM_ID.toBase58(), data: [multisigData.toString('base64'), 'base64'] } },
      })
    }
    if (method === 'getLatestBlockhash') {
      return reply({ result: { value: { blockhash: Keypair.generate().publicKey.toBase58() } } })
    }
    if (method === 'simulateTransaction') {
      const next = simulations.length > 0 ? simulations.shift() : { err: null }
      return next === null ? reply({}, 503) : reply({ result: { value: next } })
    }
    throw new Error('unexpected request: ' + url + ' ' + method)
  }) as typeof fetch
  return calls
}

const propose = (overrides: Record<string, unknown> = {}) =>
  buildUnsignedSquadsRebalanceAndMemo({
    multisigPda: multisigPda.toBase58(),
    proposerPubkey: agent.toBase58(),
    canonicalMemoJson: '{"v":"lg-v1"}',
    rebalanceDirective: {
      primaryTrimMint: SOL_MINT,
      primaryTrimSymbol: 'SOL',
      recommendedTrimUsd: 100,
      usdcDeficitUsd: 100,
      nominalNavUsd: 400,
      realizableExitNavUsd: 398,
      trimRawUnits: '1800000000',
      maxPriceShortfallBps: 300,
    },
    ...overrides,
  })

function assertBlocked(p: Awaited<ReturnType<typeof propose>>, reason: RegExp) {
  assert.equal(p.proposalPayloadKind, 'none')
  assert.equal(p.unsignedTransactionBase64, null)
  assert.match(p.blockedReason ?? '', reason)
}

test('an Initiate-only agent gets a swap proposal that needs no signature but the vault', async () => {
  const calls = mockNetwork()
  const p = await propose()
  assert.equal(p.proposalPayloadKind, 'atomic_jupiter_swap')
  assert.equal(p.blockedReason, null)
  assert.equal(p.transactionIndex, '8')
  assert.equal(p.innerSimulation?.ok, true)
  assert.equal(p.jupiterSwapProbe.minOutUsdc, 98)

  const outer = VersionedTransaction.deserialize(Buffer.from(p.unsignedTransactionBase64!, 'base64'))
  assert.equal(outer.message.header.numRequiredSignatures, 1)
  assert.equal(outer.message.staticAccountKeys[0].toBase58(), agent.toBase58())

  const [create] = TransactionMessage.decompile(outer.message).instructions
  const [{ args }] = multisig.generated.vaultTransactionCreateStruct.deserialize(create.data)
  const [inner] = multisig.types.transactionMessageBeet.deserialize(Buffer.from(args.transactionMessage))
  assert.equal(inner.numSigners, 1)
  assert.equal(inner.accountKeys[0].toBase58(), vaultPda.toBase58())

  const build = new URL(calls.find((u) => u.includes('/swap/v2/build'))!)
  assert.match(build.searchParams.get('dexes') ?? '', /Whirlpool/)
  assert.equal(build.searchParams.get('taker'), vaultPda.toBase58())
  assert.ok(!calls.some((u) => u.includes('/swap/v2/order')))
})

test('refuses a route that needs a market maker signature', async () => {
  mockNetwork({ extraSigner: true })
  assertBlocked(await propose(), new RegExp('route_needs_extra_signer: ' + marketMaker.toBase58()))
})

test('refuses a proposer who is not a member, or has no Initiate permission', async () => {
  const calls = mockNetwork()
  assertBlocked(await propose({ proposerPubkey: Keypair.generate().publicKey.toBase58() }), /proposer_not_allowed/)
  assertBlocked(await propose({ proposerPubkey: voter.toBase58() }), /proposer_not_allowed/)
  assert.ok(!calls.some((u) => u.includes('api.jup.ag')))
})

test('refuses when the swap fails simulation, or when no RPC can simulate it', async () => {
  const failed = { err: { InstructionError: [0, { Custom: 6001 }] }, logs: ['Error Message: Slippage tolerance exceeded.'] }
  mockNetwork({ simulations: [failed, failed] })
  assertBlocked(await propose(), /swap_simulation_failed: .*Slippage tolerance exceeded/)
  mockNetwork({ simulations: Array(12).fill(null) })
  assertBlocked(await propose(), /swap_simulation_unavailable/)
})

test('refuses a quote too far below the CoinGecko value, and says so when there is no route', async () => {
  mockNetwork({ outAmount: '90000000' })
  assertBlocked(await propose(), /quote_below_spot: .*1000 bps below/)
  mockNetwork({ build: { error: 'No routes found' } })
  assertBlocked(await propose(), /no_executable_route: No routes found/)
})

test('a failed filing simulation is reported without hiding the proposal', async () => {
  mockNetwork({ simulations: [{ err: null }, { err: { InstructionError: [0, { Custom: 1 }] }, logs: ['Transfer: insufficient lamports 645240, need 1537275'] }] })
  const p = await propose()
  assert.equal(p.proposalPayloadKind, 'atomic_jupiter_swap')
  assert.match(p.createSimulation?.error ?? '', /insufficient lamports/)
})

test('devnet proposals are labelled as a memo that moves no funds', async () => {
  const calls = mockNetwork()
  const p = await propose({ rpcUrl: 'https://api.devnet.solana.com' })
  assert.equal(p.proposalPayloadKind, 'governance_memo_only')
  assert.equal(p.jupiterSwapProbe.reason, 'jupiter_has_no_devnet')
  assert.ok(calls.every((u) => u.includes('devnet')))
})
