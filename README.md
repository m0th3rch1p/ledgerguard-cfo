# LedgerGuard CFO — Autonomous Squads v4 Multisig Treasury & Exit-NAV Proposal MCP

> **Purpose-built for CoinGecko *Long Tail: AI Agents* Track Idea #3 ("Treasury agent for Squads multisigs"):** Input any **Squads v4 Multisig PDA** (`SQDS4ep65...`) or Solana Vault to read live on-chain threshold/members/txIndex and derive **Vault 0 PDA**, ingest CoinGecko's **December 1, 2026 Solana Wallets API** (`/balances` with exact `BigInt(balance_raw)`, `/pnl`, paired UNIX 30-day `/transfers` for stablecoin burn & runway, with swaps excluded), inspect **Token-2022 `xStocks` (`ScaledUiAmountConfig`)**, `permanentDelegate`, `transferFeeConfig`, and on-chain **CLMM/DLMM/Whirlpool LP token vaults** on Solana RPC, price **Nominal NAV vs. Realizable Exit NAV (`haircut_bps`)** via live **Jupiter Swap V2 (`api.jup.ag/swap/v2/order`)**, enforce configurable **liquidity-bounded TWAP tranche guardrails** (`maxSwapHaircutBps`), render **dynamic 600×600 dark-mode SVG CFO Blink cards (`/api/card.svg`)**, stream **CoinGecko Analyst `OnchainNewToken` (`G4`)** launches, and compile an **atomic unsigned Solana v0 `VersionedTransaction`** bundling **Squads v4 (`vaultTransactionCreate` + `proposalCreate`)** + a **SHA-256 SPL Memo v2** verdict stamp strictly within the 1,232-byte Solana packet ceiling.

- **Track:** CoinGecko *Long Tail* Hackathon — **AI Agents**
- **Live Judge Verifier, 5-Tool Remote HTTP MCP & Solana Actions v2.2 Blink:** `https://ledgerguard-mcp.binasta.workers.dev`
  - Remote Streamable HTTP MCP: `POST https://ledgerguard-mcp.binasta.workers.dev/mcp` *(handles `initialize`, `notifications/initialized` → `202`, `ping`, JSON-RPC 2.0 batch arrays, `GET /mcp` → `405 Allow: POST, OPTIONS`, `tools/list` [5 tools], `tools/call`)*
  - Dynamic 600×600 SVG CFO Card: `GET https://ledgerguard-mcp.binasta.workers.dev/api/card.svg?wallet=DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT`
  - Solana Actions v2.2 Blink: `GET` & `POST https://ledgerguard-mcp.binasta.workers.dev/api/actions/attest` *(with `X-Action-Version: 2.2`, `X-Blockchain-Ids`, and live 600×600 SVG icon)*
  - Squads v4 Proposal Builder REST: `POST https://ledgerguard-mcp.binasta.workers.dev/api/squads/proposal`
- **Security Hardening:** Pinned to **`@modelcontextprotocol/sdk@^1.32.2`** (immune to **CVE-2026-25536**), 45s Cloudflare edge caching (`caches.default`), zero private keys ever touch server or prompts, zero competitor feed misattribution.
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
| 30-Day SPL Transfer Burn & Runway *(Dec 1 Analyst)* | `GET /api/v3/onchain/networks/solana/wallets/{vault}/transfers?from=...&to=...` | `src/treasury-auditor.ts` |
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

### 1. Run Deterministic Unit Tests (Offline, Zero Keys Required)
```bash
npm install
npm test
npm run typecheck
```

### 2. Run CLI, Live Devnet Squads Proof, or G4 WebSocket Sentinel
```bash
cp .env.example .env
# Audit a live Mainnet 2-of-3 Squads v4 Multisig PDA (auto-derives Vault 0 PDA + Jupiter Swap V2 exit haircut + TWAP tranches):
npm run cli -- treasury DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT
# Build an unsigned Squads v4 proposal (the proposer must be a member with Initiate permission; nothing is sent):
npm run cli -- squads-propose DnbuSdzbpezu8zFajVXE6KpCM5zPjjo1pNAnDYyyPjaT 14B7i1k6CooYuuG7pVXFyed7NqekyPmwoddC6r3A5y6i mainnet-beta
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
