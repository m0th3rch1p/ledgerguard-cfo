# LedgerGuard CFO — Autonomous Squads v4 Multisig Treasury & Exit-NAV Proposal MCP

> **Purpose-built for CoinGecko *Long Tail: AI Agents* Track Idea #3 ("Treasury agent for Squads multisigs"):** Input any **Squads v4 Multisig PDA** (`SQDS4ep65...`) or Solana Vault to automatically read live on-chain threshold/members/txIndex and derive **Vault 0 PDA**, ingest CoinGecko's **December 1, 2026 Solana Wallets API** (`/balances` with exact `BigInt(balance_raw)`, `/pnl`, paired UNIX 30-day `/transfers` with depleted-mint pricing for burn & runway), inspect **Token-2022 `xStocks` (`ScaledUiAmountConfig`)**, `permanentDelegate`, and `transferFeeConfig` on Solana RPC, price **Nominal NAV vs. Realizable Exit NAV (`haircut_bps`)** via live **Jupiter Swap V2 (`api.jup.ag/swap/v2/order`)**, render **dynamic 600×600 dark-mode SVG CFO Blink cards (`/api/card.svg`)**, stream **CoinGecko Analyst `OnchainNewToken` (`G4`)** launches, and output an **atomic unsigned Solana v0 `VersionedTransaction`** bundling **Squads v4 (`vaultTransactionCreate` + `proposalCreate`)** + a **≤566-byte canonical key-sorted SHA-256 SPL Memo v2** verdict stamp.

- **Track:** CoinGecko *Long Tail* Hackathon — **AI Agents**
- **Live Judge Verifier, 5-Tool Remote HTTP MCP & Solana Actions v2.2 Blink:** `https://ledgerguard-mcp.binasta.workers.dev`
  - Remote Streamable HTTP MCP: `POST https://ledgerguard-mcp.binasta.workers.dev/mcp` *(handles `initialize`, `notifications/initialized` → `202`, `ping`, `tools/list` [5 tools], `tools/call`)*
  - Dynamic 600×600 SVG CFO Card: `GET https://ledgerguard-mcp.binasta.workers.dev/api/card.svg?wallet=DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT`
  - Solana Actions v2.2 Blink: `GET` & `POST https://ledgerguard-mcp.binasta.workers.dev/api/actions/attest` *(with `X-Action-Version: 2.2`, `X-Blockchain-Ids`, and live 600×600 SVG icon)*
  - Squads v4 Proposal Builder REST: `POST https://ledgerguard-mcp.binasta.workers.dev/api/squads/proposal`
- **Security Hardening:** Pinned to **`@modelcontextprotocol/sdk@^1.32.2`** (immune to **CVE-2026-25536**), zero private keys ever touch server or prompts, zero competitor feed misattribution.
- **Demo Video (≤ 3:00):** `[ATTACH_PUBLIC_DEMO_VIDEO_URL]`

---

## Live 600×600 Vector CFO Blink Cards (Rendered Live From Mainnet Squads v4 & NVDAx xStock)

| Live 2-of-3 Mainnet Squads v4 Audit (`DnbuSdzb...PjaT`) | Regulated Token-2022 xStock Audit (`NVDAx`) |
| :---: | :---: |
| ![LedgerGuard CFO Live Squads v4 SVG Card](docs/cfo-squads-card.svg) | ![LedgerGuard CFO Live NVDAx xStock Card](docs/cfo-xstock-card.svg) |

---

## Why LedgerGuard CFO Separates From Generic Token-DD Wrappers

| Capability | Commodity Token-DD MCP | LedgerGuard CFO v2.1 |
|---|---|---|
| **Squads v4 Governance Resolution** | None | Reads live `SQDS4ep65...` Multisig PDA (`threshold`, `members`, `transactionIndex`) & derives Vault 0 PDA in 1 RPC call |
| **CoinGecko Dec 1 Solana Wallets API** | Omitted | Full `/balances` (`BigInt(balance_raw)` precision), `/pnl`, paired UNIX 30d `/transfers` + depleted-mint pricing for burn/runway |
| **Token-2022 `xStocks` & Control Checks** | Basic SPL only | Solana RPC `mintAuthority`, `freezeAuthority`, `permanentDelegate`, `transferFeeConfig` & `ScaledUiAmountConfig` (recognizes regulated xStocks like `NVDAx` without false rug `FAIL`) |
| **Realizable Exit NAV Haircut** | Constant-product guess or retiring v1 host | Live **Jupiter Swap V2** (`api.jup.ag/swap/v2/order`) across Vault holdings & $10K/$50K/$250K tiers |
| **Atomic Squads v4 Rebalance Proposal** | Read-only chat or 0-lamport no-op | Attempts compact Jupiter Swap V2 direct-route swap (`<=1232B`) or wraps a **Vault-0-signed SPL Memo v2 Governance Execution Directive** + `proposalCreate` + clickable `app.squads.so` URL |
| **Visual Agent / Blink Surface** | Raw JSON / 16px favicon | Dynamic **600×600 vector SVG CFO Card** (`/api/card.svg`) powering Solana Actions v2.2 Blinks & Web Verifier |
| **Real-Time New-Token Streaming (Tool #5)** | Polling only | **`watch_solana_new_tokens_g4`** MCP tool streaming CoinGecko Analyst **`OnchainNewToken` (`G4`)** WebSocket (with `new_pools` snapshot fallback) |
| **Zero-Hallucination Guarantee** | LLM fills blanks | Every metric wrapped in `{ value, source, fetchedAt, status: "grounded" \| "unavailable" }` across Worker, MCP & CLI; refuses `PASS` when data is unavailable |

---

## How CoinGecko API is Used

| Capability | CoinGecko Endpoint | Source File |
|---|---|---|
| Vault SPL & Native Balances *(Dec 1 Analyst)* | `GET /api/v3/onchain/wallets/{vault}/balances?networks=solana` | `src/treasury-auditor.ts` |
| Vault Realized & Unrealized PnL *(Analyst)* | `GET /api/v3/onchain/wallets/{vault}/pnl?networks=solana` | `src/treasury-auditor.ts` |
| 30-Day SPL Transfer Burn & Runway *(Dec 1 Analyst)* | `GET /api/v3/onchain/networks/solana/wallets/{vault}/transfers?from=...&to=...` | `src/treasury-auditor.ts` |
| Depleted Outflow Mint Pricing | `GET /api/v3/simple/token_price/solana` | `src/treasury-auditor.ts` |
| Token Price, FDV, 24h Volume & DEX Reserves | `GET /api/v3/onchain/networks/solana/tokens/{mint}` | `src/treasury-auditor.ts` |
| Token GT Security Score & Metadata | `GET /api/v3/onchain/networks/solana/tokens/{mint}/info` | `src/treasury-auditor.ts` |
| DEX Pool Addresses (for LP Vault Exclusion) | `GET /api/v3/onchain/networks/solana/tokens/{mint}/pools` | `src/treasury-auditor.ts` |
| Top-40 Non-LP Holder Concentration *(Analyst)* | `GET /api/v3/onchain/networks/solana/tokens/{mint}/top_holders?holders=40` | `src/treasury-auditor.ts` |
| Real-Time Launchpad & Graduated Stream *(Analyst)* | `wss://stream.coingecko.com/v1` (`OnchainNewToken` G4 channel) + `/new_pools` | `src/g4-sentinel.ts` |

*Market & on-chain data provided by [CoinGecko API](https://www.coingecko.com/en/api).*

---

## Quick Start & 5-Tool MCP Configuration

### 1. Run Deterministic Unit Tests (7/7 Offline — Zero Keys Required)
```bash
npm install
npm test
npm run typecheck
```

### 2. Run CLI, Live Devnet Squads Proof, or G4 WebSocket Sentinel
```bash
cp .env.example .env
# Audit a live Mainnet 2-of-3 Squads v4 Multisig PDA (auto-derives Vault 0 PDA + Jupiter Swap V2 exit haircut):
npm run cli -- treasury DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT
# Build atomic unsigned Squads v4 Proposal #4 + Vault-0 Rebalance Directive + SHA-256 SPL Memo v2:
npm run cli -- squads-propose DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT 6n75Y54KmcNPwKfBs2qBdVLZcRr7vc7i4vNKvVUYweqZ mainnet-beta
# Audit regulated Token-2022 xStock (NVDAx) with live ScaledUiAmountConfig + 3-tier exit depth:
npm run cli -- token Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh
# Optional live Devnet 2-of-3 Squads v4 + Negative Soundness Proof (requires Devnet SOL from faucet.solana.com):
SOLANA_DEVNET_KEYPAIR_PATH=~/.config/solana/id.json node --experimental-strip-types scripts/prove-devnet-squads.ts
# Continuous G4 WebSocket Sentinel (Analyst+):
npm run watch:g4
```

### 3. Connect MCP Clients (5 Tools)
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

**Local Stdio MCP (Direct Node 22+):**
```json
{
  "mcpServers": {
    "ledgerguard-cfo-local": {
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

*Market & on-chain data provided by [CoinGecko API](https://www.coingecko.com/en/api).*
