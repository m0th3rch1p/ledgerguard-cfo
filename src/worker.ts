import { auditSolanaToken, auditSolanaTreasury, isSolanaPubkey } from './treasury-auditor.ts'
import { buildUnsignedSquadsRebalanceAndMemo } from './squads-proposal.ts'
import { draftUnsignedMemoAttestation } from './solana-attest.ts'
import { renderTokenCardSvg, renderTreasuryCardSvg } from './card-svg.ts'
import { sampleSolanaNewTokensG4 } from './g4-sentinel.ts'

export interface Env {
  COINGECKO_PRO_API_KEY?: string
  JUPITER_API_KEY?: string
  SOLANA_RPC_URL?: string
  SOLANA_DEVNET_RPC_URL?: string
}

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Action-Version, X-Blockchain-Ids, Mcp-Session-Id',
  'Access-Control-Expose-Headers': 'X-Action-Version, X-Blockchain-Ids',
}

const ACTIONS_HEADERS: Record<string, string> = {
  ...CORS,
  'X-Action-Version': '2.2',
  'X-Blockchain-Ids': 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
}

const ATTRIBUTION = {
  text: 'Data provided by CoinGecko API',
  url: 'https://www.coingecko.com/en/api',
}

function jsonRes(data: unknown, status = 200, cacheSec = 15, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${cacheSec}`,
      ...CORS,
      ...extraHeaders,
    },
  })
}

const MCP_TOOLS = [
  {
    name: 'audit_squads_treasury',
    description:
      'Audit a Squads v4 Multisig PDA (automatically resolves Vault 0 PDA, threshold, members & txIndex) or Solana DAO/SME treasury using CoinGecko Dec 1 Wallets API (/balances, /pnl, paired 30d /transfers burn & runway with depleted-mint pricing), Token-2022 xStocks ScaledUiAmountConfig multipliers, and live Jupiter Swap V2 exit-NAV haircuts.',
    inputSchema: {
      type: 'object',
      properties: {
        wallet: { type: 'string', description: 'Base58 Squads v4 Multisig PDA or Solana Vault/Wallet address' },
      },
      required: ['wallet'],
    },
  },
  {
    name: 'build_squads_rebalance_proposal',
    description:
      'Build an atomic unsigned Solana v0 VersionedTransaction combining Squads v4 vaultTransactionCreate (wrapping compact Jupiter Swap V2 direct-route swap or Vault-0-signed rebalance execution directive) + proposalCreate + canonical <=566-byte SHA-256 SPL Memo v2 verdict stamp.',
    inputSchema: {
      type: 'object',
      properties: {
        multisigPda: { type: 'string', description: 'Base58 Squads v4 Multisig PDA' },
        proposerPubkey: { type: 'string', description: 'Base58 multisig proposer wallet pubkey' },
        vaultIndex: { type: 'integer', default: 0, minimum: 0 },
        cluster: { type: 'string', enum: ['mainnet-beta', 'devnet'], default: 'mainnet-beta' },
      },
      required: ['multisigPda', 'proposerPubkey'],
    },
  },
  {
    name: 'audit_solana_token',
    description:
      'Run a zero-hallucination CoinGecko Analyst + Solana RPC Token-2022/xStocks + DEX-vault-excluded top-40 holders + 3-tier Jupiter Swap V2 exit-depth audit ($10K/$50K/$250K) on any Solana SPL token mint.',
    inputSchema: {
      type: 'object',
      properties: { mint: { type: 'string', description: 'Base58 Solana SPL mint address' } },
      required: ['mint'],
    },
  },
  {
    name: 'draft_memo_attestation',
    description:
      'Build an unsigned Solana Memo Program v2 v0 VersionedTransaction stamping any LedgerGuard canonical SHA-256 verdict digest on-chain.',
    inputSchema: {
      type: 'object',
      properties: {
        payer: { type: 'string', description: 'Base58 fee-payer Solana wallet pubkey' },
        memo: { type: 'string', description: 'Canonical JSON or pipe-delimited SPL Memo v2 string (<=566 bytes)' },
        cluster: { type: 'string', enum: ['mainnet-beta', 'devnet'], default: 'mainnet-beta' },
      },
      required: ['payer', 'memo'],
    },
  },
  {
    name: 'watch_solana_new_tokens_g4',
    description:
      'Sample CoinGecko Analyst OnchainNewToken (G4) real-time Solana launchpad_new / launchpad_graduated / dex_new stream (with CoinGecko new_pools snapshot fallback).',
    inputSchema: {
      type: 'object',
      properties: {
        durationMs: { type: 'integer', default: 3000, minimum: 1500, maximum: 6000 },
        limit: { type: 'integer', default: 10, minimum: 1, maximum: 20 },
      },
    },
  },
]

function renderHtml(origin: string, mode: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>LedgerGuard CFO — Autonomous Squads v4 Multisig Treasury &amp; Exit-NAV Proposal MCP</title>
<style>
  body{margin:0;background:#080b12;color:#e2e8f0;font-family:ui-sans-serif,system-ui,-apple-system,sans-serif;line-height:1.5}
  .wrap{max-width:1020px;margin:0 auto;padding:28px 18px 60px}
  .badge{display:inline-block;background:#172554;color:#93c5fd;border:1px solid #3b82f6;border-radius:999px;padding:4px 12px;font-size:12px;font-weight:700}
  h1{font-size:34px;margin:10px 0 6px;color:#fff;letter-spacing:-0.02em}
  .sub{color:#94a3b8;max-width:820px}
  .card{background:#101624;border:1px solid #1e293b;border-radius:14px;padding:18px;margin-top:18px}
  .row{display:flex;gap:10px;flex-wrap:wrap;margin-top:10px}
  input,select{flex:1;min-width:210px;background:#070a11;border:1px solid #334155;color:#fff;padding:11px 14px;border-radius:10px;font-size:14px}
  button{background:#10b981;color:#052e16;border:none;border-radius:10px;padding:11px 18px;font-weight:800;cursor:pointer;font-size:14px}
  button.sec{background:#4f46e5;color:#fff}
  button.warn{background:#f59e0b;color:#451a03}
  button.chip{background:#1e293b;color:#cbd5e1;padding:6px 12px;font-size:12px;border-radius:999px}
  .out-grid{display:grid;grid-template-columns:1fr;gap:16px;margin-top:12px}
  @media(min-width:860px){.out-grid{grid-template-columns:360px 1fr}}
  .svg-box{background:#060911;border:1px solid #1e293b;border-radius:14px;padding:8px;display:flex;align-items:center;justify-content:center}
  .svg-box img{width:100%;height:auto;border-radius:10px;display:block}
  pre{background:#060911;border:1px solid #1e293b;border-radius:12px;padding:14px;overflow:auto;font-size:12px;max-height:460px;color:#a7f3d0;margin:0}
  a{color:#38bdf8}
  .foot{margin-top:24px;color:#94a3b8;font-size:12.5px}
</style>
</head>
<body>
<div class="wrap">
  <span class="badge">COINGECKO LONG TAIL • TRACK IDEA #3: SQUADS V4 MULTISIG CFO • 5 MCP TOOLS • MODE: ${mode.toUpperCase()}</span>
  <h1>LedgerGuard CFO</h1>
  <p class="sub">Autonomous <strong>Squads v4 Multisig Treasury &amp; Exit-NAV Proposal MCP</strong>. Resolves live <code>SQDS4ep65...</code> PDAs to Vault 0, ingests CoinGecko's Dec 1 Solana Wallets API (<code>/balances</code>, <code>/pnl</code>, 30-day <code>/transfers</code> burn &amp; runway), inspects Token-2022 <code>xStocks</code> <code>ScaledUiAmountConfig</code>, prices realizable exit NAV via <strong>Jupiter Swap V2</strong>, streams <strong>CoinGecko G4</strong> new launches, renders dynamic 600×600 SVG Blink cards, and compiles atomic unsigned <strong>Squads v4 + SHA-256 SPL Memo v2</strong> v0 transactions.</p>

  <div class="card">
    <strong>1. Audit Squads v4 Multisig PDA or Treasury Vault (Nominal vs. Realizable Exit NAV + 30d Runway)</strong>
    <div class="row">
      <input id="wallet" value="DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT" placeholder="Enter Squads v4 Multisig PDA or Vault pubkey"/>
      <button class="sec" onclick="runTreasury()">Audit Squads / Vault</button>
    </div>
    <div class="row">
      <button class="chip" onclick="document.getElementById('wallet').value='DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT';runTreasury()">Live 2-of-3 Squads v4 PDA</button>
      <button class="chip" onclick="document.getElementById('wallet').value='7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';runTreasury()">50-Asset Solana Treasury</button>
      <button class="chip" onclick="runG4()">Stream G4 New Solana Tokens</button>
    </div>
  </div>

  <div class="card">
    <strong>2. Build Atomic Unsigned Squads v4 Rebalance Proposal + Canonical SHA-256 SPL Memo v2 (v0 Tx)</strong>
    <div class="row">
      <input id="msPda" value="DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT" placeholder="Squads v4 Multisig PDA"/>
      <input id="proposer" value="6n75Y54KmcNPwKfBs2qBdVLZcRr7vc7i4vNKvVUYweqZ" placeholder="Proposer member pubkey"/>
      <select id="cluster" style="max-width:150px"><option value="mainnet-beta">mainnet-beta</option><option value="devnet">devnet</option></select>
      <button class="warn" onclick="runSquadsProposal()">Build Unsigned Proposal</button>
    </div>
  </div>

  <div class="card">
    <strong>3. Live Token &amp; 3-Tier Jupiter Swap V2 Exit-Depth Audit ($10K / $50K / $250K)</strong>
    <div class="row">
      <input id="mint" value="Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh" placeholder="Enter Solana SPL / Token-2022 mint"/>
      <button onclick="runToken()">Audit Token</button>
    </div>
    <div class="row">
      <button class="chip" onclick="pickMint('Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh')">NVDAx (xStock RWA)</button>
      <button class="chip" onclick="pickMint('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN')">JUP</button>
      <button class="chip" onclick="pickMint('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263')">BONK</button>
      <button class="chip" onclick="pickMint('SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3')">$SKR</button>
    </div>
  </div>

  <div class="card">
    <strong>Live 600×600 CFO Blink Card &amp; Grounded JSON Output</strong>
    <div class="out-grid">
      <div class="svg-box"><img id="cardImg" src="/api/card.svg?wallet=DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT" alt="LedgerGuard CFO Live Vector Card"/></div>
      <pre id="out">Click any button above to run a live grounded CoinGecko + Jupiter V2 + Squads v4 audit...</pre>
    </div>
  </div>

  <div class="card">
    <strong>Connect MCP Client (5 Tools • Spec-Compliant Streamable HTTP + Local Stdio)</strong>
    <p style="font-size:13px;color:#94a3b8;margin:6px 0"><strong>Claude Code (Native Remote HTTP):</strong></p>
    <pre>claude mcp add --transport http ledgerguard-cfo ${origin}/mcp</pre>
    <p style="font-size:13px;color:#94a3b8;margin:6px 0"><strong>Claude Desktop (<code>claude_desktop_config.json</code> via <code>mcp-remote</code> bridge):</strong></p>
    <pre>{
  "mcpServers": {
    "ledgerguard-cfo": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "${origin}/mcp"]
    }
  }
}</pre>
  </div>

  <p class="foot">Market &amp; on-chain data provided by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a>. Solana Actions v2.2 Blink manifest: <a href="/actions.json">/actions.json</a> | Dynamic SVG Card: <a href="/api/card.svg?wallet=DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT">/api/card.svg</a></p>
</div>
<script>
function pickMint(m){ document.getElementById('mint').value = m; runToken(); }
async function runToken(){
  const m = document.getElementById('mint').value.trim();
  const out = document.getElementById('out');
  document.getElementById('cardImg').src = '/api/card.svg?mint=' + encodeURIComponent(m) + '&t=' + Date.now();
  out.textContent = 'Running live CoinGecko + Solana RPC Token-2022 + Jupiter Swap V2 exit-depth audit...';
  const r = await fetch('/api/token/' + encodeURIComponent(m));
  out.textContent = JSON.stringify(await r.json(), null, 2);
}
async function runTreasury(){
  const w = document.getElementById('wallet').value.trim();
  const out = document.getElementById('out');
  document.getElementById('cardImg').src = '/api/card.svg?wallet=' + encodeURIComponent(w) + '&t=' + Date.now();
  out.textContent = 'Resolving Squads v4 PDA + querying CoinGecko Dec 1 /balances, /pnl, 30d /transfers & Jupiter Swap V2...';
  const r = await fetch('/api/treasury/' + encodeURIComponent(w));
  out.textContent = JSON.stringify(await r.json(), null, 2);
}
async function runSquadsProposal(){
  const multisigPda = document.getElementById('msPda').value.trim();
  const proposerPubkey = document.getElementById('proposer').value.trim();
  const cluster = document.getElementById('cluster').value;
  const out = document.getElementById('out');
  document.getElementById('cardImg').src = '/api/card.svg?wallet=' + encodeURIComponent(multisigPda) + '&t=' + Date.now();
  out.textContent = 'Compiling atomic unsigned Squads v4 vaultTransactionCreate + proposalCreate + SHA-256 SPL Memo v2...';
  const r = await fetch('/api/squads/proposal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ multisigPda, proposerPubkey, cluster })
  });
  out.textContent = JSON.stringify(await r.json(), null, 2);
}
async function runG4(){
  const out = document.getElementById('out');
  out.textContent = 'Sampling CoinGecko Analyst OnchainNewToken (G4) Solana launches...';
  const r = await fetch('/api/g4/sample');
  out.textContent = JSON.stringify(await r.json(), null, 2);
}
</script>
</body>
</html>`
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname.replace(/\/+$/, '') || '/'
    const isActionPath = path === '/actions.json' || path.startsWith('/api/actions/')

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: isActionPath ? ACTIONS_HEADERS : CORS })
    }
    if (request.method === 'HEAD' && (isActionPath || path === '/health' || path === '/' || path === '/api/card.svg')) {
      return new Response(null, { status: 200, headers: isActionPath ? ACTIONS_HEADERS : CORS })
    }

    try {
      const proKey = (env.COINGECKO_PRO_API_KEY || '').trim()
      const jupiterApiKey = (env.JUPITER_API_KEY || '').trim()
      const rpcUrl = env.SOLANA_RPC_URL || 'https://solana-rpc.publicnode.com'
      const devnetRpc = env.SOLANA_DEVNET_RPC_URL || 'https://api.devnet.solana.com'
      const mode = proKey ? 'analyst_live' : 'demo_fallback'

      if (request.method === 'GET' && path === '/') {
        return new Response(renderHtml(url.origin, mode), {
          headers: { 'Content-Type': 'text/html; charset=utf-8', ...CORS },
        })
      }

      if (request.method === 'GET' && path === '/health') {
        return jsonRes({
          ok: true,
          service: 'ledgerguard-cfo',
          version: '2.1.0',
          mode,
          tools: MCP_TOOLS.map((t) => t.name),
          attribution: ATTRIBUTION,
        })
      }

      // Dynamic 600x600 SVG CFO Card (powers Solana Actions v2.2 Blink icon + Web Verifier)
      if (request.method === 'GET' && path === '/api/card.svg') {
        const wallet = url.searchParams.get('wallet')
        const mint = url.searchParams.get('mint')
        let svg: string
        if (wallet && isSolanaPubkey(wallet)) {
          const rep = await auditSolanaTreasury({ wallet, proKey, rpcUrl, jupiterApiKey })
          svg = renderTreasuryCardSvg(rep)
        } else {
          const targetMint = mint && isSolanaPubkey(mint) ? mint : 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh'
          const rep = await auditSolanaToken({ mint: targetMint, proKey, rpcUrl, jupiterApiKey })
          svg = renderTokenCardSvg(rep)
        }
        return new Response(svg, {
          status: 200,
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=30',
            ...CORS,
          },
        })
      }

      // CoinGecko Analyst G4 New Solana Tokens bounded sample endpoint
      if (request.method === 'GET' && path === '/api/g4/sample') {
        const res = await sampleSolanaNewTokensG4({ proKey, durationMs: 2500, limit: 10 })
        return jsonRes(res, 200, 10)
      }

      // Solana Actions v2.2 Blink manifest
      if (request.method === 'GET' && path === '/actions.json') {
        return jsonRes(
          {
            rules: [{ pathPattern: '/api/actions/*', apiPath: '/api/actions/*' }],
          },
          200,
          60,
          ACTIONS_HEADERS,
        )
      }

      // Solana Actions v2.2 GET: return Action metadata with dynamic 600x600 SVG CFO card
      if (request.method === 'GET' && path === '/api/actions/attest') {
        const wallet = url.searchParams.get('wallet')
        const mint = url.searchParams.get('mint') || 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh'
        if (wallet && isSolanaPubkey(wallet)) {
          const rep = await auditSolanaTreasury({ wallet, proKey, rpcUrl, jupiterApiKey })
          return jsonRes(
            {
              type: 'action',
              title: `LedgerGuard CFO: ${rep.overallVerdict} ($${Math.round(rep.totalUsd.value ?? 0).toLocaleString()} NAV)`,
              icon: `${url.origin}/api/card.svg?wallet=${encodeURIComponent(wallet)}`,
              description: `Realizable Exit NAV: $${Math.round(rep.realizableExitNavUsd.value ?? 0).toLocaleString()} (${rep.liquidityHaircutBps.value ?? 0} bps haircut) | Stablecoins: ${rep.stablecoinRatioPct.value ?? 'n/a'}% | SHA-256: ${rep.evidenceSha256.slice(0, 16)}... Data provided by CoinGecko API.`,
              label: 'Stamp SHA-256 Verdict On-Chain',
              links: {
                actions: [
                  {
                    label: 'Stamp Treasury Audit Memo',
                    href: `${url.origin}/api/actions/attest?wallet=${encodeURIComponent(wallet)}`,
                  },
                ],
              },
            },
            200,
            15,
            ACTIONS_HEADERS,
          )
        }
        const rep = isSolanaPubkey(mint) ? await auditSolanaToken({ mint, proKey, rpcUrl, jupiterApiKey }) : null
        return jsonRes(
          {
            type: 'action',
            title: rep ? `LedgerGuard CFO: ${rep.symbol} (${rep.verdict} ${rep.riskScore}/100)` : 'LedgerGuard CFO Audit',
            icon: `${url.origin}/api/card.svg?mint=${encodeURIComponent(mint)}`,
            description: rep
              ? `Grounded liquidity $${Math.round(rep.liquidityUsd.value ?? 0).toLocaleString()} | Memo: ${rep.memoDigest}. Data provided by CoinGecko API.`
              : 'Autonomous Squads v4 Multisig CFO & Treasury Auditor.',
            label: 'Stamp Audit Verdict On-Chain',
            links: {
              actions: [
                {
                  label: `Stamp ${rep?.symbol || 'Token'} Verdict`,
                  href: `${url.origin}/api/actions/attest?mint=${encodeURIComponent(mint)}`,
                },
                {
                  label: 'Audit Any Squads PDA or Vault',
                  href: `${url.origin}/api/actions/attest?wallet={wallet}`,
                  parameters: [{ name: 'wallet', label: 'Squads Multisig PDA or Vault Pubkey', required: true }],
                },
              ],
            },
          },
          200,
          15,
          ACTIONS_HEADERS,
        )
      }

      // Solana Actions v2.2 POST: build real signable unsigned SPL Memo v2 v0 transaction
      if (request.method === 'POST' && path === '/api/actions/attest') {
        const body: any = await request.json().catch(() => null)
        const account = String(body?.account || '').trim()
        if (!isSolanaPubkey(account)) {
          return jsonRes({ error: 'Body must include a valid Solana base58 `account` pubkey' }, 400, 0, ACTIONS_HEADERS)
        }
        const wallet = url.searchParams.get('wallet')
        const mint = url.searchParams.get('mint') || 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh'
        const cluster = url.searchParams.get('cluster') === 'devnet' ? 'devnet' : 'mainnet-beta'
        const activeRpc = cluster === 'devnet' ? devnetRpc : rpcUrl

        let memoText: string
        let message: string
        if (wallet && isSolanaPubkey(wallet)) {
          const rep = await auditSolanaTreasury({ wallet, proKey, rpcUrl, jupiterApiKey })
          memoText = rep.memoDigest
          message = `LedgerGuard CFO SHA-256 treasury verdict (${rep.overallVerdict}, ${rep.memoByteLength}B) ready to sign`
        } else {
          const rep = await auditSolanaToken({ mint, proKey, rpcUrl, jupiterApiKey })
          memoText = rep.memoDigest
          message = `LedgerGuard CFO ${rep.symbol} verdict (${rep.verdict} ${rep.riskScore}/100) ready to sign`
        }

        const drafted = await draftUnsignedMemoAttestation({
          payer: account,
          memo: memoText,
          cluster,
          rpcUrl: activeRpc,
        })

        return jsonRes(
          {
            type: 'transaction',
            transaction: drafted.serializedTxBase64,
            message,
          },
          200,
          0,
          ACTIONS_HEADERS,
        )
      }

      // REST API: Token Audit
      const tokMatch = path.match(/^\/api\/token\/([^/]+)$/)
      if (request.method === 'GET' && tokMatch) {
        const mint = decodeURIComponent(tokMatch[1]).trim()
        if (!isSolanaPubkey(mint)) return jsonRes({ error: 'Invalid Solana mint address' }, 400, 0)
        return jsonRes(await auditSolanaToken({ mint, proKey, rpcUrl, jupiterApiKey }))
      }

      // REST API: Squads v4 Multisig / Treasury Vault Audit
      const trMatch = path.match(/^\/api\/treasury\/([^/]+)$/)
      if (request.method === 'GET' && trMatch) {
        const wallet = decodeURIComponent(trMatch[1]).trim()
        if (!isSolanaPubkey(wallet)) return jsonRes({ error: 'Invalid Solana wallet or Squads PDA address' }, 400, 0)
        return jsonRes(await auditSolanaTreasury({ wallet, proKey, rpcUrl, jupiterApiKey }))
      }

      // REST API: Build Atomic Unsigned Squads v4 Rebalance Proposal + SHA-256 SPL Memo v2
      if (request.method === 'POST' && path === '/api/squads/proposal') {
        const body: any = await request.json().catch(() => null)
        const multisigPda = String(body?.multisigPda || '').trim()
        const proposerPubkey = String(body?.proposerPubkey || '').trim()
        const vaultIndex = Number.isInteger(body?.vaultIndex) && body.vaultIndex >= 0 ? body.vaultIndex : 0
        const cluster = body?.cluster === 'devnet' ? 'devnet' : 'mainnet-beta'
        if (!isSolanaPubkey(multisigPda) || !isSolanaPubkey(proposerPubkey)) {
          return jsonRes({ error: 'Valid base58 multisigPda and proposerPubkey required' }, 400, 0)
        }
        const activeRpc = cluster === 'mainnet-beta' ? rpcUrl : devnetRpc
        const audit = await auditSolanaTreasury({ wallet: multisigPda, proKey, rpcUrl, jupiterApiKey })
        const proposal = await buildUnsignedSquadsRebalanceAndMemo({
          multisigPda,
          proposerPubkey,
          vaultIndex,
          canonicalMemoJson: audit.memoDigest,
          rebalanceDirective: {
            primaryTrimMint: audit.rebalancePlan.primaryTrimMint,
            primaryTrimSymbol: audit.rebalancePlan.primaryTrimSymbol,
            recommendedTrimUsd: audit.rebalancePlan.recommendedTrimUsd,
            usdcDeficitUsd: audit.rebalancePlan.usdcDeficitUsd,
            nominalNavUsd: audit.totalUsd.value ?? 0,
            realizableExitNavUsd: audit.realizableExitNavUsd.value ?? audit.totalUsd.value ?? 0,
          },
          rpcUrl: activeRpc,
          jupiterApiKey,
        })
        return jsonRes(
          {
            cluster,
            auditVerdict: audit.overallVerdict,
            nominalNavUsd: audit.totalUsd,
            realizableExitNavUsd: audit.realizableExitNavUsd,
            liquidityHaircutBps: audit.liquidityHaircutBps,
            rebalancePlan: audit.rebalancePlan,
            canonicalMemoJson: audit.memoDigest,
            proposal,
            attribution: ATTRIBUTION,
          },
          200,
          0,
        )
      }

      // Spec-Compliant Remote Stateless HTTP MCP endpoint (POST /mcp) — 5 Tools
      if (request.method === 'POST' && path === '/mcp') {
        const body: any = await request.json().catch(() => null)
        if (!body || body.jsonrpc !== '2.0') {
          return jsonRes({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC request' } }, 400, 0)
        }
        const { id, method, params } = body

        if (typeof method === 'string' && (method.startsWith('notifications/') || id === undefined)) {
          return new Response(null, { status: 202, headers: CORS })
        }

        if (method === 'ping') {
          return jsonRes({ jsonrpc: '2.0', id, result: {} }, 200, 0)
        }

        if (method === 'initialize') {
          const clientProto = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26'
          return jsonRes(
            {
              jsonrpc: '2.0',
              id,
              result: {
                protocolVersion: clientProto,
                capabilities: { tools: {} },
                serverInfo: { name: 'ledgerguard-cfo', version: '2.1.0' },
              },
            },
            200,
            0,
          )
        }

        if (method === 'tools/list') {
          return jsonRes({ jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } }, 200, 0)
        }

        if (method === 'tools/call') {
          const name = params?.name
          const args = params?.arguments || {}

          if (name === 'audit_squads_treasury' || name === 'audit_solana_treasury') {
            const wallet = String(args.wallet || '').trim()
            if (!isSolanaPubkey(wallet)) {
              return jsonRes(
                { jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: 'Invalid wallet/Squads PDA' }] } },
                200,
                0,
              )
            }
            const report = await auditSolanaTreasury({ wallet, proKey, rpcUrl, jupiterApiKey })
            return jsonRes(
              { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(report, null, 2) }] } },
              200,
              0,
            )
          }

          if (name === 'build_squads_rebalance_proposal') {
            const multisigPda = String(args.multisigPda || '').trim()
            const proposerPubkey = String(args.proposerPubkey || '').trim()
            const vaultIndex = Number.isInteger(args.vaultIndex) && args.vaultIndex >= 0 ? args.vaultIndex : 0
            const cluster = args.cluster === 'devnet' ? 'devnet' : 'mainnet-beta'
            if (!isSolanaPubkey(multisigPda) || !isSolanaPubkey(proposerPubkey)) {
              return jsonRes(
                { jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: 'Invalid multisigPda or proposerPubkey' }] } },
                200,
                0,
              )
            }
            const activeRpc = cluster === 'mainnet-beta' ? rpcUrl : devnetRpc
            const audit = await auditSolanaTreasury({ wallet: multisigPda, proKey, rpcUrl, jupiterApiKey })
            const proposal = await buildUnsignedSquadsRebalanceAndMemo({
              multisigPda,
              proposerPubkey,
              vaultIndex,
              canonicalMemoJson: audit.memoDigest,
              rebalanceDirective: {
                primaryTrimMint: audit.rebalancePlan.primaryTrimMint,
                primaryTrimSymbol: audit.rebalancePlan.primaryTrimSymbol,
                recommendedTrimUsd: audit.rebalancePlan.recommendedTrimUsd,
                usdcDeficitUsd: audit.rebalancePlan.usdcDeficitUsd,
                nominalNavUsd: audit.totalUsd.value ?? 0,
                realizableExitNavUsd: audit.realizableExitNavUsd.value ?? audit.totalUsd.value ?? 0,
              },
              rpcUrl: activeRpc,
              jupiterApiKey,
            })
            return jsonRes(
              {
                jsonrpc: '2.0',
                id,
                result: {
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify(
                        { auditVerdict: audit.overallVerdict, rebalancePlan: audit.rebalancePlan, proposal },
                        null,
                        2,
                      ),
                    },
                  ],
                },
              },
              200,
              0,
            )
          }

          if (name === 'audit_solana_token') {
            const mint = String(args.mint || '').trim()
            if (!isSolanaPubkey(mint)) {
              return jsonRes(
                { jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: 'Invalid mint' }] } },
                200,
                0,
              )
            }
            const report = await auditSolanaToken({ mint, proKey, rpcUrl, jupiterApiKey })
            return jsonRes(
              { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(report, null, 2) }] } },
              200,
              0,
            )
          }

          if (name === 'draft_memo_attestation') {
            const payer = String(args.payer || '').trim()
            const memo = String(args.memo || '').trim()
            const cluster = args.cluster === 'devnet' ? 'devnet' : 'mainnet-beta'
            if (!isSolanaPubkey(payer) || memo.length < 4 || memo.length > 566) {
              return jsonRes(
                { jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: 'Invalid payer or memo (4..566B)' }] } },
                200,
                0,
              )
            }
            const drafted = await draftUnsignedMemoAttestation({
              payer,
              memo,
              cluster,
              rpcUrl: cluster === 'devnet' ? devnetRpc : rpcUrl,
            })
            return jsonRes(
              { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(drafted, null, 2) }] } },
              200,
              0,
            )
          }

          if (name === 'watch_solana_new_tokens_g4') {
            const durationMs = Number(args.durationMs) || 2500
            const limit = Number(args.limit) || 10
            const res = await sampleSolanaNewTokensG4({ proKey, durationMs, limit })
            return jsonRes(
              { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] } },
              200,
              0,
            )
          }

          return jsonRes({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${name}` } }, 404, 0)
        }

        return jsonRes({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method: ${method}` } }, 404, 0)
      }

      return jsonRes({ error: 'Not found' }, 404, 0)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return jsonRes({ error: msg }, 500, 0, isActionPath ? ACTIONS_HEADERS : {})
    }
  },
}
