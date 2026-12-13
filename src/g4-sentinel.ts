#!/usr/bin/env node
/**
 * LedgerGuard OnchainNewToken (G4) WebSocket Sentinel — CoinGecko Analyst+ Real-Time Stream
 * Connects to wss://stream.coingecko.com/v1 using CoinGecko's double-serialized JSON protocol
 * to monitor Solana launchpad_new, launchpad_graduated, and dex_new events (0.1 credit/msg).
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

if (import.meta.url === `file://${process.argv[1]}`) {
  const apiKey = (process.env.COINGECKO_PRO_API_KEY || '').trim()
  if (!apiKey) {
    console.error('Error: COINGECKO_PRO_API_KEY (Analyst+ plan) is required for CoinGecko G4 WebSocket streaming.')
    process.exit(1)
  }
  const frames = buildG4SubscribeFrames(['solana'])
  const ws = new WebSocket(`wss://stream.coingecko.com/v1?x_cg_pro_api_key=${encodeURIComponent(apiKey)}`)

  ws.addEventListener('open', () => {
    console.log('[LedgerGuard G4] Connected to CoinGecko Analyst stream. Subscribing to Solana OnchainNewToken...')
    ws.send(frames.subscribe)
    setTimeout(() => ws.send(frames.setFilter), 500)
  })

  ws.addEventListener('message', (ev) => {
    const text = String(ev.data)
    const parsed = parseG4Event(text)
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

  ws.addEventListener('close', (ev) => {
    console.log(`[LedgerGuard G4] Stream closed (${ev.code}).`)
  })
}
