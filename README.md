# LedgerGuard MCP — Autonomous Squads v4 Multisig CFO & Treasury Auditor

> **Purpose-built for CoinGecko *Long Tail: AI Agents* Track Idea #3 ("Treasury agent for Squads multisigs"):** Input any **Squads v4 Multisig PDA** (or Solana Vault/Wallet) to automatically read on-chain threshold/members/txIndex and derive **Vault 0 PDA**, ingest CoinGecko's **December 1, 2026 Solana Wallets API** (`/balances`, `/pnl`, paired 30-day `/transfers`), compute **30-day trailing burn rate & days of runway**, inspect **Token-2022 `xStocks` (`ScaledUiAmountConfig`)**, `permanentDelegate`, and `transferFeeConfig` directly via Solana RPC, price **Nominal NAV vs. Realizable Exit NAV (`haircut_bps`)** via live **Jupiter Swap V2 (`api.jup.ag/swap/v2/order`)**, and output a **single atomic unsigned Solana v0 `VersionedTransaction`** bundling **Squads v4 (`vaultTransactionCreate` + `proposalCreate`)** + a **≤566-byte canonical key-sorted SHA-256 SPL Memo v2** verdict stamp.

- **Track:** CoinGecko *Long Tail* Hackathon — **AI Agents**
- **Live Verifier, Spec-Compliant Remote HTTP MCP & Solana Actions v2.2 Blink:** `https://ledgerguard-mcp.binasta.workers.dev`
  - Remote Streamable HTTP MCP: `POST https://ledgerguard-mcp.binasta.workers.dev/mcp` *(handles `initialize`, `notifications/initialized` → `202`, `ping`, `tools/list` [4 tools], `tools/call`)*
  - Solana Actions v2.2 Blink: `GET` & `POST https://ledgerguard-mcp.binasta.workers.dev/api/actions/attest` *(with `X-Action-Version: 2.2` & `X-Blockchain-Ids`)*
  - Squads v4 Proposal Builder REST: `POST https://ledgerguard-mcp.binasta.workers.dev/api/squads/proposal`
- **Security Hardening:** Pinned to **`@modelcontextprotocol/sdk@^1.32.2`** (immune to **CVE-2026-25536**), zero private keys ever touch server or prompts, zero competitor feed misattribution.
- **Demo Video (≤ 3:00):** `[ATTACH_PUBLIC_DEMO_VIDEO_URL]`

---

## Why LedgerGuard Separates From Generic Token-DD Wrappers

| Capability | Commodity Token-DD MCP | LedgerGuard MCP v2 |
|---|---|---|
| **Squads v4 Governance Resolution** | None | Reads live `SQDS4ep65...` Multisig PDA (`threshold`, `members`, `transactionIndex`) & derives Vault 0 PDA |
| **CoinGecko Dec 1 Solana Wallets API** | Omitted | Full live `/balances` (`data.attributes.balances`), `/pnl`, and paired 30-day `/transfers` burn & runway |
| **Token-2022 `xStocks` & Control Checks** | Basic SPL only | Solana RPC `mintAuthority`, `freezeAuthority`, `permanentDelegate`, `transferFeeConfig` & `ScaledUiAmountConfig` |
| **Realizable Exit NAV Haircut** | Constant-product guess or retiring v1 host | Live **Jupiter Swap V2** (`api.jup.ag/swap/v2/order`) across Vault holdings & $10K/$50K/$250K tiers |
| **Atomic Squads v4 Rebalance Proposal** | Read-only chat | Single unsigned v0 tx: `vaultTransactionCreate` + `proposalCreate` + clickable `app.squads.so` link |
| **Canonical On-Chain Verifiable Proof** | Off-chain text | Deterministic key-sorted JSON **SPL Memo v2** (≤566B unsigned) with **SHA-256 `ev_sha256`**, `nav_usd`, `exit_usd`, `haircut_bps` |
| **Real-Time New-Token Streaming** | Polling only | Includes CoinGecko Analyst **`OnchainNewToken` (`G4`) WebSocket Sentinel** (`src/g4-sentinel.ts`) |
| **Zero-Hallucination Guarantee** | LLM fills blanks | Every metric wrapped in `{ value, source, fetchedAt, status: "grounded" \| "unavailable" }` across Worker, MCP & CLI; refuses `PASS` when data is unavailable |

---

## How CoinGecko API is Used

| Capability | CoinGecko Endpoint | Source File |
|---|---|---|
| Vault SPL & Native Balances *(Dec 1 Analyst)* | `GET /api/v3/onchain/wallets/{vault}/balances?networks=solana` | `src/treasury-auditor.ts` |
| Vault Realized & Unrealized PnL *(Analyst)* | `GET /api/v3/onchain/wallets/{vault}/pnl?networks=solana` | `src/treasury-auditor.ts` |
| 30-Day SPL Transfer Burn & Runway *(Dec 1 Analyst)* | `GET /api/v3/onchain/networks/solana/wallets/{vault}/transfers?from=...&to=...` | `src/treasury-auditor.ts` |
| Token Price, FDV, 24h Volume & DEX Reserves | `GET /api/v3/onchain/networks/solana/tokens/{mint}` | `src/treasury-auditor.ts` |
| Token GT Security Score & Metadata | `GET /api/v3/onchain/networks/solana/tokens/{mint}/info` | `src/treasury-auditor.ts` |
| DEX Pool Addresses (for LP Vault Exclusion) | `GET /api/v3/onchain/networks/solana/tokens/{mint}/pools` | `src/treasury-auditor.ts` |
| Top-40 Non-LP Holder Concentration *(Analyst)* | `GET /api/v3/onchain/networks/solana/tokens/{mint}/top_holders?holders=40` | `src/treasury-auditor.ts` |
| Real-Time Launchpad & Graduated Stream *(Analyst)* | `wss://stream.coingecko.com/v1` (`OnchainNewToken` G4 channel) | `src/g4-sentinel.ts` |

*Market & on-chain data provided by [CoinGecko API](https://www.coingecko.com/en/api).*

---

## How Solana is Used

- **Squads v4 Multisig Program (`@sqds/multisig@2.1.4`):** Inspects `SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf` multisig accounts, derives `vaultPda`, `transactionPda`, and `proposalPda`, and compiles an atomic unsigned Solana v0 `VersionedTransaction` bundling `vaultTransactionCreate` + `proposalCreate` + `SPL Memo v2` (`src/squads-proposal.ts`). Runs identically on both local Node stdio MCP and Cloudflare Workers (`nodejs_compat`).
- **Solana RPC Token-2022 & Native Activity:** Live `getAccountInfo(jsonParsed)` for `mintAuthority`, `freezeAuthority`, `permanentDelegate`, `transferFeeConfig`, and `xStocks` `scaledUiAmountConfig`, plus `getSignaturesForAddress` alongside CoinGecko's SPL-only `/transfers` feed (`src/treasury-auditor.ts`).
- **Jupiter Swap V2 (`api.jup.ag/swap/v2/order`):** Real-time CLMM/DLMM/xStocks exit-liquidity pricing and 3-tier `$10K / $50K / $250K` stress testing.
- **SPL Memo v2 (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`) & Solana Actions v2.2 Blinks:** Serves `/actions.json`, `GET /api/actions/attest`, and `POST /api/actions/attest` returning live base64 unsigned v0 Memo transactions with `X-Action-Version: 2.2` and `X-Blockchain-Ids`.

---

## Quick Start & MCP Configuration

### 1. Run Deterministic Unit Tests (6/6 Offline — Zero Keys Required)
```bash
npm install
npm test
npm run typecheck
```

### 2. Run CLI or G4 WebSocket Sentinel
```bash
cp .env.example .env
# Audit a live Mainnet 2-of-3 Squads v4 Multisig PDA (auto-derives Vault 0 PDA + Jupiter Swap V2 exit haircut):
npm run cli -- treasury DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT
# Build atomic unsigned Squads v4 Proposal #4 + canonical SHA-256 SPL Memo v2 (866B v0 tx):
npm run cli -- squads-propose DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT 6n75Y54KmcNPwKfBs2qBdVLZcRr7vc7i4vNKvVUYweqZ mainnet-beta
# Audit regulated Token-2022 xStock (NVDAx) with ScaledUiAmountConfig + 3-tier exit depth:
npm run cli -- token Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh
# Requires COINGECKO_PRO_API_KEY (Analyst+):
npm run watch:g4
```

### 3. Connect MCP Clients (4 Tools)
**Claude Code (Native Remote HTTP):**
```bash
claude mcp add --transport http ledgerguard https://ledgerguard-mcp.binasta.workers.dev/mcp
```

**Claude Desktop (`claude_desktop_config.json` via `mcp-remote` bridge):**
```json
{
  "mcpServers": {
    "ledgerguard": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://ledgerguard-mcp.binasta.workers.dev/mcp"]
    }
  }
}
```

**Local Stdio MCP (Direct Node 22+):**
```json
{
  "mcpServers": {
    "ledgerguard-local": {
      "command": "node",
      "args": ["--experimental-strip-types", "/path/to/ledgerguard-mcp/src/mcp-server.ts"],
      "env": {
        "COINGECKO_PRO_API_KEY": "YOUR_ANALYST_KEY"
      }
    }
  }
}
```

---

## Screenshots

> *(Add 2–4 screenshots before submitting: (1) Live Cloudflare Judge Verifier auditing a Squads v4 Multisig/Vault with Nominal vs. Realizable Exit NAV + 30d Runway, (2) Atomic Unsigned Squads v4 + SHA-256 SPL Memo v2 proposal JSON output, (3) Claude Code / MCP Inspector executing `audit_squads_treasury` & `build_squads_rebalance_proposal`, (4) Solana Actions v2.2 Blink `POST /api/actions/attest` response.)*

*Market & on-chain data provided by [CoinGecko API](https://www.coingecko.com/en/api).*
