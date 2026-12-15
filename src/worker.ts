import {
  auditSolanaToken,
  auditSolanaTreasury,
  isSolanaPubkey,
  NotATreasuryError,
  rebalanceDirectiveFrom,
  type TreasuryPolicyGuardrails,
} from './treasury-auditor.ts'
import { buildUnsignedSquadsRebalanceAndMemo } from './squads-proposal.ts'
import { draftUnsignedMemoAttestation } from './solana-attest.ts'
import { renderTokenCardSvg, renderTreasuryCardSvg } from './card-svg.ts'
import { sampleSolanaNewTokensG4 } from './g4-sentinel.ts'
import { type AgentEnv, kvStore, readIncidents, readRuns, tick } from './agent.ts'

export interface Env extends AgentEnv {
  SOLANA_DEVNET_RPC_URL?: string
  /** The agent's memory. Without it the scheduled agent stays idle and everything else works. */
  STATE?: Parameters<typeof kvStore>[0]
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

function parsePolicyFromSearch(sp: URLSearchParams): Partial<TreasuryPolicyGuardrails> {
  const num = (k: string) => {
    const v = sp.get(k)
    if (!v) return undefined
    const n = Number(v)
    return Number.isFinite(n) ? n : undefined
  }
  return {
    targetStablePct: num('targetStablePct'),
    maxSingleAssetPct: num('maxSingleAssetPct'),
    maxSwapHaircutBps: num('maxSwapHaircutBps'),
    minRunwayDays: num('minRunwayDays'),
  }
}

function parsePolicyFromObject(obj: Record<string, any> | null | undefined): Partial<TreasuryPolicyGuardrails> {
  if (!obj || typeof obj !== 'object') return {}
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  return {
    targetStablePct: num(obj.targetStablePct),
    maxSingleAssetPct: num(obj.maxSingleAssetPct),
    maxSwapHaircutBps: num(obj.maxSwapHaircutBps),
    minRunwayDays: num(obj.minRunwayDays),
  }
}

const MCP_TOOLS = [
  {
    name: 'audit_squads_treasury',
    description:
      'Audit a Squads v4 Multisig PDA (automatically resolves Vault 0 PDA, threshold, members & txIndex) or Solana DAO/SME treasury using CoinGecko Dec 1 Wallets API (/balances, /pnl, 30d /transfers burn & runway), Token-2022 xStocks ScaledUiAmountConfig multipliers, live Jupiter Swap V2 exit-NAV haircuts, and liquidity-bounded policy tranche sizing.',
    inputSchema: {
      type: 'object',
      properties: {
        wallet: { type: 'string', description: 'Base58 Squads v4 Multisig PDA or Solana Vault/Wallet address' },
        targetStablePct: { type: 'number', description: 'Policy target USDC reserve % (default 30)' },
        maxSingleAssetPct: { type: 'number', description: 'Max single volatile asset concentration % (default 40)' },
        maxSwapHaircutBps: { type: 'number', description: 'Max swap price impact in bps before TWAP chunking (default 300)' },
        minRunwayDays: { type: 'number', description: 'Minimum stablecoin runway days (default 90)' },
      },
      required: ['wallet'],
    },
  },
  {
    name: 'build_squads_rebalance_proposal',
    description:
      'Build an atomic unsigned Solana v0 VersionedTransaction combining Squads v4 vaultTransactionCreate (wrapping a Jupiter swap that needs only the vault signature and has been simulated; on devnet, a governance memo that moves no funds; if no executable swap exists, blockedReason and no transaction) + proposalCreate + canonical <=566-byte SHA-256 SPL Memo v2 verdict stamp, sized to liquidity-bounded Tranche 1.',
    inputSchema: {
      type: 'object',
      properties: {
        multisigPda: { type: 'string', description: 'Base58 Squads v4 Multisig PDA' },
        proposerPubkey: { type: 'string', description: 'Base58 multisig proposer wallet pubkey' },
        vaultIndex: { type: 'integer', default: 0, minimum: 0 },
        cluster: { type: 'string', enum: ['mainnet-beta', 'devnet'], default: 'mainnet-beta' },
        targetStablePct: { type: 'number', description: 'Policy target USDC reserve % (default 30)' },
        maxSingleAssetPct: { type: 'number', description: 'Max single volatile asset concentration % (default 40)' },
        maxSwapHaircutBps: { type: 'number', description: 'Max swap price impact in bps before TWAP chunking (default 300)' },
      },
      required: ['multisigPda', 'proposerPubkey'],
    },
  },
  {
    name: 'audit_solana_token',
    description:
      'Run a zero-hallucination CoinGecko Analyst + Solana RPC Token-2022/xStocks + on-chain CLMM/DLMM DEX-vault-excluded top-40 holders + 3-tier Jupiter Swap V2 exit-depth audit ($10K/$50K/$250K) on any Solana SPL token mint.',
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
<title>LedgerGuard CFO — Squads v4 Multisig Treasury &amp; Exit-NAV Proposal MCP</title>
<style>
  :root{
    --bg:#090B10;
    --surface:#0F131C;
    --surface-2:#141925;
    --border:#1E2636;
    --border-hi:#2F3C54;
    --text:#F1F5F9;
    --muted:#8B98B0;
    --subtle:#5B677E;
    --emerald:#10B981;
    --amber:#F59E0B;
    --rose:#F43F5E;
    --blue:#3B82F6;
    --mono:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;
    --sans:Inter,ui-sans-serif,system-ui,-apple-system,sans-serif;
  }
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--text);font-family:var(--sans);line-height:1.5;-webkit-font-smoothing:antialiased}
  .topbar{border-bottom:1px solid var(--border);background:rgba(9,11,16,0.92);backdrop-filter:blur(8px);position:sticky;top:0;z-index:20}
  .topbar-in{max-width:1120px;margin:0 auto;padding:12px 20px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
  .brand-mark{display:flex;align-items:center;gap:10px}
  .brand-dot{width:8px;height:8px;border-radius:50%;background:var(--emerald);box-shadow:0 0 0 4px rgba(16,185,129,0.16)}
  .brand-name{font-size:15px;font-weight:800;letter-spacing:-0.01em;color:#FFF}
  .brand-tag{font-family:var(--mono);font-size:11px;color:var(--muted);padding:3px 8px;border:1px solid var(--border);border-radius:4px;background:var(--surface)}
  .nav-links{display:flex;gap:14px;font-size:12px;font-family:var(--mono)}
  .nav-links a{color:var(--muted);text-decoration:none}
  .nav-links a:hover{color:#FFF}

  .wrap{max-width:1120px;margin:0 auto;padding:28px 20px 64px}
  .hero{padding-bottom:24px;border-bottom:1px solid var(--border)}
  .kicker{font-family:var(--mono);font-size:11.5px;color:#93C5FD;letter-spacing:0.06em;text-transform:uppercase;font-weight:700}
  h1{font-size:clamp(26px,3.6vw,36px);line-height:1.12;margin:8px 0 10px;letter-spacing:-0.025em;color:#FFF}
  .lead{color:var(--muted);max-width:820px;font-size:14.5px;margin:0}
  .lead code{color:#CBD5E1;font-family:var(--mono);font-size:12.5px;background:var(--surface-2);padding:1px 5px;border-radius:4px}

  .grid-2{display:grid;grid-template-columns:1fr;gap:16px;margin-top:20px}
  @media(min-width:900px){.grid-2{grid-template-columns:minmax(0,1.4fr) minmax(0,0.9fr)}}

  .panel{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:16px;min-width:0}
  .panel-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px}
  .panel-title{font-size:12px;font-family:var(--mono);text-transform:uppercase;letter-spacing:0.05em;color:#CBD5E1;font-weight:700}
  .tabs{display:flex;gap:6px;border-bottom:1px solid var(--border);padding-bottom:10px;margin-bottom:14px;flex-wrap:wrap}
  .tab{background:transparent;color:var(--muted);border:1px solid transparent;border-radius:6px;padding:6px 10px;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap}
  .tab.active{background:var(--surface-2);color:#FFF;border-color:var(--border-hi)}
  .tab:hover:not(.active){color:#E2E8F0}

  .field-row{display:flex;gap:8px;flex-wrap:wrap}
  input,select{flex:1;min-width:190px;background:#07090D;border:1px solid var(--border-hi);color:#FFF;padding:9px 12px;border-radius:6px;font-size:13px;font-family:var(--mono)}
  input:focus,select:focus{outline:none;border-color:var(--blue)}
  .btn{background:#F8FAFC;color:#090B10;border:none;border-radius:6px;padding:9px 16px;font-weight:800;font-size:13px;cursor:pointer;white-space:nowrap}
  .btn:hover{background:#E2E8F0}
  .btn-primary{background:var(--emerald);color:#04241A}
  .btn-primary:hover{background:#34D399}
  .btn-amber{background:var(--amber);color:#2A1502}
  .btn-amber:hover{background:#FBBF24}

  .presets{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}
  .preset{background:#0B0F17;color:var(--muted);border:1px solid var(--border);border-radius:5px;padding:4px 9px;font-size:11.5px;font-family:var(--mono);cursor:pointer}
  .preset:hover{border-color:var(--border-hi);color:#FFF}

  .policy-bar{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:12px;padding-top:12px;border-top:1px solid var(--border)}
  .policy-cell label{display:block;font-family:var(--mono);font-size:10.5px;color:var(--subtle);text-transform:uppercase;margin-bottom:4px}
  .policy-cell input{min-width:0;width:100%;padding:6px 8px;font-size:12px}

  .kpi-strip{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:14px}
  .kpi{background:#0A0D14;border:1px solid var(--border);border-radius:8px;padding:10px 12px}
  .kpi .k{font-family:var(--mono);font-size:10px;color:var(--subtle);text-transform:uppercase;letter-spacing:0.05em}
  .kpi .v{font-family:var(--mono);font-size:18px;font-weight:800;color:#FFF;margin-top:3px}
  .kpi .s{font-size:11px;color:var(--muted);margin-top:2px}
  .v-good{color:var(--emerald) !important}
  .v-warn{color:var(--amber) !important}
  .v-bad{color:var(--rose) !important}

  .out-split{display:grid;grid-template-columns:1fr;gap:16px;margin-top:16px}
  @media(min-width:900px){.out-split{grid-template-columns:360px 1fr}}
  .svg-frame{background:#06080C;border:1px solid var(--border);border-radius:10px;padding:10px;display:flex;flex-direction:column;gap:8px}
  .svg-frame img{width:100%;height:auto;border-radius:8px;display:block}
  .svg-cap{font-family:var(--mono);font-size:11px;color:var(--subtle);display:flex;justify-content:space-between}

  pre{background:#06080C;border:1px solid var(--border);border-radius:8px;padding:14px;overflow:auto;font-family:var(--mono);font-size:11.6px;line-height:1.45;max-height:420px;color:#A7F3D0;margin:0}
  pre.wrap-cmd{white-space:pre-wrap;word-break:break-all;font-size:11.5px;padding:11px 12px}
  .mcp-grid{display:grid;grid-template-columns:1fr;gap:14px;margin-top:16px}
  @media(min-width:860px){.mcp-grid{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}}
  .mcp-grid pre{white-space:pre-wrap;word-break:break-all;font-size:11.2px}
  .foot{margin-top:28px;padding-top:16px;border-top:1px solid var(--border);display:flex;justify-content:space-between;flex-wrap:wrap;gap:10px;font-size:12px;color:var(--muted)}
  .foot a{color:#93C5FD;text-decoration:none}
  .foot a:hover{text-decoration:underline}
  .hidden{display:none}
</style>
</head>
<body>
<div class="topbar">
  <div class="topbar-in">
    <div class="brand-mark">
      <span class="brand-dot"></span>
      <span class="brand-name">LedgerGuard CFO</span>
      <span class="brand-tag">v2.2 • ${mode.toUpperCase()} • 5 MCP TOOLS</span>
    </div>
    <div class="nav-links">
      <a href="/health">/health</a>
      <a href="/actions.json">/actions.json</a>
      <a href="/api/card.svg?wallet=DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT">/api/card.svg</a>
      <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API ↗</a>
    </div>
  </div>
</div>

<div class="wrap">
  <div class="hero">
    <div class="kicker">CoinGecko Long Tail • Track Idea #3: Autonomous Squads v4 Multisig CFO</div>
    <h1>Deterministic Treasury Valuation, Liquidity-Bounded Tranches &amp; Unsigned Squads v4 Proposals</h1>
    <p class="lead">Resolves live <code>SQDS4ep65...</code> Multisig PDAs to Vault 0, pulls CoinGecko Dec 1 Solana Wallets API (<code>/balances</code>, <code>/pnl</code>, 30d <code>/transfers</code>), inspects Token-2022 <code>xStocks</code> &amp; on-chain CLMM LP vaults, prices exit NAV via <strong>Jupiter Swap V2</strong>, enforces slippage policy guardrails, and compiles unsigned <strong>Squads v4 + SHA-256 SPL Memo v2</strong> v0 transactions.</p>
  </div>

  <div class="grid-2">
    <div class="panel">
      <div class="tabs">
        <button class="tab active" id="tabTreasury" onclick="switchMode('treasury')">1. Squads / Vault Audit</button>
        <button class="tab" id="tabProposal" onclick="switchMode('proposal')">2. Unsigned Squads Proposal</button>
        <button class="tab" id="tabToken" onclick="switchMode('token')">3. Token &amp; xStocks Exit Depth</button>
        <button class="tab" id="tabG4" onclick="runG4()">4. G4 New Launches</button>
      </div>

      <div id="paneTreasury">
        <div class="field-row">
          <input id="wallet" value="DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT" placeholder="Squads v4 Multisig PDA or Solana Vault"/>
          <button class="btn btn-primary" onclick="runTreasury()">Audit Vault</button>
        </div>
        <div class="presets">
          <button class="preset" onclick="setWalletAndRun('DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT')">Live 2-of-3 Squads PDA</button>
          <button class="preset" onclick="setWalletAndRun('7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU')">50-Asset Mainnet Vault</button>
        </div>
      </div>

      <div id="paneProposal" class="hidden">
        <div class="field-row">
          <input id="msPda" value="DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT" placeholder="Squads v4 Multisig PDA"/>
          <input id="proposer" value="14B7i1k6CooYuuG7pVXFyed7NqekyPmwoddC6r3A5y6i" placeholder="Proposer member pubkey"/>
          <select id="cluster" style="max-width:140px"><option value="mainnet-beta">mainnet-beta</option><option value="devnet">devnet</option></select>
          <button class="btn btn-amber" onclick="runSquadsProposal()">Compile v0 Tx</button>
        </div>
      </div>

      <div id="paneToken" class="hidden">
        <div class="field-row">
          <input id="mint" value="Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh" placeholder="Solana SPL / Token-2022 Mint"/>
          <button class="btn btn-primary" onclick="runToken()">Audit Token</button>
        </div>
        <div class="presets">
          <button class="preset" onclick="pickMint('Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh')">NVDAx (xStock RWA)</button>
          <button class="preset" onclick="pickMint('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN')">JUP</button>
          <button class="preset" onclick="pickMint('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263')">BONK</button>
          <button class="preset" onclick="pickMint('SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3')">$SKR</button>
        </div>
      </div>

      <div class="policy-bar">
        <div class="policy-cell">
          <label for="polStable">Target USDC (%)</label>
          <input id="polStable" type="number" value="30" min="5" max="90"/>
        </div>
        <div class="policy-cell">
          <label for="polConc">Max Single Asset (%)</label>
          <input id="polConc" type="number" value="40" min="10" max="95"/>
        </div>
        <div class="policy-cell">
          <label for="polSlip">Max Swap Impact (bps)</label>
          <input id="polSlip" type="number" value="300" min="25" max="5000"/>
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <span class="panel-title">Remote Streamable HTTP MCP Endpoint</span>
        <span class="brand-tag">POST /mcp • GET 405</span>
      </div>
      <pre class="wrap-cmd" style="max-height:110px;margin-bottom:10px">claude mcp add --transport http ledgerguard-cfo ${origin}/mcp</pre>
      <div style="font-size:12px;color:var(--muted)">
        Implements <code>initialize</code>, <code>notifications/initialized</code> (<code>202</code>), <code>ping</code>, JSON-RPC 2.0 batch arrays, and 5 grounded CFO tools. No key that can spend treasury funds is ever held here.
      </div>
    </div>
  </div>

  <div class="panel" style="margin-top:16px">
    <div class="panel-head">
      <span class="panel-title" id="resHeading">Live CFO Telemetry &amp; 600×600 Vector Blink Card</span>
      <span class="brand-tag" id="resStatus">READY</span>
    </div>

    <div class="kpi-strip" id="kpiStrip">
      <div class="kpi"><div class="k">Nominal Spot NAV</div><div class="v" id="kNom">—</div><div class="s">CoinGecko Wallets API</div></div>
      <div class="kpi"><div class="k">Realizable Exit NAV</div><div class="v" id="kExit">—</div><div class="s">Jupiter Swap V2</div></div>
      <div class="kpi"><div class="k">Liquidity Haircut</div><div class="v" id="kHaircut">—</div><div class="s">Nominal vs Realizable</div></div>
      <div class="kpi"><div class="k">Policy Execution Plan</div><div class="v" id="kPlan">—</div><div class="s" id="kPlanSub">Tranche / Verdict</div></div>
    </div>

    <div class="out-split">
      <div class="svg-frame">
        <img id="cardImg" alt="LedgerGuard CFO Live Vector Card"/>
        <div class="svg-cap"><span>Solana Actions v2.2 Blink Icon</span><span>600×600 SVG</span></div>
      </div>
      <pre id="out">Loading live 2-of-3 Mainnet Squads v4 audit...</pre>
    </div>
  </div>

  <div class="panel" style="margin-top:16px">
    <div class="panel-head">
      <span class="panel-title">Treasury Agent</span>
      <span class="brand-tag" id="agentStatus">LOADING</span>
    </div>
    <div style="font-size:12px;color:var(--muted);margin-bottom:10px">
      Audits each watched treasury on a schedule and files a Squads proposal when its policy is broken on two checks in a row. Members approve and execute. Data: <code>GET /api/agent/runs</code>, <code>GET /api/agent/incidents</code>.
    </div>
    <pre id="agentOut" style="max-height:220px">Loading...</pre>
  </div>

  <div class="mcp-grid">
    <div class="panel">
      <div class="panel-head"><span class="panel-title">Claude Desktop (mcp-remote)</span></div>
      <pre>{
  "mcpServers": {
    "ledgerguard-cfo": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "${origin}/mcp"]
    }
  }
}</pre>
    </div>
    <div class="panel">
      <div class="panel-head"><span class="panel-title">Solana Actions v2.2 Blink Endpoints</span></div>
      <pre>Manifest: GET  ${origin}/actions.json
Inspect:  GET  ${origin}/api/actions/attest?wallet=&lt;SQUADS_PDA&gt;
Draft Tx: POST ${origin}/api/actions/attest?wallet=&lt;SQUADS_PDA&gt;
          {"account":"&lt;SIGNER_PUBKEY&gt;"}</pre>
    </div>
  </div>

  <div class="foot">
    <span>Market &amp; on-chain data provided by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a>.</span>
    <span>Squads v4 • Jupiter Swap V2 • Token-2022 • SPL Memo v2</span>
  </div>
</div>

<script>
function getPolicy(){
  return {
    targetStablePct: Number(document.getElementById('polStable').value) || 30,
    maxSingleAssetPct: Number(document.getElementById('polConc').value) || 40,
    maxSwapHaircutBps: Number(document.getElementById('polSlip').value) || 300
  };
}
function policyQs(){
  const p = getPolicy();
  return 'targetStablePct=' + p.targetStablePct + '&maxSingleAssetPct=' + p.maxSingleAssetPct + '&maxSwapHaircutBps=' + p.maxSwapHaircutBps;
}
function switchMode(m){
  ['Treasury','Proposal','Token'].forEach(k => {
    document.getElementById('pane' + k).classList.toggle('hidden', k.toLowerCase() !== m);
    document.getElementById('tab' + k).classList.toggle('active', k.toLowerCase() === m);
  });
}
function setWalletAndRun(w){ document.getElementById('wallet').value = w; document.getElementById('msPda').value = w; runTreasury(); }
function pickMint(m){ document.getElementById('mint').value = m; switchMode('token'); runToken(); }
function fmtUsd(v){ return (v === null || v === undefined) ? 'n/a' : '$' + Number(v).toLocaleString(undefined,{maximumFractionDigits:2}); }

function setKpis(items){
  const ids = [['kNom',0],['kExit',1],['kHaircut',2],['kPlan',3]];
  const strip = document.getElementById('kpiStrip');
  strip.innerHTML = items.map(it =>
    '<div class="kpi"><div class="k">' + it.k + '</div><div class="v ' + (it.cls||'') + '">' + it.v + '</div><div class="s">' + (it.s||'') + '</div></div>'
  ).join('');
}

async function runTreasury(){
  const w = document.getElementById('wallet').value.trim();
  const out = document.getElementById('out');
  document.getElementById('resStatus').textContent = 'AUDITING...';
  out.textContent = 'Resolving Squads v4 PDA + querying CoinGecko Dec 1 Wallets API & Jupiter Swap V2...';
  const r = await fetch('/api/treasury/' + encodeURIComponent(w) + '?' + policyQs());
  const d = await r.json();
  // Load SVG card AFTER treasury fetch warms edge cache so both panels stay synchronized with zero RPC contention
  document.getElementById('cardImg').src = '/api/card.svg?wallet=' + encodeURIComponent(w) + '&' + policyQs() + '&t=' + Date.now();
  document.getElementById('resStatus').textContent = d.overallVerdict || d.error || 'ERROR';
  const tp = d.rebalancePlan && d.rebalancePlan.tranchePlan;
  const hb = d.liquidityHaircutBps && d.liquidityHaircutBps.value;
  setKpis([
    { k: 'Nominal Spot NAV', v: fmtUsd(d.totalUsd && d.totalUsd.value), s: (d.squads && d.squads.isSquadsMultisig) ? 'Squads ' + d.squads.threshold + '-of-' + d.squads.membersCount : (d.holdingsCount || 0) + ' Holdings' },
    { k: 'Realizable Exit NAV', v: fmtUsd(d.realizableExitNavUsd && d.realizableExitNavUsd.value), cls: hb > getPolicy().maxSwapHaircutBps ? 'v-bad' : 'v-good', s: 'Jupiter Swap V2' },
    { k: 'Liquidity Haircut', v: hb !== null && hb !== undefined ? hb + ' bps' : 'n/a', cls: hb > getPolicy().maxSwapHaircutBps ? 'v-bad' : 'v-good', s: hb !== null ? (hb/100).toFixed(2) + '% exit drag' : '' },
    { k: 'Tranche Policy Plan', v: tp && tp.requiredTranches > 1 ? '1 / ' + tp.requiredTranches + ' (' + fmtUsd(tp.tranche1Usd) + ')' : (d.overallVerdict || 'n/a'), cls: d.overallVerdict === 'HEALTHY' ? 'v-good' : 'v-warn', s: tp ? tp.strategy : '' }
  ]);
  out.textContent = JSON.stringify(d, null, 2);
}

async function runSquadsProposal(){
  const multisigPda = document.getElementById('msPda').value.trim();
  const proposerPubkey = document.getElementById('proposer').value.trim();
  const cluster = document.getElementById('cluster').value;
  const p = getPolicy();
  const out = document.getElementById('out');
  document.getElementById('resStatus').textContent = 'COMPILING V0 TX...';
  document.getElementById('cardImg').src = '/api/card.svg?wallet=' + encodeURIComponent(multisigPda) + '&' + policyQs() + '&t=' + Date.now();
  out.textContent = 'Building unsigned Squads v4 vaultTransactionCreate + proposalCreate + SHA-256 SPL Memo v2...';
  const r = await fetch('/api/squads/proposal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ multisigPda, proposerPubkey, cluster, ...p })
  });
  const d = await r.json();
  const prop = d.proposal || {};
  document.getElementById('resStatus').textContent = prop.blockedReason ? 'NOT BUILT: ' + prop.blockedReason : (prop.proposalPayloadKind || d.error || 'ERROR');
  setKpis([
    { k: 'Payload Kind', v: prop.proposalPayloadKind === 'atomic_jupiter_swap' ? 'JUPITER SWAP' : prop.proposalPayloadKind === 'governance_memo_only' ? 'MEMO ONLY' : 'NOT BUILT', cls: prop.proposalPayloadKind === 'atomic_jupiter_swap' ? 'v-good' : 'v-warn', s: 'Tx #' + (prop.transactionIndex || '1') },
    { k: 'Packet Size', v: (prop.serializedBytes || 0) + ' / 1232 B', cls: 'v-good', s: 'Memo: ' + (prop.memoByteLength || 0) + ' B' },
    { k: 'Tranche 1 Size', v: fmtUsd(d.rebalancePlan && d.rebalancePlan.tranchePlan && d.rebalancePlan.tranchePlan.tranche1Usd), s: 'Policy cap ≤' + p.maxSwapHaircutBps + ' bps' },
    { k: 'Audit Verdict', v: d.auditVerdict || 'n/a', cls: d.auditVerdict === 'HEALTHY' ? 'v-good' : 'v-warn', s: cluster }
  ]);
  out.textContent = JSON.stringify(d, null, 2);
}

async function runToken(){
  const m = document.getElementById('mint').value.trim();
  const out = document.getElementById('out');
  document.getElementById('resStatus').textContent = 'AUDITING TOKEN...';
  document.getElementById('cardImg').src = '/api/card.svg?mint=' + encodeURIComponent(m) + '&t=' + Date.now();
  out.textContent = 'Running CoinGecko Analyst + Solana RPC Token-2022/CLMM LP exclusion + 3-tier Jupiter V2 audit...';
  const r = await fetch('/api/token/' + encodeURIComponent(m));
  const d = await r.json();
  document.getElementById('resStatus').textContent = (d.verdict || '') + ' (' + d.riskScore + '/100)';
  const d50 = d.exitDepth && d.exitDepth[1];
  setKpis([
    { k: 'Verdict & Risk', v: (d.verdict || 'n/a') + ' (' + d.riskScore + ')', cls: d.verdict === 'PASS' ? 'v-good' : d.verdict === 'WARN' ? 'v-warn' : 'v-bad', s: d.symbol || '' },
    { k: 'DEX Liquidity', v: fmtUsd(d.liquidityUsd && d.liquidityUsd.value), s: 'Spot: ' + fmtUsd(d.priceUsd && d.priceUsd.value) },
    { k: 'LP Vaults Excluded', v: String(d.poolVaultsExcludedCount ?? 0), cls: (d.poolVaultsExcludedCount || 0) > 0 ? 'v-good' : '', s: 'Top-10 Non-LP: ' + ((d.top10HolderPct && d.top10HolderPct.value) ?? 'n/a') + '%' },
    { k: '$50K Exit Impact', v: d50 && d50.priceImpactPct !== null ? d50.priceImpactPct + '%' : 'n/a', cls: d50 && d50.verdict === 'LIQUID' ? 'v-good' : 'v-warn', s: d50 ? d50.verdict : '' }
  ]);
  out.textContent = JSON.stringify(d, null, 2);
}

async function runG4(){
  const out = document.getElementById('out');
  document.getElementById('resStatus').textContent = 'STREAMING G4...';
  out.textContent = 'Sampling CoinGecko Analyst OnchainNewToken (G4) Solana launches...';
  const r = await fetch('/api/g4/sample');
  const d = await r.json();
  document.getElementById('resStatus').textContent = (d.events ? d.events.length : 0) + ' EVENTS';
  out.textContent = JSON.stringify(d, null, 2);
}

async function loadAgent(){
  const status = document.getElementById('agentStatus');
  const out = document.getElementById('agentOut');
  try {
    const r = await fetch('/api/agent/runs');
    const d = await r.json();
    if (!r.ok) throw new Error(d.error);
    if (!d.configured) {
      status.textContent = 'NOT RUNNING';
      out.textContent = 'This deployment has no scheduled agent yet.';
      return;
    }
    const last = d.runs[0];
    status.textContent = last ? 'LAST RUN ' + new Date(last.startedAt).toLocaleString() : 'NO RUNS YET';
    out.textContent = d.runs.slice(0, 12).map(run => [
      new Date(run.startedAt).toLocaleString() + (run.error ? '  ERROR: ' + run.error : ''),
      ...run.results.map(x => '  ' + x.label + '  ' + x.outcome.toUpperCase() + '  ' + x.detail)
    ].join('\\n')).join('\\n') || 'The first run has not happened yet.';
  } catch (e) {
    status.textContent = 'UNAVAILABLE';
    out.textContent = 'Could not load agent runs.';
  }
}

loadAgent();
runTreasury();
</script>
</body>
</html>`
}

type McpContext = { proKey: string; jupiterApiKey: string; rpcUrl: string; devnetRpc: string }

/** A tool that throws becomes an MCP error result, so one bad call can't fail a whole batch. */
async function handleSingleMcpRpc(body: any, ctx: McpContext): Promise<{ status: number; payload: any | null }> {
  try {
    return await dispatchMcpRpc(body, ctx)
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err)
    return {
      status: 200,
      payload: { jsonrpc: '2.0', id: body?.id ?? null, result: { isError: true, content: [{ type: 'text', text }] } },
    }
  }
}

async function dispatchMcpRpc(body: any, ctx: McpContext): Promise<{ status: number; payload: any | null }> {
  if (!body || body.jsonrpc !== '2.0') {
    return { status: 400, payload: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC request' } } }
  }
  const { id, method, params } = body

  if (typeof method === 'string' && (method.startsWith('notifications/') || id === undefined)) {
    return { status: 202, payload: null }
  }

  if (method === 'ping') {
    return { status: 200, payload: { jsonrpc: '2.0', id, result: {} } }
  }

  if (method === 'initialize') {
    const clientProto = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26'
    return {
      status: 200,
      payload: {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: clientProto,
          capabilities: { tools: {} },
          serverInfo: { name: 'ledgerguard-cfo', version: '2.2.0' },
        },
      },
    }
  }

  if (method === 'tools/list') {
    return { status: 200, payload: { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } } }
  }

  if (method === 'tools/call') {
    const name = params?.name
    const args = params?.arguments || {}

    if (name === 'audit_squads_treasury' || name === 'audit_solana_treasury') {
      const wallet = String(args.wallet || '').trim()
      if (!isSolanaPubkey(wallet)) {
        return {
          status: 200,
          payload: { jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: 'Invalid wallet/Squads PDA' }] } },
        }
      }
      const report = await auditSolanaTreasury({
        wallet,
        proKey: ctx.proKey,
        rpcUrl: ctx.rpcUrl,
        jupiterApiKey: ctx.jupiterApiKey,
        policy: parsePolicyFromObject(args),
      })
      return {
        status: 200,
        payload: { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(report, null, 2) }] } },
      }
    }

    if (name === 'build_squads_rebalance_proposal') {
      const multisigPda = String(args.multisigPda || '').trim()
      const proposerPubkey = String(args.proposerPubkey || '').trim()
      const vaultIndex = Number.isInteger(args.vaultIndex) && args.vaultIndex >= 0 ? args.vaultIndex : 0
      const cluster = args.cluster === 'devnet' ? 'devnet' : 'mainnet-beta'
      if (!isSolanaPubkey(multisigPda) || !isSolanaPubkey(proposerPubkey)) {
        return {
          status: 200,
          payload: { jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: 'Invalid multisigPda or proposerPubkey' }] } },
        }
      }
      const activeRpc = cluster === 'mainnet-beta' ? ctx.rpcUrl : ctx.devnetRpc
      const audit = await auditSolanaTreasury({
        wallet: multisigPda,
        vaultIndex,
        proKey: ctx.proKey,
        rpcUrl: ctx.rpcUrl,
        jupiterApiKey: ctx.jupiterApiKey,
        policy: parsePolicyFromObject(args),
      })
      const proposal = await buildUnsignedSquadsRebalanceAndMemo({
        multisigPda,
        proposerPubkey,
        vaultIndex,
        canonicalMemoJson: audit.memoDigest,
        compactMemoPipe: audit.memoCompactPipe,
        rebalanceDirective: rebalanceDirectiveFrom(audit),
        rpcUrl: activeRpc,
        jupiterApiKey: ctx.jupiterApiKey,
      })
      return {
        status: 200,
        payload: {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  { auditVerdict: audit.overallVerdict, policy: audit.policy, rebalancePlan: audit.rebalancePlan, proposal },
                  null,
                  2,
                ),
              },
            ],
          },
        },
      }
    }

    if (name === 'audit_solana_token') {
      const mint = String(args.mint || '').trim()
      if (!isSolanaPubkey(mint)) {
        return {
          status: 200,
          payload: { jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: 'Invalid mint' }] } },
        }
      }
      const report = await auditSolanaToken({ mint, proKey: ctx.proKey, rpcUrl: ctx.rpcUrl, jupiterApiKey: ctx.jupiterApiKey })
      return {
        status: 200,
        payload: { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(report, null, 2) }] } },
      }
    }

    if (name === 'draft_memo_attestation') {
      const payer = String(args.payer || '').trim()
      const memo = String(args.memo || '').trim()
      const cluster = args.cluster === 'devnet' ? 'devnet' : 'mainnet-beta'
      if (!isSolanaPubkey(payer) || memo.length < 4 || memo.length > 566) {
        return {
          status: 200,
          payload: { jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: 'Invalid payer or memo (4..566B)' }] } },
        }
      }
      const drafted = await draftUnsignedMemoAttestation({
        payer,
        memo,
        cluster,
        rpcUrl: cluster === 'devnet' ? ctx.devnetRpc : ctx.rpcUrl,
      })
      return {
        status: 200,
        payload: { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(drafted, null, 2) }] } },
      }
    }

    if (name === 'watch_solana_new_tokens_g4') {
      const durationMs = Number(args.durationMs) || 2500
      const limit = Number(args.limit) || 10
      const res = await sampleSolanaNewTokensG4({ proKey: ctx.proKey, durationMs, limit })
      return {
        status: 200,
        payload: { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] } },
      }
    }

    return { status: 404, payload: { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${name}` } } }
  }

  return { status: 404, payload: { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method: ${method}` } } }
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

    // Streamable HTTP MCP Spec Compliance: GET /mcp returns 405 Method Not Allowed (Allow: POST, OPTIONS)
    if (request.method === 'GET' && path === '/mcp') {
      return new Response(null, { status: 405, headers: { ...CORS, Allow: 'POST, OPTIONS' } })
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
          version: '2.2.0',
          mode,
          tools: MCP_TOOLS.map((t) => t.name),
          attribution: ATTRIBUTION,
        })
      }

      // Read-only view of the scheduled agent
      if (request.method === 'GET' && path === '/api/agent/runs') {
        if (!env.STATE) return jsonRes({ configured: false, runs: [] })
        return jsonRes({ configured: true, runs: await readRuns(kvStore(env.STATE)) })
      }
      if (request.method === 'GET' && path === '/api/agent/incidents') {
        if (!env.STATE) return jsonRes({ configured: false, open: [], closed: [] })
        return jsonRes({ configured: true, ...(await readIncidents(kvStore(env.STATE), env)) })
      }

      // Dynamic 600x600 SVG CFO Card (powers Solana Actions v2.2 Blink icon + Web Verifier)
      if (request.method === 'GET' && path === '/api/card.svg') {
        const wallet = url.searchParams.get('wallet')
        const mint = url.searchParams.get('mint')
        const policy = parsePolicyFromSearch(url.searchParams)
        let svg: string
        if (wallet && isSolanaPubkey(wallet)) {
          const rep = await auditSolanaTreasury({ wallet, proKey, rpcUrl, jupiterApiKey, policy })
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

      if (request.method === 'GET' && path === '/api/g4/sample') {
        const res = await sampleSolanaNewTokensG4({ proKey, durationMs: 2500, limit: 10 })
        return jsonRes(res, 200, 10)
      }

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

      const tokMatch = path.match(/^\/api\/token\/([^/]+)$/)
      if (request.method === 'GET' && tokMatch) {
        const mint = decodeURIComponent(tokMatch[1]).trim()
        if (!isSolanaPubkey(mint)) return jsonRes({ error: 'Invalid Solana mint address' }, 400, 0)
        return jsonRes(await auditSolanaToken({ mint, proKey, rpcUrl, jupiterApiKey }))
      }

      const trMatch = path.match(/^\/api\/treasury\/([^/]+)$/)
      if (request.method === 'GET' && trMatch) {
        const wallet = decodeURIComponent(trMatch[1]).trim()
        if (!isSolanaPubkey(wallet)) return jsonRes({ error: 'Invalid Solana wallet or Squads PDA address' }, 400, 0)
        const policy = parsePolicyFromSearch(url.searchParams)
        return jsonRes(await auditSolanaTreasury({ wallet, proKey, rpcUrl, jupiterApiKey, policy }))
      }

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
        const audit = await auditSolanaTreasury({
          wallet: multisigPda,
          vaultIndex,
          proKey,
          rpcUrl,
          jupiterApiKey,
          policy: parsePolicyFromObject(body),
        })
        const proposal = await buildUnsignedSquadsRebalanceAndMemo({
          multisigPda,
          proposerPubkey,
          vaultIndex,
          canonicalMemoJson: audit.memoDigest,
          compactMemoPipe: audit.memoCompactPipe,
          rebalanceDirective: rebalanceDirectiveFrom(audit),
          rpcUrl: activeRpc,
          jupiterApiKey,
        })
        return jsonRes(
          {
            cluster,
            auditVerdict: audit.overallVerdict,
            policy: audit.policy,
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

      // Spec-Compliant Remote Stateless HTTP MCP endpoint (POST /mcp — single OR JSON-RPC 2.0 batch arrays)
      if (request.method === 'POST' && path === '/mcp') {
        const body: any = await request.json().catch(() => null)
        const ctx = { proKey, jupiterApiKey, rpcUrl, devnetRpc }

        if (Array.isArray(body)) {
          if (body.length === 0) {
            return jsonRes({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Empty JSON-RPC batch' } }, 400, 0)
          }
          const results = await Promise.all(body.map((item) => handleSingleMcpRpc(item, ctx)))
          const payloads = results.map((r) => r.payload).filter((p) => p !== null)
          if (payloads.length === 0) {
            return new Response(null, { status: 202, headers: CORS })
          }
          return jsonRes(payloads, 200, 0)
        }

        const single = await handleSingleMcpRpc(body, ctx)
        if (single.payload === null) {
          return new Response(null, { status: single.status, headers: CORS })
        }
        return jsonRes(single.payload, single.status, 0)
      }

      return jsonRes({ error: 'Not found' }, 404, 0)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return jsonRes({ error: msg }, err instanceof NotATreasuryError ? 422 : 500, 0, isActionPath ? ACTIONS_HEADERS : {})
    }
  },

  /** Cron trigger: one tick of the agent loop. */
  async scheduled(_event: unknown, env: Env): Promise<void> {
    if (!env.STATE) {
      console.log('Agent idle: no STATE KV namespace is bound, so it could not remember what it has already filed')
      return
    }
    const run = await tick(env, { dryRun: false, trigger: 'cron', store: kvStore(env.STATE) })
    for (const r of run.results) console.log(r.label + ': ' + r.outcome + '. ' + r.detail)
    if (run.error) console.error('Agent run failed: ' + run.error)
  },
}
