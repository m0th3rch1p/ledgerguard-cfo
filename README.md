# LedgerGuard CFO — Autonomous Squads v4 Multisig Treasury & Exit-NAV Proposal MCP

> **Purpose-built for CoinGecko *Long Tail: AI Agents* Track Idea #3 ("Treasury agent for Squads multisigs"):** Input any **Squads v4 Multisig PDA** (`SQDS4ep65...`) or Solana Vault to read live on-chain threshold/members/txIndex and derive **Vault 0 PDA**, ingest CoinGecko's **December 1, 2026 Solana Wallets API** (`/balances` with exact `BigInt(balance_raw)`, `/pnl`, paired UNIX 30-day `/transfers` for stablecoin burn & runway, with swaps excluded), inspect **Token-2022 `xStocks` (`ScaledUiAmountConfig`)**, `permanentDelegate`, `transferFeeConfig`, and on-chain **CLMM/DLMM/Whirlpool LP token vaults** on Solana RPC, price **Nominal NAV vs. Realizable Exit NAV (`haircut_bps`)** via live **Jupiter Swap V2 (`api.jup.ag/swap/v2/order`)**, enforce configurable **liquidity-bounded TWAP tranche guardrails** (`maxSwapHaircutBps`), render **dynamic 600×600 dark-mode SVG CFO Blink cards (`/api/card.svg`)**, stream **CoinGecko Analyst `OnchainNewToken` (`G4`)** launches, and compile an **atomic unsigned Solana v0 `VersionedTransaction`** bundling **Squads v4 (`vaultTransactionCreate` + `proposalCreate`)** + a **SHA-256 SPL Memo v2** verdict stamp strictly within the 1,232-byte Solana packet ceiling.

- **Track:** CoinGecko *Long Tail* Hackathon — **AI Agents**
- **Live Judge Verifier, 5-Tool Remote HTTP MCP & Solana Actions v2.2 Blink:** `https://ledgerguard-mcp.binasta.workers.dev`
  - Remote Streamable HTTP MCP: `POST https://ledgerguard-mcp.binasta.workers.dev/mcp` *(handles `initialize`, `notifications/initialized` → `202`, `ping`, JSON-RPC 2.0 batch arrays, `GET /mcp` → `405 Allow: POST, OPTIONS`, `tools/list` [5 tools], `tools/call`)*
  - Dynamic 600×600 SVG CFO Card: `GET https://ledgerguard-mcp.binasta.workers.dev/api/card.svg?wallet=DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT`
  - Solana Actions v2.2 Blink: `GET` & `POST https://ledgerguard-mcp.binasta.workers.dev/api/actions/attest` *(with `X-Action-Version: 2.2`, `X-Blockchain-Ids`, and live 600×600 SVG icon)*
  - Squads v4 Proposal Builder REST: `POST https://ledgerguard-mcp.binasta.workers.dev/api/squads/proposal`
- **Security Hardening:** Pinned to **`@modelcontextprotocol/sdk@^1.32.2`** (immune to **CVE-2026-25536**), 45s Cloudflare edge caching (`caches.default`), no key that can spend treasury funds is ever held (see [Why it can't spend](#why-it-cant-spend)), zero competitor feed misattribution.
- **License:** [MIT](LICENSE)
- **Demo Video (≤ 3:00):** `[ATTACH_PUBLIC_DEMO_VIDEO_URL]`

---

## Live 600×600 Vector CFO Blink Cards & Web Verifier

| Live 2-of-3 Mainnet Squads v4 Audit (`DnbuSdzb...PjaT`) | Regulated Token-2022 xStock Audit (`NVDAx`) |
| :---: | :---: |
| ![LedgerGuard CFO Live Squads v4 SVG Card](docs/cfo-squads-card.svg) | ![LedgerGuard CFO Live NVDAx xStock Card](docs/cfo-xstock-card.svg) |

| Institutional CFO Web Verifier (`ledgerguard-mcp.binasta.workers.dev`) | Live MCP Streamable HTTP & Squads v4 CLI Session |
| :---: | :---: |
| ![LedgerGuard CFO Web Verifier](docs/screenshots/01-web-verifier-squads.png) | ![LedgerGuard CFO MCP & CLI Proof](docs/screenshots/02-mcp-cli-session.png) |

---

## The Agent Loop

Once configured, the Worker runs one tick every 10 minutes on a Cloudflare cron trigger (`src/agent.ts`). No person and no prompt is involved until it is time to vote.

| What the tick finds | What the agent does |
|---|---|
| Treasury inside its policy | Logs the run |
| Any balance or price missing | Logs `unverified` and takes no new action. It never acts on incomplete figures |
| Policy broken, first time | Marks it `suspected` and waits for the next tick, so a single bad reading can't trigger a sale |
| Policy still broken on the next tick | Builds the Jupiter swap, simulates it, files it as a Squads proposal, and sends one Telegram alert with the link |
| A filing that was interrupted | Looks on chain first. Adopts the proposal if it landed, and files again only once the old transaction has expired |
| Proposal waiting for votes | Simulates the swap again. If it would now fail, says so once and replaces it after the members reject it |
| Proposal executed | Audits again. Closes the incident, or files the next part of the sale |
| Proposal rejected or cancelled | Files nothing new for 24 hours |

The policy has three rules: a minimum stablecoin share, a maximum share for any one asset, and a minimum stablecoin runway. A treasury with under 14 days of history has no reliable burn rate, so runway is reported as insufficient history and only the first two rules apply.

The agent keeps at most one open proposal per vault. It confirms this from the chain as well as from its own memory. Anyone can see what it did at `GET /api/agent/runs` and `GET /api/agent/incidents`, or in the Treasury Agent panel on the home page.

### Why it can't spend

- The agent's key is a Squads member with the **Initiate** permission only. The Squads program itself, not this code, stops it from approving or executing anything.
- Every tick checks that permission on chain. If the key can also vote or execute, the agent refuses to run.
- Money moves only after the members reach their normal threshold and execute the proposal in Squads.
- If the key is stolen, the thief can file unwanted proposals and spend the small SOL balance in the agent's own wallet. They can't move treasury funds. Members should still read every proposal before approving it.

### Set up the agent

Try it first. A dry run audits the treasury and builds the proposal, but signs, sends, alerts and saves nothing. Full token balances need a CoinGecko Analyst key in `.env`. Without one the result is `unverified`.

```bash
npm run agent -- --once --dry-run --wallet DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT
```

To run it on a schedule:

1. Create a key for the agent with `solana-keygen new -o agent.json`, and keep that file out of the repository. Send it about 0.02 SOL. Each proposal costs roughly 0.003 SOL in rent.
2. In Squads, add its address as a member with the **Initiate** permission only.
3. Run `npx wrangler kv namespace create STATE`, then uncomment the `[[kv_namespaces]]` block in `wrangler.toml` and paste the id.
4. Set `WATCHLIST` in `wrangler.toml`.
5. Set the secrets below, then run `npx wrangler deploy`.

| Secret | Purpose | If it is missing |
|---|---|---|
| `COINGECKO_PRO_API_KEY` | Balances, prices and transfers | Every tick is `unverified` |
| `AGENT_KEYPAIR` | Contents of `agent.json`. Signs proposal filings | Alerts only, files nothing |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Where alerts go | Proposals are filed without alerts |
| `JUPITER_API_KEY` | Higher rate limit for quotes | One request every 2 seconds, so some quotes may be skipped |

Set each one with `npx wrangler secret put <NAME>`. Without the `STATE` namespace the scheduled agent stays idle and the rest of the Worker runs as normal.

---

## Why LedgerGuard CFO Separates From Generic Token-DD Wrappers

| Capability | Commodity Token-DD MCP | LedgerGuard CFO v2.2 |
|---|---|---|
| **Squads v4 Governance Resolution** | None | Reads live `SQDS4ep65...` Multisig PDA (`threshold`, `members`, `transactionIndex`) & derives Vault 0 PDA in 1 RPC call |
| **CoinGecko Dec 1 Solana Wallets API** | Omitted | Full `/balances` (`BigInt(balance_raw)` precision), `/pnl`, cursor-paged 29-day `/transfers` for stablecoin burn and runway. Swaps are not counted as spending |
| **Liquidity-Bounded Policy Tranches** | None (dumps entire bag) | Enforces `targetStablePct`, `maxSingleAssetPct`, `maxSwapHaircutBps` (default 300 bps) — auto-chunks thin-pool trims into TWAP Tranche 1 verified on Jupiter Swap V2 |
| **Executable Squads v4 Rebalance** | Read-only chat or 0-lamport no-op | Wraps a real Jupiter swap (`/swap/v2/build`) + `proposalCreate` + SHA-256 SPL Memo v2 in one **`<=1,232B`** transaction. The swap needs **only the vault's signature** and is simulated before it is returned. If it can't execute, you get a `blockedReason` and no transaction. Jupiter has no Devnet, so Devnet proposals carry a governance memo and move no funds |
| **Token-2022 `xStocks` & CLMM Vault Exclusion** | Basic SPL only | Solana RPC `mintAuthority`, `freezeAuthority`, `permanentDelegate`, `transferFeeConfig`, `ScaledUiAmountConfig` (`NVDAx` scores clean `PASS`), plus batched RPC owner resolution excluding Orca/Raydium/Meteora/PumpSwap LP vaults |
| **Visual Agent / Blink Surface** | Raw JSON / 16px favicon | Dynamic **600×600 vector SVG CFO Card** (`/api/card.svg`) powering Solana Actions v2.2 Blinks & Institutional Web Verifier |
| **Real-Time New-Token Streaming (Tool #5)** | Polling only | **`watch_solana_new_tokens_g4`** MCP tool streaming CoinGecko Analyst **`OnchainNewToken` (`G4`)** WebSocket (with `new_pools` snapshot fallback) |
| **Complete or Says So** | LLM fills blanks | Every figure is `{ value, source, fetchedAt, status }`, where status is `grounded`, `partial` or `unavailable`. The audit also reports `coverage`. If any balance or price is missing, the verdict is `UNVERIFIED`, the gaps are listed, and nothing is proposed |

---

## How CoinGecko API is Used

| Capability | CoinGecko Endpoint | Source File |
|---|---|---|
| Vault SPL & Native Balances *(Dec 1 Analyst)* | `GET /api/v3/onchain/wallets/{vault}/balances?networks=solana` | `src/treasury-auditor.ts` |
| Vault Realized & Unrealized PnL *(Analyst)* | `GET /api/v3/onchain/wallets/{vault}/pnl?networks=solana` | `src/treasury-auditor.ts` |
| Stablecoin Burn & Runway Over 29 Days *(Dec 1 Analyst)* | `GET /api/v3/onchain/networks/solana/wallets/{vault}/transfers?from=...&to=...` | `src/treasury-auditor.ts` |
| Second Price Check for Held Tokens `/balances` Could Not Price | `GET /api/v3/simple/token_price/solana` | `src/treasury-auditor.ts` |
| Token Price, FDV, 24h Volume & DEX Reserves | `GET /api/v3/onchain/networks/solana/tokens/{mint}` | `src/treasury-auditor.ts` |
| Token GT Security Score & Metadata | `GET /api/v3/onchain/networks/solana/tokens/{mint}/info` | `src/treasury-auditor.ts` |
| DEX Pool Addresses (for LP Vault Exclusion) | `GET /api/v3/onchain/networks/solana/tokens/{mint}/pools` | `src/treasury-auditor.ts` |
| Top-40 Non-LP Holder Concentration *(Analyst)* | `GET /api/v3/onchain/networks/solana/tokens/{mint}/top_holders?holders=40` | `src/treasury-auditor.ts` |
| Real-Time Launchpad & Graduated Stream *(Analyst)* | `wss://stream.coingecko.com/v1` (`OnchainNewToken` G4 channel) + `/new_pools` | `src/g4-sentinel.ts` |

*Market & on-chain data provided by [CoinGecko API](https://www.coingecko.com/en/api).*

---

## How Solana is Used

- **Squads v4 Multisig Governance (`@sqds/multisig`, `SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf`):** Deserializes live on-chain `Multisig` PDA state (`threshold`, `members`, `transactionIndex`), derives Vault 0 PDA deterministically, checks that the proposer is a member with Initiate permission, and compiles unsigned `vaultTransactionCreate` + `proposalCreate` v0 transactions ready for multisig members to review and sign in Squads UI (`app.squads.so`).
- **Jupiter Swap V2 Rebalancing:** `/swap/v2/order` prices realizable exit NAV across vault holdings and $10K/$50K/$250K tiers. `/swap/v2/build` supplies the raw swap instructions that go inside Squads v4 `vaultTransactionCreate`. Proposal routes use only pools with standing on-chain liquidity (Raydium, Orca, Meteora, Pump.fun AMM), because signers may approve hours later and a market-maker quote would have expired. A quote is refused if it falls further below the tokens' CoinGecko value than the policy's `maxSwapHaircutBps`.
- **SPL Memo v2 Cryptographic Attestations (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`):** Bundles a key-sorted SHA-256 evidence digest (≤566 bytes) atomically with every Squads proposal and powers standalone Solana Actions v2.2 Blink signing (`/actions.json` + `/api/actions/attest`).
- **On-Chain Token-2022 & CLMM Vault Forensics:** Queries Solana RPC `getAccountInfo(jsonParsed)` for `mintAuthority`, `freezeAuthority`, `permanentDelegate`, `transferFeeConfig`, and `xStocks` `scaledUiAmountConfig`, plus batched `getMultipleAccounts` to exclude Orca, Raydium, Meteora, Kamino, and PumpSwap LP token vaults from whale concentration metrics.

---

## Built From Dec 1 Onwards

100% of this repository (`ledgerguard-cfo` MCP server, Cloudflare Worker, Squads v4 proposal compiler, SVG Blink renderer, and verification scripts) was built fresh in **December 2026** specifically for the CoinGecko *Long Tail* Hackathon.

---

## Quick Start & 5-Tool MCP Configuration

**Prerequisites:** Node.js **22.9+** (tested on Node 24) and npm.

```bash
git clone https://github.com/m0th3rch1p/ledgerguard-cfo.git
cd ledgerguard-cfo
npm install
```

No API keys are required for the offline tests or the Demo Mode CLI commands. To unlock full CoinGecko Analyst plans, copy the template first — the npm scripts load `.env` automatically if present, and `.env` is gitignored:

```bash
cp .env.example .env   # optionally add COINGECKO_PRO_API_KEY and JUPITER_API_KEY
```

### 1. Run Deterministic Unit Tests (47 Offline Tests — Zero Keys Required)
```bash
npm test
npm run typecheck
```

### 2. Run CLI, Agent Dry-Run, Devnet Proof, or G4 WebSocket Sentinel
```bash
# Audit a live Mainnet 2-of-3 Squads v4 Multisig PDA (auto-derives Vault 0 PDA + Jupiter Swap V2 exit haircut + TWAP tranches):
npm run cli -- treasury DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT
# Build an unsigned Squads v4 proposal (the proposer must be a member with Initiate permission; nothing is sent):
npm run cli -- squads-propose DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT 14B7i1k6CooYuuG7pVXFyed7NqekyPmwoddC6r3A5y6i mainnet-beta
# Audit regulated Token-2022 xStock (NVDAx) with live ScaledUiAmountConfig + 3-tier exit depth:
npm run cli -- token Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh
# One dry-run tick of the autonomous agent loop (audits and builds, but signs, sends, alerts and saves nothing):
npm run agent -- --once --dry-run --wallet DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT
# Optional live Devnet 2-of-3 Squads v4 + Negative Soundness Proof (requires Devnet SOL from faucet.solana.com):
SOLANA_DEVNET_KEYPAIR_PATH=~/.config/solana/id.json node --env-file-if-exists=.env --experimental-strip-types scripts/prove-devnet-squads.ts
# Optional continuous G4 WebSocket Sentinel (requires a CoinGecko Analyst key in .env):
npm run watch:g4
```

> Without `COINGECKO_PRO_API_KEY`, the CLI still works in Demo Mode on public endpoints. Token balances can be `partial` or `unverified`, and the audit refuses to propose a rebalance on incomplete figures.

### 3. Verify the Live Deployment (No Install Required)
```bash
curl -s https://ledgerguard-mcp.binasta.workers.dev/health
# Streamable HTTP MCP — tools/list smoke test:
curl -s -X POST https://ledgerguard-mcp.binasta.workers.dev/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

### 4. Connect MCP Clients (5 Tools)
**Claude Code (Native Remote HTTP):**
```bash
claude mcp add --transport http ledgerguard-cfo https://ledgerguard-mcp.binasta.workers.dev/mcp
```

**Claude Desktop (`claude_desktop_config.json` via `mcp-remote` bridge):**
```json
{
  "mcpServers": {
    "ledgerguard-cfo": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://ledgerguard-mcp.binasta.workers.dev/mcp"]
    }
  }
}
```

**Local Stdio MCP (Direct Node 22.9+):** replace `/absolute/path/to/ledgerguard-cfo` with your clone path:
```json
{
  "mcpServers": {
    "ledgerguard-cfo-local": {
      "command": "node",
      "args": ["--experimental-strip-types", "/absolute/path/to/ledgerguard-cfo/src/mcp-server.ts"],
      "env": {
        "COINGECKO_PRO_API_KEY": "YOUR_ANALYST_KEY"
      }
    }
  }
}
```

---

*Market & on-chain data provided by [CoinGecko API](https://www.coingecko.com/en/api).*
