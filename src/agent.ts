import * as multisig from '@sqds/multisig'
import { Keypair, PublicKey, VersionedTransaction } from '@solana/web3.js'
import {
  auditSolanaTreasury,
  isSolanaPubkey,
  type PolicyBreach,
  rebalanceDirectiveFrom,
  type TreasuryPolicyGuardrails,
} from './treasury-auditor.ts'
import {
  buildUnsignedSquadsRebalanceAndMemo,
  type ResolvedSquadsInfo,
  resolveSquadsMultisigOrVault,
  rpcCandidatesFor,
  simulateUnsigned,
} from './squads-proposal.ts'

/**
 * The agent loop. Each tick audits every watched treasury, and moves at most one step per treasury:
 *
 *   breach seen -> seen again next tick -> file a Squads proposal -> follow it until people decide
 *
 * The agent key may only hold the Initiate permission, so it can file a proposal but never approve or
 * execute one. 'proposed' is only saved once the proposal has been read back from the chain.
 */

export interface AgentEnv {
  COINGECKO_PRO_API_KEY?: string
  JUPITER_API_KEY?: string
  SOLANA_RPC_URL?: string
  /** JSON array of WatchTarget */
  WATCHLIST?: string
  /** Secret. JSON array of 64 numbers, as written by solana-keygen. */
  AGENT_KEYPAIR?: string
  /** Secret */
  TELEGRAM_BOT_TOKEN?: string
  /** Secret */
  TELEGRAM_CHAT_ID?: string
}

export interface WatchTarget {
  multisig: string
  vaultIndex?: number
  label?: string
  policy?: Partial<TreasuryPolicyGuardrails>
}

export interface StateStore {
  get(key: string): Promise<any>
  put(key: string, value: unknown): Promise<void>
}

export interface FiledProposal {
  transactionIndex: string
  startedAt: string
  signature: string | null
  squadsUiUrl: string
  /** Null for a proposal found on chain whose details were not in our state. */
  sells: string | null
  innerSwapBase64: string | null
}

export interface Incident {
  multisig: string
  vaultIndex: number
  label: string
  state: 'suspected' | 'alerted' | 'filing' | 'proposed' | 'cooldown'
  openedAt: string
  breaches: PolicyBreach[]
  proposal: FiledProposal | null
  cooldownUntil: string | null
  /** Alerts already delivered, so each is sent once. */
  notified: string[]
}

export interface TargetResult {
  multisig: string
  vaultIndex: number
  label: string
  outcome: string
  detail: string
  coverage?: string
  totalUsd?: number | null
  stablecoinRatioPct?: number | null
  topHoldingPct?: number | null
  breaches?: PolicyBreach[]
  proposal?: Omit<FiledProposal, 'innerSwapBase64'> | null
  alertsSent: string[]
  /** Dry runs only: what a live run would have sent or filed. */
  wouldAlert?: string[]
  preview?: unknown
}

export interface AgentRun {
  startedAt: string
  finishedAt: string
  trigger: 'cron' | 'cli'
  dryRun: boolean
  mode: 'files_proposals' | 'alert_only'
  agent: string | null
  error?: string
  results: TargetResult[]
}

export interface ProposalRecord {
  status: string
  /** Both null when the transaction is not a vault transaction. */
  creator: string | null
  vaultIndex: number | null
}

export interface AgentDeps {
  audit: typeof auditSolanaTreasury
  propose: typeof buildUnsignedSquadsRebalanceAndMemo
  readMultisig: typeof resolveSquadsMultisigOrVault
  readProposals: typeof readProposals
  simulate: typeof simulateUnsigned
  send: typeof sendSigned
  alert: typeof sendTelegram
  sleep: (ms: number) => Promise<unknown>
}

const RUNS_KEY = 'runs'
const INCIDENTS_KEY = 'closed-incidents'
const RUNS_KEPT = 50
const INCIDENTS_KEPT = 20
const COOLDOWN_MS = 24 * 3_600_000
/** A blockhash lasts about 90 seconds, so after this a transaction that has not landed never will. */
const FILING_EXPIRY_MS = 3 * 60_000
/** How far back to look for a proposal of ours that is still open. */
const OPEN_PROPOSAL_SCAN = 5
const OPEN_STATUSES = ['Draft', 'Active', 'Approved']
const INITIATE_ONLY = 1

// ---- storage

export function kvStore(kv: {
  get(key: string): Promise<string | null>
  put(key: string, value: string): Promise<void>
}): StateStore {
  return {
    get: async (key) => {
      const raw = await kv.get(key)
      return raw === null ? null : JSON.parse(raw)
    },
    put: (key, value) => kv.put(key, JSON.stringify(value)),
  }
}

export function memoryStore(data: Record<string, string> = {}): StateStore {
  return kvStore({
    get: async (key) => data[key] ?? null,
    put: async (key, value) => {
      data[key] = value
    },
  })
}

const incidentKey = (t: { multisig: string; vaultIndex?: number }) => 'incident:' + t.multisig + ':' + (t.vaultIndex ?? 0)

/** What the public endpoints return. */
export async function readRuns(store: StateStore): Promise<AgentRun[]> {
  return (await store.get(RUNS_KEY)) ?? []
}

export async function readIncidents(store: StateStore, env: AgentEnv) {
  const open = await Promise.all(parseWatchlist(env.WATCHLIST).map((t) => store.get(incidentKey(t))))
  return { open: open.filter(Boolean).map(publicIncident), closed: (await store.get(INCIDENTS_KEY)) ?? [] }
}

function publicProposal(p: FiledProposal | null) {
  if (!p) return null
  const { innerSwapBase64: _omitted, ...rest } = p
  return rest
}

function publicIncident(i: Incident) {
  return { ...i, proposal: publicProposal(i.proposal) }
}

// ---- configuration

export function parseWatchlist(raw: string | undefined): WatchTarget[] {
  let list: unknown
  try {
    list = JSON.parse((raw ?? '').trim() || '[]')
  } catch {
    throw new Error('WATCHLIST is not valid JSON')
  }
  if (!Array.isArray(list)) throw new Error('WATCHLIST must be a JSON array')
  for (const t of list) {
    if (!isSolanaPubkey(String(t?.multisig ?? ''))) throw new Error('WATCHLIST has an entry without a valid multisig address')
  }
  return list as WatchTarget[]
}

/** Never includes any part of the value in its error. */
export function parseAgentKeypair(raw: string | undefined): Keypair | null {
  if (!raw?.trim()) return null
  try {
    const bytes = JSON.parse(raw)
    if (Array.isArray(bytes) && bytes.length === 64) return Keypair.fromSecretKey(Uint8Array.from(bytes))
  } catch {
    // fall through to the same message
  }
  throw new Error('AGENT_KEYPAIR is not a valid keypair. Use the JSON array that solana-keygen writes')
}

/** Removes secret values from every string in a value before it is stored, logged or sent. */
function redactor(env: AgentEnv) {
  const secrets = [
    env.AGENT_KEYPAIR,
    env.TELEGRAM_BOT_TOKEN,
    env.TELEGRAM_CHAT_ID,
    env.COINGECKO_PRO_API_KEY,
    env.JUPITER_API_KEY,
    env.SOLANA_RPC_URL,
  ].filter((s): s is string => typeof s === 'string' && s.trim().length >= 6)
  const clean = (s: string) => secrets.reduce((out, secret) => out.split(secret.trim()).join('[redacted]'), s)
  return <T>(value: T): T => JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === 'string' ? clean(v) : v)))
}

/** Why this key must not file here, or null when it holds Initiate and nothing else. */
export function filingRefusal(info: ResolvedSquadsInfo, agent: string): { excess: boolean; reason: string } | null {
  const mask = info.members?.find((m) => m.key === agent)?.permissionMask ?? 0
  if (mask === INITIATE_ONLY) return null
  return mask > INITIATE_ONLY
    ? {
        excess: true,
        reason: 'the agent key can vote or execute on this multisig. Give it the Initiate permission only',
      }
    : { excess: false, reason: 'the agent key ' + agent + ' is not a member of this multisig with the Initiate permission' }
}

// ---- chain and Telegram

/** Reads proposals by index. Null means no RPC answered. A missing proposal is null inside the map. */
export async function readProposals(
  multisigAddress: string,
  indexes: bigint[],
  rpcUrl: string,
): Promise<Map<string, ProposalRecord | null> | null> {
  const multisigPda = new PublicKey(multisigAddress)
  const keys = indexes.flatMap((index) => [
    multisig.getProposalPda({ multisigPda, transactionIndex: index })[0].toBase58(),
    multisig.getTransactionPda({ multisigPda, index })[0].toBase58(),
  ])
  for (const url of rpcCandidatesFor(rpcUrl)) {
    const res = await rpc(url, 'getMultipleAccounts', [keys, { encoding: 'base64', commitment: 'confirmed' }])
    const accounts = res?.result?.value
    if (!Array.isArray(accounts) || accounts.length !== keys.length) continue
    const bytes = accounts.map((a: any) => (a ? Buffer.from(a.data[0], 'base64') : null))
    return new Map(
      indexes.map((index, i) => {
        const [proposal, transaction] = [bytes[i * 2], bytes[i * 2 + 1]]
        if (!proposal) return [String(index), null]
        const isVaultTx = transaction
          ?.subarray(0, 8)
          .equals(Buffer.from(multisig.generated.vaultTransactionDiscriminator as number[]))
        const vaultTx = transaction && isVaultTx ? multisig.accounts.VaultTransaction.deserialize(transaction)[0] : null
        return [
          String(index),
          {
            status: multisig.accounts.Proposal.deserialize(proposal)[0].status.__kind,
            creator: vaultTx?.creator.toBase58() ?? null,
            vaultIndex: vaultTx?.vaultIndex ?? null,
          },
        ]
      }),
    )
  }
  return null
}

async function rpc(url: string, method: string, params: unknown[]): Promise<any> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(10_000),
    })
    return await res.json()
  } catch {
    return null
  }
}

/** Sends one signed transaction and returns its signature. Resending the same bytes is harmless. */
export async function sendSigned(tx: VersionedTransaction, rpcUrl: string): Promise<string> {
  const encoded = Buffer.from(tx.serialize()).toString('base64')
  let error = 'no RPC accepted the transaction'
  for (const url of rpcCandidatesFor(rpcUrl)) {
    const res = await rpc(url, 'sendTransaction', [encoded, { encoding: 'base64', preflightCommitment: 'confirmed' }])
    if (typeof res?.result === 'string') return res.result
    if (res?.error?.message) error = String(res.error.message)
  }
  throw new Error(error)
}

/** True only when Telegram confirms the message. */
export async function sendTelegram(text: string, env: AgentEnv): Promise<boolean> {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return false
  try {
    const res = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN.trim() + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_CHAT_ID.trim(),
        text,
        link_preview_options: { is_disabled: true },
      }),
      signal: AbortSignal.timeout(10_000),
    })
    return res.ok
  } catch {
    return false // the error would contain the URL, and so the bot token
  }
}

// ---- the loop

export async function tick(
  env: AgentEnv,
  options: {
    dryRun: boolean
    store: StateStore
    trigger: 'cron' | 'cli'
    /** Defaults to WATCHLIST */
    targets?: WatchTarget[]
    now?: () => number
    deps?: Partial<AgentDeps>
  },
): Promise<AgentRun> {
  const { dryRun, trigger } = options
  const now = options.now ?? Date.now
  const redact = redactor(env)
  const deps: AgentDeps = {
    audit: auditSolanaTreasury,
    propose: buildUnsignedSquadsRebalanceAndMemo,
    readMultisig: resolveSquadsMultisigOrVault,
    readProposals,
    simulate: simulateUnsigned,
    send: sendSigned,
    alert: sendTelegram,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    ...options.deps,
  }
  // A dry run can read state but never change it.
  const store: StateStore = {
    get: (key) => options.store.get(key),
    put: async (key, value) => {
      if (!dryRun) await options.store.put(key, redact(value))
    },
  }
  const run: AgentRun = {
    startedAt: new Date(now()).toISOString(),
    finishedAt: '',
    trigger,
    dryRun,
    mode: 'alert_only',
    agent: null,
    results: [],
  }

  try {
    const keypair = parseAgentKeypair(env.AGENT_KEYPAIR)
    if (keypair) {
      run.mode = 'files_proposals'
      run.agent = keypair.publicKey.toBase58()
    }
    for (const target of options.targets ?? parseWatchlist(env.WATCHLIST)) {
      const result: TargetResult = {
        multisig: target.multisig,
        vaultIndex: target.vaultIndex ?? 0,
        label: target.label ?? target.multisig.slice(0, 4) + '…' + target.multisig.slice(-4),
        outcome: 'error',
        detail: '',
        alertsSent: [],
        ...(dryRun ? { wouldAlert: [] } : {}),
      }
      try {
        await runTarget({ env, target, result, keypair, dryRun, store, now, deps, redact })
      } catch (err) {
        result.outcome = 'error'
        result.detail = err instanceof Error ? err.message : String(err)
      }
      run.results.push(result)
    }
  } catch (err) {
    run.error = err instanceof Error ? err.message : String(err)
  }

  run.finishedAt = new Date(now()).toISOString()
  if (!dryRun) await store.put(RUNS_KEY, [run, ...(await readRuns(store))].slice(0, RUNS_KEPT))
  return redact(run)
}

async function runTarget(ctx: {
  env: AgentEnv
  target: WatchTarget
  result: TargetResult
  keypair: Keypair | null
  dryRun: boolean
  store: StateStore
  now: () => number
  deps: AgentDeps
  redact: <T>(value: T) => T
}): Promise<void> {
  const { env, target, result, keypair, dryRun, store, now, deps } = ctx
  const rpcUrl = env.SOLANA_RPC_URL || 'https://solana-rpc.publicnode.com'
  const vaultIndex = result.vaultIndex
  const agent = keypair?.publicKey.toBase58() ?? null
  const key = incidentKey(target)
  let incident: Incident | null = await store.get(key)
  let saved = JSON.stringify(incident)

  const save = async () => {
    const current = JSON.stringify(incident)
    if (current === saved) return
    await store.put(key, incident)
    saved = current
  }
  const finish = async (outcome: string, detail: string) => {
    result.outcome = outcome
    result.detail = detail
    result.proposal = publicProposal(incident?.proposal ?? null)
    await save()
  }
  const alertOnce = async (tag: string, lines: string[]) => {
    if (incident?.notified.includes(tag)) return
    const text = ctx.redact(['LedgerGuard: ' + result.label, ...lines].join('\n'))
    if (dryRun) {
      result.wouldAlert?.push(text)
      return
    }
    // Only a delivered alert counts, so a failed one is tried again next tick.
    if (await deps.alert(text, env)) {
      result.alertsSent.push(tag)
      incident?.notified.push(tag)
    }
  }
  const open = (state: Incident['state'], breaches: PolicyBreach[]): Incident => ({
    multisig: target.multisig,
    vaultIndex,
    label: result.label,
    state,
    openedAt: new Date(now()).toISOString(),
    breaches,
    proposal: null,
    cooldownUntil: null,
    notified: [],
  })
  const announceFiled = async (p: FiledProposal) =>
    alertOnce('filed:' + p.transactionIndex, [
      ...(incident?.breaches ?? []).map((b) => b.detail),
      'Filed proposal #' + p.transactionIndex + (p.sells ? ': ' + p.sells : ''),
      'Nothing is sold unless the members approve and execute it: ' + p.squadsUiUrl,
    ])
  const readOne = async (index: string) => {
    const found = await deps.readProposals(target.multisig, [BigInt(index)], rpcUrl)
    return found === null ? 'unreadable' : (found.get(index) ?? null)
  }

  // 1. Was the last filing interrupted before we saw it on chain?
  if (incident?.state === 'filing' && incident.proposal) {
    const p: FiledProposal = incident.proposal
    const record = await readOne(p.transactionIndex)
    if (record === 'unreadable') return finish('waiting', 'No RPC could say whether proposal #' + p.transactionIndex + ' was filed')
    if (record && agent && record.creator === agent) {
      incident.state = 'proposed'
      await save()
      await announceFiled(p)
    } else if (now() - Date.parse(p.startedAt) < FILING_EXPIRY_MS) {
      return finish('waiting', 'Proposal #' + p.transactionIndex + ' was sent and is not on chain yet')
    } else {
      incident.state = 'alerted'
      incident.proposal = null
    }
  }

  const audit = await deps.audit({
    wallet: target.multisig,
    vaultIndex,
    proKey: env.COINGECKO_PRO_API_KEY,
    jupiterApiKey: env.JUPITER_API_KEY,
    rpcUrl,
    policy: target.policy,
  })
  result.coverage = audit.coverage
  result.totalUsd = audit.totalUsd.value
  result.stablecoinRatioPct = audit.stablecoinRatioPct.value
  result.topHoldingPct = audit.topHoldingConcentrationPct.value
  result.breaches = audit.policyBreaches
  const policyMet = audit.coverage === 'complete' && audit.policyBreaches.length === 0

  // 2. A key that could approve or execute breaks the safety model, so do nothing with it.
  if (agent) {
    const refusal = filingRefusal(audit.squads, agent)
    if (refusal?.excess) {
      incident ??= open('suspected', audit.policyBreaches)
      await alertOnce('excess-permission', ['Refusing to run: ' + refusal.reason + '.'])
      return finish('refused', 'Refusing to run: ' + refusal.reason)
    }
  }

  // 3. Follow a proposal that is already on chain.
  if (incident?.state === 'proposed' && incident.proposal) {
    const p: FiledProposal = incident.proposal
    const name = 'Proposal #' + p.transactionIndex
    const record = await readOne(p.transactionIndex)
    if (record === 'unreadable') return finish('waiting', 'No RPC could read ' + name)

    const stale =
      BigInt(p.transactionIndex) <= BigInt(audit.squads.staleTransactionIndex ?? '0') &&
      (record?.status === 'Active' || record?.status === 'Draft')
    if (record && !stale && (OPEN_STATUSES.includes(record.status) || record.status === 'Executing')) {
      if (policyMet) {
        await alertOnce('cleared:' + p.transactionIndex, [
          'The treasury is back inside its policy, so proposal #' + p.transactionIndex + ' is no longer needed.',
          'You can reject it: ' + p.squadsUiUrl,
        ])
        return finish('waiting', name + ' is open, but the treasury is back inside its policy')
      }
      const sim = p.innerSwapBase64 ? await deps.simulate(p.innerSwapBase64, rpcUrl) : null
      if (sim && !sim.ok) {
        await alertOnce('would-fail:' + p.transactionIndex, [
          'Proposal #' + p.transactionIndex + ' would fail if it were executed now, most likely because the price moved.',
          'Reject it and a fresh one will be filed: ' + p.squadsUiUrl,
        ])
        return finish('waiting', name + ' is ' + record.status + ', but its swap would fail now: ' + sim.error)
      }
      return finish('waiting', name + ' is ' + record.status + ' and waiting for the members')
    }

    const refused = record?.status === 'Rejected' || record?.status === 'Cancelled'
    const askedForNew = incident.notified.includes('would-fail:' + p.transactionIndex)
    if (refused && !askedForNew && !policyMet) {
      incident.state = 'cooldown'
      incident.cooldownUntil = new Date(now() + COOLDOWN_MS).toISOString()
      await alertOnce('declined:' + p.transactionIndex, [
        name + ' was ' + record!.status.toLowerCase() + '. Nothing new will be filed before ' + incident.cooldownUntil + '.',
      ])
      return finish('cooldown', name + ' was ' + record!.status.toLowerCase())
    }
    if (record?.status === 'Executed') await alertOnce('executed:' + p.transactionIndex, [name + ' was executed.'])
    // Executed, replaced, stale or closed. If the breach is still there, this audit is its first sighting.
    incident.proposal = null
    incident.state = policyMet ? 'alerted' : 'suspected'
    if (!policyMet) {
      incident.breaches = audit.coverage === 'complete' ? audit.policyBreaches : incident.breaches
      const why = stale ? 'went stale' : record ? 'was ' + record.status.toLowerCase() : 'is closed'
      return finish('reassessing', name + ' ' + why + '. A further proposal is filed next tick if the breach remains')
    }
  }

  // 4. Act only on complete figures.
  if (audit.coverage !== 'complete') {
    return finish('unverified', 'No action on incomplete figures: ' + audit.coverageGaps.join('; '))
  }
  if (policyMet) {
    if (incident) {
      if (incident.breaches.length > 0 && (incident.state !== 'suspected' || incident.notified.length > 0)) {
        await alertOnce('resolved', ['Back inside its policy.'])
        const closed = { ...publicIncident(incident), closedAt: new Date(now()).toISOString() }
        await store.put(INCIDENTS_KEY, [closed, ...((await store.get(INCIDENTS_KEY)) ?? [])].slice(0, INCIDENTS_KEPT))
      }
      incident = null
    }
    return finish('policy_met', (audit.totalUsd.value ?? 0) > 0 ? 'Inside its policy' : 'The vault is empty')
  }

  if (incident?.state === 'cooldown' && now() < Date.parse(incident.cooldownUntil ?? '')) {
    return finish('cooldown', 'The members declined the last proposal. Waiting until ' + incident.cooldownUntil)
  }
  if (!incident && !dryRun) {
    incident = open('suspected', audit.policyBreaches)
    return finish('suspected', 'Outside its policy. Confirming on the next tick before acting')
  }

  // 5. Seen on two ticks: file a proposal, or say why not.
  incident ??= open('suspected', audit.policyBreaches)
  incident.state = 'alerted'
  incident.cooldownUntil = null
  incident.breaches = audit.policyBreaches
  const plan = audit.rebalancePlan
  const sells =
    'sell about $' + plan.tranchePlan.tranche1Usd.toFixed(2) + ' of ' + (plan.primaryTrimSymbol ?? 'the largest holding') +
    ' for USDC' + (plan.tranchePlan.requiredTranches > 1 ? ' (part 1 of ' + plan.tranchePlan.requiredTranches + ')' : '')
  const alertOnly = async (reason: string) => {
    await alertOnce('breach', [...audit.policyBreaches.map((b) => b.detail), 'Suggested: ' + sells + '.', 'No proposal filed: ' + reason + '.'])
    return finish(dryRun ? 'would_alert' : 'alerted', 'No proposal filed: ' + reason)
  }

  const live = await deps.readMultisig({ address: target.multisig, vaultIndex, rpcUrl, fresh: true })
  if (live.accountStatus === 'unreadable') return alertOnly('no RPC could read the multisig')
  if (!live.isSquadsMultisig) return alertOnly('this address is not a Squads multisig')
  const refusal = agent ? filingRefusal(live, agent) : null
  if (!dryRun && (!keypair || !agent)) return alertOnly('no agent key is configured')
  if (refusal) return alertOnly(refusal.reason)

  // Our own state can be lost or belong to another runner. The chain says whether a proposal is already open.
  const last = BigInt(live.transactionIndex ?? '0')
  if (agent && last > 0n) {
    const indexes: bigint[] = []
    for (let i = last; i > 0n && indexes.length < OPEN_PROPOSAL_SCAN; i--) indexes.push(i)
    const recent = await deps.readProposals(target.multisig, indexes, rpcUrl)
    if (!recent) return finish('waiting', 'No RPC could list the open proposals, so none was filed')
    const ours = indexes.find((i) => {
      const r = recent.get(String(i))
      return (
        r?.creator === agent &&
        r.vaultIndex === vaultIndex &&
        OPEN_STATUSES.includes(r.status) &&
        i > BigInt(live.staleTransactionIndex ?? '0')
      )
    })
    if (ours !== undefined) {
      incident.state = 'proposed'
      incident.proposal = {
        transactionIndex: String(ours),
        startedAt: new Date(now()).toISOString(),
        signature: null,
        squadsUiUrl:
          'https://app.squads.so/squads/' + live.vaultPda + '/transactions/' +
          multisig.getTransactionPda({ multisigPda: new PublicKey(target.multisig), index: ours })[0].toBase58(),
        sells: null,
        innerSwapBase64: null,
      }
      return finish('waiting', 'Proposal #' + ours + ' from this agent is already open')
    }
  }

  const proposer = agent ?? live.members?.find((m) => (m.permissionMask & 1) === 1)?.key
  if (!proposer) return alertOnly('no member can file proposals')
  const built = await deps.propose({
    multisigPda: target.multisig,
    proposerPubkey: proposer,
    vaultIndex,
    canonicalMemoJson: audit.memoDigest,
    compactMemoPipe: audit.memoCompactPipe,
    rebalanceDirective: rebalanceDirectiveFrom(audit),
    rpcUrl,
    jupiterApiKey: env.JUPITER_API_KEY,
  })
  if (dryRun) {
    result.preview = {
      proposer,
      proposerIsStandIn: !agent,
      sells,
      kind: built.proposalPayloadKind,
      blockedReason: built.blockedReason,
      transactionIndex: built.transactionIndex,
      estimatedOutUsdc: built.jupiterSwapProbe.estimatedOutUsdc,
      minOutUsdc: built.jupiterSwapProbe.minOutUsdc,
      swapSimulation: built.innerSimulation,
      filingSimulation: built.createSimulation,
      serializedBytes: built.serializedBytes,
      unsignedTransactionBase64: built.unsignedTransactionBase64,
    }
  }
  if (built.proposalPayloadKind !== 'atomic_jupiter_swap' || !built.unsignedTransactionBase64) {
    return alertOnly(built.blockedReason ?? 'no executable swap could be built')
  }
  if (!built.createSimulation?.ok) {
    return alertOnly('filing it would fail: ' + (built.createSimulation?.error ?? 'no RPC could simulate it'))
  }
  const filed: FiledProposal = {
    transactionIndex: built.transactionIndex,
    startedAt: new Date(now()).toISOString(),
    signature: null,
    squadsUiUrl: built.squadsUiUrl,
    sells,
    innerSwapBase64: built.innerSwapBase64,
  }
  if (dryRun || !keypair) {
    await announceFiled(filed)
    return finish('would_file', 'Would file proposal #' + filed.transactionIndex + ': ' + sells)
  }

  // Saved before sending, so a crash from here on is settled by reading this index next tick.
  incident.state = 'filing'
  incident.proposal = filed
  await save()

  const tx = VersionedTransaction.deserialize(Buffer.from(built.unsignedTransactionBase64, 'base64'))
  tx.sign([keypair])
  try {
    filed.signature = await deps.send(tx, rpcUrl)
  } catch (err) {
    // It may still have landed, so the state stays 'filing'.
    return finish('filing', 'Sending failed: ' + (err instanceof Error ? err.message : String(err)))
  }
  for (let i = 0; i < 6; i++) {
    await deps.sleep(3000)
    const record = await readOne(filed.transactionIndex)
    if (record === 'unreadable' || record?.creator !== agent) continue
    incident.state = 'proposed'
    await save()
    await announceFiled(filed)
    return finish('filed', 'Filed proposal #' + filed.transactionIndex + ': ' + sells)
  }
  return finish('filing', 'Proposal #' + filed.transactionIndex + ' was sent but is not confirmed yet')
}
