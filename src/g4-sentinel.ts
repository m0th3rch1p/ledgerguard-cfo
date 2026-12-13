#!/usr/bin/env node
/**
 * LedgerGuard CFO — CoinGecko Analyst OnchainNewToken (G4) WebSocket Sentinel & Bounded MCP Sampler
 * Connects to wss://stream.coingecko.com/v1 using CoinGecko's double-serialized JSON protocol
 * to monitor Solana launchpad_new, launchpad_graduated, and dex_new events (0.1 credit/msg),
 * with a structured snapshot fallback via CoinGecko /onchain/networks/solana/new_pools when
 * called in bounded serverless MCP mode.
 */

export interface G4NewTokenEvent {
  c: 'G4'
  ty: 'launchpad_new' | 'launchpad_graduated' | 'dex_new'
  n: string
  ta: string
  tn: string
  tsy: string
  pa: string | null
  fpa: string | null
  t: number
}

export interface SampledNewToken {
  event: string
  network: string
  symbol: string
  name: string
  mint: string
  pool: string | null
  graduatedFrom: string | null
  timestamp: string
  source: string
}

export function buildG4SubscribeFrames(networks: string[] = ['solana']) {
  const identifier = JSON.stringify({ channel: 'OnchainNewToken' })
  return {
    subscribe: JSON.stringify({ command: 'subscribe', identifier }),
    setFilter: JSON.stringify({
      command: 'message',
      identifier,
      data: JSON.stringify({
        network_ids: networks,
        event_types: ['launchpad_new', 'launchpad_graduated', 'dex_new'],
        action: 'set_filter',
      }),
    }),
  }
}

export function parseG4Event(raw: string): G4NewTokenEvent | null {
  try {
    const msg = JSON.parse(raw)
    if (msg?.c === 'G4' && typeof msg.ta === 'string') return msg as G4NewTokenEvent
    if (msg?.message?.c === 'G4' && typeof msg.message.ta === 'string') return msg.message as G4NewTokenEvent
    return null
  } catch {
    return null
  }
}

/**
 * Bounded live G4 WebSocket sampler (Tool #5 for MCP agents):
 * Streams real-time Solana OnchainNewToken events for `durationMs` (default 3500ms, max 6000ms),
 * and supplements with CoinGecko's `/onchain/networks/solana/new_pools` feed if the burst window
 * receives zero frames or if running in keyless Demo Mode.
 */
export async function sampleSolanaNewTokensG4(params: {
  proKey?: string
  durationMs?: number
  limit?: number
}): Promise<{
  channel: 'OnchainNewToken (G4)'
  transport: 'websocket_live' | 'rest_new_pools_snapshot'
  eventsCount: number
  events: SampledNewToken[]
  attribution: { text: string; url: string }
  sampledAt: string
}> {
  const now = new Date().toISOString()
  const key = (params.proKey || '').trim()
  const durationMs = Math.min(6000, Math.max(1500, params.durationMs ?? 3500))
  const limit = Math.min(20, Math.max(1, params.limit ?? 10))
  const events: SampledNewToken[] = []

  if (key && typeof WebSocket !== 'undefined') {
    await new Promise<void>((resolve) => {
      let settled = false
      const done = () => {
        if (!settled) {
          settled = true
          resolve()
        }
      }
      const timer = setTimeout(() => {
        try {
          ws.close()
        } catch {
          // ignore
        }
        done()
      }, durationMs)

      let ws: WebSocket
      try {
        ws = new WebSocket(`wss://stream.coingecko.com/v1?x_cg_pro_api_key=${encodeURIComponent(key)}`)
      } catch {
        clearTimeout(timer)
        done()
        return
      }

      const frames = buildG4SubscribeFrames(['solana'])
      ws.addEventListener('open', () => {
        ws.send(frames.subscribe)
        setTimeout(() => {
          try {
            ws.send(frames.setFilter)
          } catch {
            // ignore
          }
        }, 350)
      })
      ws.addEventListener('message', (ev) => {
        const parsed = parseG4Event(String(ev.data))
        if (parsed) {
          events.push({
            event: parsed.ty,
            network: parsed.n,
            symbol: parsed.tsy,
            name: parsed.tn,
            mint: parsed.ta,
            pool: parsed.pa,
            graduatedFrom: parsed.fpa,
            timestamp: new Date(parsed.t * 1000).toISOString(),
            source: 'wss://stream.coingecko.com/v1 (G4 OnchainNewToken)',
          })
          if (events.length >= limit) {
            clearTimeout(timer)
            try {
              ws.close()
            } catch {
              // ignore
            }
            done()
          }
        }
      })
      ws.addEventListener('error', () => {
        clearTimeout(timer)
        done()
      })
      ws.addEventListener('close', () => {
        clearTimeout(timer)
        done()
      })
    })
  }

  if (events.length > 0) {
    return {
      channel: 'OnchainNewToken (G4)',
      transport: 'websocket_live',
      eventsCount: events.length,
      events,
      attribution: { text: 'Data provided by CoinGecko API', url: 'https://www.coingecko.com/en/api' },
      sampledAt: now,
    }
  }

  // Fallback snapshot via CoinGecko Pro/Public Solana new_pools endpoint so agent calls always return grounded fresh Solana launches
  try {
    const endpoint = key
      ? 'https://pro-api.coingecko.com/api/v3/onchain/networks/solana/new_pools?page=1'
      : 'https://api.geckoterminal.com/api/v2/networks/solana/new_pools?page=1'
    const res = await fetch(endpoint, {
      headers: key ? { Accept: 'application/json', 'x-cg-pro-api-key': key } : { Accept: 'application/json' },
    })
    if (res.ok) {
      const json: any = await res.json()
      const rows: any[] = Array.isArray(json?.data) ? json.data : []
      for (const row of rows.slice(0, limit)) {
        const attr = row?.attributes || {}
        const baseId: string = row?.relationships?.base_token?.data?.id || ''
        const mint = baseId.startsWith('solana_') ? baseId.slice('solana_'.length) : baseId
        const poolName = String(attr.name || 'Solana New Pool')
        events.push({
          event: 'dex_new',
          network: 'solana',
          symbol: poolName.split('/')[0]?.trim() || 'NEW',
          name: poolName,
          mint,
          pool: String(attr.address || '') || null,
          graduatedFrom: null,
          timestamp: String(attr.pool_created_at || now),
          source: key
            ? 'pro-api.coingecko.com/api/v3/onchain/networks/solana/new_pools'
            : 'api.geckoterminal.com/api/v2/networks/solana/new_pools',
        })
      }
    }
  } catch {
    // zero fabrication
  }

  return {
    channel: 'OnchainNewToken (G4)',
    transport: 'rest_new_pools_snapshot',
    eventsCount: events.length,
    events,
    attribution: { text: 'Data provided by CoinGecko API', url: 'https://www.coingecko.com/en/api' },
    sampledAt: now,
  }
}

if (typeof process !== 'undefined' && process.argv?.[1] && import.meta.url === `file://${process.argv[1]}`) {
  const apiKey = (process.env.COINGECKO_PRO_API_KEY || '').trim()
  if (!apiKey) {
    console.error('Error: COINGECKO_PRO_API_KEY (Analyst+ plan) is required for CoinGecko G4 WebSocket streaming.')
    process.exit(1)
  }
  const frames = buildG4SubscribeFrames(['solana'])
  const ws = new WebSocket(`wss://stream.coingecko.com/v1?x_cg_pro_api_key=${encodeURIComponent(apiKey)}`)

  ws.addEventListener('open', () => {
    console.log('[LedgerGuard CFO G4] Connected to CoinGecko Analyst stream. Subscribing to Solana OnchainNewToken...')
    ws.send(frames.subscribe)
    setTimeout(() => ws.send(frames.setFilter), 500)
  })

  ws.addEventListener('message', (ev) => {
    const parsed = parseG4Event(String(ev.data))
    if (parsed) {
      console.log(
        JSON.stringify({
          event: parsed.ty,
          network: parsed.n,
          symbol: parsed.tsy,
          name: parsed.tn,
          mint: parsed.ta,
          pool: parsed.pa,
          graduatedFrom: parsed.fpa,
          timestamp: new Date(parsed.t * 1000).toISOString(),
          attribution: 'Data provided by CoinGecko API (G4 OnchainNewToken)',
        }),
      )
    }
  })
}
