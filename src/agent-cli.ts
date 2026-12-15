#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { kvStore, tick, type WatchTarget } from './agent.ts'
import { isSolanaPubkey } from './treasury-auditor.ts'

const USAGE = `Usage: npm run agent -- --once [--dry-run] [--wallet <multisig>] [--vault-index 0] [--policy '{"targetStablePct":30}'] [--state .agent-state.json]

Runs one tick of the agent loop. Without --wallet it uses the WATCHLIST environment variable.
--dry-run audits and builds the proposal, but signs, sends, alerts and saves nothing.`

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

/** A JSON file with the same interface as the Worker's KV namespace. */
function fileStore(path: string) {
  const read = (): Record<string, string> => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {})
  return kvStore({
    get: async (key) => read()[key] ?? null,
    put: async (key, value) => writeFileSync(path, JSON.stringify({ ...read(), [key]: value }, null, 2)),
  })
}

try {
  const { values } = parseArgs({
    options: {
      once: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      wallet: { type: 'string' },
      'vault-index': { type: 'string' },
      policy: { type: 'string' },
      state: { type: 'string' },
    },
  })
  if (!values.once) fail('Only --once is supported here. The Worker cron trigger is what repeats it.\n\n' + USAGE)

  let targets: WatchTarget[] | undefined
  if (values.wallet) {
    if (!isSolanaPubkey(values.wallet)) fail('Error: --wallet must be a Solana address')
    const vaultIndex = Number(values['vault-index'] ?? 0)
    if (!Number.isInteger(vaultIndex) || vaultIndex < 0 || vaultIndex > 255) fail('Error: --vault-index must be 0 to 255')
    targets = [{ multisig: values.wallet, vaultIndex, policy: values.policy ? JSON.parse(values.policy) : undefined }]
  } else if (!process.env.WATCHLIST) {
    fail('Nothing to watch: pass --wallet or set WATCHLIST.\n\n' + USAGE)
  }

  const run = await tick(process.env, {
    dryRun: values['dry-run'] ?? false,
    trigger: 'cli',
    store: fileStore(values.state ?? '.agent-state.json'),
    targets,
  })
  console.log(JSON.stringify(run, null, 2))
  if (run.error || run.results.some((r) => r.outcome === 'error')) process.exitCode = 1
} catch (err) {
  fail('Error: ' + (err instanceof Error ? err.message : String(err)))
}
