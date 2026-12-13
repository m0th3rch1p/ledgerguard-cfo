# LedgerGuard MCP — Zero-Hallucination Solana Squads v4 Treasury & Exit-Depth Auditor

> **Built specifically for CoinGecko *Long Tail: AI Agents* Track Idea #3 ("Treasury agent for Squads multisigs"):** Inspects Solana DAO, Squads v4 Vault 0, and SME treasuries via CoinGecko's **December 1, 2026 Solana Wallets API** (`/balances`, `/pnl`, `/transfers`), stress-tests realizable exit liquidity across **$10K / $50K / $250K** via Jupiter quotes, checks **Token-2022 `ScaledUiAmountConfig` (`xStocks`)** and `permanentDelegate` extensions directly on Solana RPC, and emits an **atomic unsigned Solana v0 `VersionedTransaction`** bundling **Squads v4 (`vaultTransactionCreate` + `proposalCreate`)** with a deterministic **≤566-byte SHA-256 SPL Memo v2** verdict stamp.

- **Track:** CoinGecko *Long Tail* Hackathon — **AI Agents**
- **Live Verifier, Remote Stateless HTTP MCP & Solana Actions:** `https://ledgerguard-mcp.binasta.workers.dev`
  - Remote MCP Endpoint: `POST https://ledgerguard-mcp.binasta.workers.dev/mcp`
  - Solana Actions Manifest: `GET https://ledgerguard-mcp.binasta.workers.dev/actions.json`
- **Security Hardening:** Pinned to **`@modelcontextprotocol/sdk@^1.32.2`** (immune to **CVE-2026-25536**) with zero private keys on server and strict per-request stateless isolation.
- **Demo Video (≤ 3:00):** `[ATTACH_PUBLIC_DEMO_VIDEO_URL]`

---

## Why LedgerGuard Separates From Generic Token-DD Wrappers

| Capability | Typical Hackathon Token-DD Bot | LedgerGuard MCP |
|---|---|---|
| **CoinGecko Dec 1 Solana Wallets API** (`/balances`, `/pnl`, `/transfers`) | Omitted | Full live multi-holding NAV, PnL & 7d SPL burn telemetry |
| **Token-2022 `xStocks` & Control Checks** | Basic SPL only | Inspects `mintAuthority`, `freezeAuthority`, `permanentDelegate` & `ScaledUiAmountConfig` |
| **Multi-Size Exit Depth ($10K/$50K/$250K)** | Single spot price | Live 3-tier Jupiter quote stress test + reserve bound fallback |
| **Squads v4 Multisig Execution** | Read-only chat | Atomic unsigned `vaultTransactionCreate` + `proposalCreate` + clickable `app.squads.so` URL |
| **On-Chain Verifiable Proof** | Off-chain text | Deterministic key-sorted JSON **SPL Memo v2** (≤566B) with **SHA-256 `ev_sha256`** evidence digest |
| **Real-Time New-Token Streaming** | Polling only | Includes **CoinGecko Analyst `OnchainNewToken` (`G4`) WebSocket Sentinel** (`src/g4-sentinel.ts`) |
| **Zero-Hallucination Guarantee** | LLM guesses missing values | Every number wrapped in `{ value, source, status: "grounded" \| "unavailable" }`; refuses `PASS` when data is unavailable |

---

## How CoinGecko API is Used

| Capability | CoinGecko Analyst Endpoint | Source File |
|---|---|---|
| Solana Wallet SPL & Native Balances *(Dec 1 Analyst)* | `GET /api/v3/onchain/wallets/{address}/balances?networks=solana` | `src/treasury-auditor.ts`, `src/worker.ts` |
| Solana Wallet Realized & Unrealized PnL *(Analyst)* | `GET /api/v3/onchain/wallets/{address}/pnl?networks=solana` | `src/treasury-auditor.ts`, `src/worker.ts` |
| Solana 7-Day SPL Token Transfers *(Dec 1 Analyst)* | `GET /api/v3/onchain/networks/solana/wallets/{address}/transfers` | `src/worker.ts` |
| Token Price, FDV, 24h Volume & DEX Reserves | `GET /api/v3/onchain/networks/solana/tokens/{address}` | `src/treasury-auditor.ts`, `src/worker.ts` |
| Token GT Security Score & Metadata | `GET /api/v3/onchain/networks/solana/tokens/{address}/info` | `src/treasury-auditor.ts`, `src/worker.ts` |
| Top-40 Solana Holder Concentration *(Analyst)* | `GET /api/v3/onchain/networks/solana/tokens/{address}/top_holders` | `src/treasury-auditor.ts`, `src/worker.ts` |
| Real-Time Launchpad & Graduated Token Stream *(Analyst)* | `wss://stream.coingecko.com/v1` (`OnchainNewToken` G4 channel) | `src/g4-sentinel.ts` |

*Market & on-chain data provided by [CoinGecko API](https://www.coingecko.com/en/api).*

---

## How Solana is Used

- **Squads v4 Multisig Proposals (`@sqds/multisig`):** Derives `vaultPda`, `transactionPda`, and `proposalPda`, fetches live `transactionIndex`, and compiles an atomic unsigned Solana v0 `VersionedTransaction` combining `vaultTransactionCreate` + `proposalCreate` + `SPL Memo v2` (`src/squads-proposal.ts`).
- **Solana RPC Token-2022 & Authority Inspection:** Live `getAccountInfo (jsonParsed)` queries for `mintAuthority`, `freezeAuthority`, `permanentDelegate`, and `xStocks` `scaledUiAmountConfig` (`src/treasury-auditor.ts`, `src/worker.ts`).
- **SPL Memo v2 (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`):** Canonical key-sorted JSON verdicts with SHA-256 `ev_sha256` under the 566-byte unsigned limit (`src/squads-proposal.ts`, `src/solana-attest.ts`).
- **Solana Actions / Blinks:** Serves `/actions.json` and `/api/actions/attest`.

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
npm run cli -- token JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN
npm run cli -- treasury 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU
# Requires COINGECKO_PRO_API_KEY (Analyst+):
npm run watch:g4
```

### 3. Plug Into Claude Desktop / Cursor (`claude_desktop_config.json`)
**Remote HTTP MCP (zero local install):**
```json
{
  "mcpServers": {
    "ledgerguard": {
      "url": "https://ledgerguard-mcp.binasta.workers.dev/mcp"
    }
  }
}
```
**Local Stdio MCP (includes Squads v4 proposal tool):**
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
