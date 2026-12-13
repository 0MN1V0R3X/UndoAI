# ![UndoAI](public/undoai-logo.png)

**App Bundle (`0MN1V0R3X/UndoAI`)** · [UndoAI App Icon](public/undoai-symbol.svg) · [Devfolio Submission](https://devfolio.co/projects/undoai-1774) · [Full CLI & Desktop Hub Repo (`0MN1V0R3X/UndoAI`)](https://github.com/0MN1V0R3X/UndoAI)
### Safe Recovery, Blast-Radius Intelligence & Behavioral Verification for AI Coding Agents

[![Node.js](https://img.shields.io/badge/Node.js-v24.0.0+-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org/)
[![SQLite](https://img.shields.io/badge/SQLite-Native_Node-003B57?style=for-the-badge&logo=sqlite&logoColor=white)](https://nodejs.org/api/sqlite.html)
[![TypeScript](https://img.shields.io/badge/TypeScript-5%2F7_Vite-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Docker](https://img.shields.io/badge/Docker-node:24--alpine-2496ED?style=for-the-badge&logo=docker&logoColor=white)](Dockerfile)

> [Open UndoAI](https://undoai-x.ai.studio/) | [Walkthrough](UndoAI-Walkthrough.mp4) | [Devfolio](https://devfolio.co/projects/undoai-1774)
>
> **Companion CLI & Desktop Hub**: The local git-worktree, QuickJS WASM, and Chrome/Edge Desktop Hub companion (`bin/undoai.cjs`, `undoai.cjs`) lives in [0MN1V0R3X/UndoAI](https://github.com/0MN1V0R3X/UndoAI). This repository is the standalone **Web Workbench & Cloud / AI Studio App Bundle** kept in sync with `UndoAI`.

---

## 🌟 Why UndoAI Exists

AI coding agents rarely break software cleanly. Instead, they mix **valid changes** (like updating `.checkout-pay-btn` styling to `#14B8A6`) with **silent regressions** in the same turn:
- Collapsing a `⦻850` cart subtotal and `⦻750` `SAVE100` coupon total to `⦻0` (`src/cart.ts`)
- Flipping access middleware fail-open when a session is missing (`src/auth.ts`)
- Dropping invoice tax or webhook signature verification (`src/billing.ts`, `src/payments/webhook.ts`)
- Logging sensitive API keys or removing retry loop caps (`src/payments.ts`, `src/queue.ts`)

**UndoAI** (*Test the edit. Then decide.*) solves this in a **cloud-ready Web Workbench (`server.ts`, `workbench.html`)** — paired with our local CLI & Desktop Hub in [0MN1V0R3X/UndoAI](https://github.com/0MN1V0R3X/UndoAI) — so builders catch regressions, understand *why* the agent drifted, and roll back **only** the broken file without losing good edits.

---

## 🧭 Achieved Problem-Solving Agenda (Step-by-Step Pipeline)

Every change captured in UndoAI flows through a **6-stage diagnostic & recovery pipeline** inside the **Sandbox & Recovery** workbench (`server.ts`, `src/main.ts`, `src/server/`):

### 01 · Side-by-Side Diff (`VS Code / Git View`) + Workspace Telemetry
- Compares **Original (Before)** vs **Modified (After)** line-by-line in a real `node:sqlite` ephemeral workspace (`SANDBOX_MODE=true`), or lets you **import any public GitHub repository** (`https://github.com/owner/repo`, up to 20 JS/TS/CSS files `<= 32KB` read strictly as static text) or **paste custom Before/After diffs** (`src/server/githubImport.ts`, `src/server/sandbox.ts`).
- Built-in **5 Real-World Prompt Drift Scenarios** let you replay non-deliberate agent mistakes (`checkout-promo-refactor`, `auth-middleware-cleanup`, `invoice-tax-simplification`, `payment-debug-logging`, `retry-loop-optimization`).

### 02 · Dual AI & Schema-Validated Code Review
- Inspects diffs with local **Ollama** (`granite4.2:8b` via `127.0.0.1:11434`), optional hosted **Featherless** inference (`FEATHERLESS_API_KEY`), or server-side **Gemini** structured outputs (`gemini-3.5-flash-lite` / `gemini-4-hydrogen`), enforcing a strict JSON schema (`change`, `impact`, `recommendation`, `reason`, `test`) with **single-retry repair** on malformed replies (`src/server/aiReviewer.ts`).
- When neither Ollama nor hosted API keys are configured (e.g., public zero-key cloud demos), `/api/review` degrades cleanly to **deterministic rule-based findings (`HTTP 200` + advisory, never `500`)** paired with a copy-ready expected answer (`Pass · total === 50`).

### 03 · Live Execution Simulation of Context
- Replays concrete inputs against the Before baseline vs After candidate (`src/diffAndContext.ts`)—demonstrating downstream failure telemetry (`{ subtotal: 850, discount: 100, total: 750 }` vs `total: 0` **FAIL**) and live CSS swatch comparisons (`#434459` → `#14B8A6`) before code reaches production.

### 04 · Commit Severity, Damage Assessment & Downstream Blast Radius
- Computes a numeric risk severity score (e.g., `CRITICAL · 96/100`), explains concrete damage posed, and renders a **3-tier Downstream Blast Radius flow** (`Edited file` → `Direct dependents` → `Transitive dependents`).
- Powered by **`src/server/blastRadius.ts`**: consumes **`graphify-out/graph.json`** knowledge graphs automatically when present in local workspaces or public GitHub imports, and falls back transparently to static JS/TS/CSS import tracing (`source: static-fallback`).

### 05 · Safe Fix, Conflict-Checked Selective Restore & Behavioral Gates
- **Selective Atomic Restore**: Restores *only* the broken file (`src/cart.ts` → `subtotal - discount`) via temp file + atomic rename inside `node:sqlite`, preserving intended edits like `#14B8A6` button CSS in `src/theme.css` intact. Blocks unsafe overwrites on disk divergence with **`HTTP 409 Conflict`**.
- **Check Changes & ShadowOS Gate (`src/sim.ts`, `src/safeJsEval.ts`)**: Runs Playwright regression replays (`Fieldnotes Store`, `Mandir Studio` `Content-Signal` pilot, Recharts pass-rate & coverage chart) plus a 9-point `store/pricing.js` **IntentGuard** comparison using our **CSP-safe JavaScript AST evaluator** (`src/safeJsEval.ts` — zero `eval` / zero `new Function` / zero `'unsafe-eval'`).

### 06 · Prompt Root Cause & Better Prompt Guardrail
- Explains *why* the coding agent drifted non-deliberately (e.g., *Underspecified Business Invariant*, *Fail-Open Drift*, *Literal Over-Simplification*) alongside a copy-ready **Better Prompt** pinning the exact invariant so future agent turns stay safe.

---

## 🧩 Workbench Views & Local Companion Architecture

### Ask, understand, build and verify

1. **Understand** opens first. Enter a request such as "Make the checkout button teal without changing prices." Each point includes a plain explanation and its technical meaning. Clarify the scope and edit the proposed brief before copying it to your agent.
2. **Verify** compares the original goal, clarification and acceptance checks with a pasted unified diff or two file versions. Try the guided checkout example to see a visual request that also changed a price. The review only examines text. Related words and changed styles are partial evidence. Use real tests to confirm behavior.
3. **History** holds up to ten prompts, clarifications, editable briefs and checks in tab session storage. Clear them there. The sandbox timeline separately tracks simulated mistakes, manual edits, dependency impact, proposal checks and selective restores.
4. **Advanced** opens the guided examples, ShadowOS pricing exercise, evaluation results and native CLI instructions.

The optional project import replaces the temporary sandbox with a sample of public GitHub files. UndoAI lists keyword matches and dependencies from that sample. Imported files are never executed by this flow. A forecast describes possible changes, not a guarantee of how an agent will implement them.

The forecast API accepts JSON at POST /api/forecast and /api/forecast/refine with prompt, optional answer, project and allowHosted fields. Set project to true to inspect the current session. Local Ollama is preferred in auto mode. Hosted fallback to Featherless or Gemini requires explicit opt-in for the request. If unavailable, built-in guides cover sign-in, checkout, performance and interface changes, with a general checklist for other requests. Keep secrets out of prompts and submitted code.

POST /api/forecast/verify takes prompt, optional answer, checks and either diff or file, before and after fields. Submit up to 12 distinct text files, 40,000 characters total and 500 lines per file version within the 64 KB JSON limit. Binary changes and renames require separate review. Submitted changes are never applied to the project.

> Need full local filesystem watching, detached `git worktree` Playwright runs (`branch-check.cjs`), or Chrome/Edge Desktop Hub launching? See [`0MN1V0R3X/UndoAI`](https://github.com/0MN1V0R3X/UndoAI).

---

## 🏗️ System Architecture

```mermaid
flowchart TD
    User["Developer / Coding Agent"]

    subgraph CloudWorkbench["Web Workbench & Production Server (server.ts + Vite/React)"]
        UI["Workbench UI (workbench.html / src/main.ts)"]
        SafeEval["CSP-Safe JS AST Evaluator (src/safeJsEval.ts)"]
        Sec["Security Middleware (src/server/security.ts)\nCSP · CORS · Rate Limit · Path Guards"]
        Sandbox["Ephemeral Workspace (src/server/sandbox.ts)\nnode:sqlite Prepared Queries · Atomic Restore"]
        Blast["Blast Radius Engine (src/server/blastRadius.ts)\ngraphify-out/graph.json → Static Fallback"]
        GH["Static GitHub Importer (src/server/githubImport.ts)"]
        DualAI["Dual AI Reviewer (src/server/aiReviewer.ts)\nOllama → Featherless / Gemini → Rules"]
        Eval["32-Case Evaluation (evals/run-eval.mjs)"]
    end

    subgraph LocalCompanion["Companion CLI & Desktop Hub (0MN1V0R3X/UndoAI)"]
        Hub["Desktop Hub & Watcher"]
        Branch["Worktree Playwright Runner"]
        Shadow["QuickJS WASM ShadowOS"]
        LocalDB[("External SQLite History")]
    end

    User --> UI
    UI --> SafeEval
    UI -->|JSON <= 64KB| Sec
    Sec --> Sandbox
    Sec --> DualAI
    Sandbox --> Blast
    GH -->|Static Text Only| Sandbox
    Eval --> DualAI
    User -->|CLI / UndoAI.cmd| Hub
    Hub --> Branch
    Hub --> Shadow
    Hub --> LocalDB
```

---

## 🔒 Security Hardening & Invariants

The web workbench uses a separate temporary SQLite database and file tree per browser session. Tabs in the same browser profile share a session. The single-process registry supports 64 sessions, expires idle sessions after 30 minutes, and resets on restart. Use sticky routing for multiple replicas. Avoid submitting private source or secrets.

For each built-in mistake, select its pending proposal and choose **Verify & apply**. The server runs a file-specific QuickJS check on the stored candidate. **Propose baseline fix** rejects that change and stages the original built-in code for review. Verify the fix to apply it. Imported code stays outside this execution path. The browser pricing editor is an independent exercise.

The checked-in benchmark used offline rules on 10 regressions and 6 controls. This measures those fixtures only. HTTP tests are local checks. No external ArgosX score is claimed.
- **Zero `'unsafe-eval'` CSP + HSTS**: Production enforces `Strict-Transport-Security: max-age=63072000; includeSubDomains`, `Content-Security-Policy: default-src 'self'; script-src 'self'; ...; frame-ancestors 'none'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy: camera=(), microphone=(), geolocation=()` ([`src/server/security.ts`](src/server/security.ts)).
- **CORS, Payload & Rate Protection**: Same-origin CORS default with explicit `ALLOWED_ORIGIN` allow list (trailing-slash normalized), `64KB` JSON body limit, IP rate limiting on AI (`20 req/hr`) and sandbox mutations (`60 req/15m`), and `Cache-Control: no-store` on `/api/*`.
- **Path Confinement & Safe GitHub Reads**: `resolveSafeWorkspacePath()` rejects null bytes, `..` traversal, and Windows drive-letter escapes; `fetchPublicGithubFiles()` reads only public HTTPS `github.com` JS/TS/CSS/Graphify blobs (`<= 32KB`, max `20` files) as inert text without executing imported code.
- **Parameterized `node:sqlite` Queries**: Every read/write SQLite query across [`src/server/sandbox.ts`](src/server/sandbox.ts) uses prepared `?` bindings (zero raw SQL string concatenation).

---

## 📁 Project Directory Structure

```text
UndoAI/
├── server.ts                    # Express + Vite/production server (0.0.0.0:${PORT}, /health, /api/*)
├── workbench.html                   # Prompt-first Web Workbench entry point
├── metadata.json                # App bundle capability manifest
├── vite.config.ts               # Vite 8 + React/Tailwind bundler configuration
├── Dockerfile                   # Multi-stage node:24-alpine container image
├── .dockerignore                # Excludes .git, .env, DBs, tests, local artifacts
├── .env.example                 # Documented environment variable placeholders
├── public/
│   ├── undoai-logo.png          # Header brand banner (copied to dist/ during build)
│   ├── undoai-symbol.svg        # Vector app icon
│   └── favicon.ico              # Square app icon
├── src/
│   ├── main.ts                  # Web Workbench client controller & 6-stage inspector
│   ├── safeJsEval.ts            # CSP-safe synchronous + async JS AST interpreter
│   ├── sim.ts                   # ShadowOS Gate & custom Playwright spec simulator
│   ├── diffAndContext.ts        # Aligned diff engine, live context sim, severity/fix profiler
│   ├── scenarios.ts             # Check presets, baseline/buggy/fixed pricing snippets
│   ├── gemini.ts                # Client helpers for /api/gemini/* endpoints
│   ├── CheckMetricsChart.tsx    # Recharts pass-rate & coverage telemetry chart
│   ├── styles.css               # Dark workbench styles
│   └── server/
│       ├── sandbox.ts           # Ephemeral node:sqlite workspace, scenarios, restore & reset
│       ├── blastRadius.ts       # Graphify graph.json parser & static import tracer
│       ├── aiReviewer.ts        # Ollama / Featherless / Rule-based adapter + JSON retry
│       ├── githubImport.ts      # SSRF-guarded public GitHub static file loader
│       └── security.ts          # HSTS, CSP, CORS allow list, IP rate limiter & path confinement
├── evals/
│   ├── regressions.json         # 16 coding-agent regression & safe control benchmark cases
│   ├── run-eval.mjs             # Precision, recall, JSON validity & latency evaluator
│   └── latest-report.json       # Separate regression and prompt scorecards
├── tests/
│   └── undoai.test.ts           # Workbench, CSP eval, Blast Radius, AI retry & security suite
└── package.json                 # Node >=24.0.0 engine pin & App Bundle scripts
```

---

## ⚙️ Quick Start, Verification & Cloud Deployment

### Prerequisites
- **Node.js**: `v24.0.0` or higher (built-in `node:sqlite` + native TypeScript execution)
- **Browser** *(optional, for local Playwright CLI / Desktop Hub)*: Google Chrome or Microsoft Edge (`UNDOAI_BROWSER=msedge`)
- **AI Providers** *(all optional — deterministic rule-based analysis works out of the box)*: Local Ollama (`granite4.2:8b`), `FEATHERLESS_API_KEY`, or `GEMINI_API_KEY`

### 1. Run the Web Workbench Locally
```bash
git clone https://github.com/0MN1V0R3X/UndoAI.git
cd UndoAI
npm ci --ignore-scripts
cp .env.example .env

# Development mode (Vite middleware on port 3000)
npm run web

# Production mode
npm run build
NODE_ENV=production SANDBOX_MODE=true npm run web:start
```

### 2. Verification Suites
```bash
npm run lint                     # TypeScript check (tsc --noEmit)
npm run build                    # Production Vite bundle -> dist/
npm test                         # Native recovery and ShadowOS
npm run test:web                 # Web workbench, session isolation and approval checks
npm run test:production          # Build and smoke test in Chrome
npm run test:app                 # Native application comparisons
npm run test:hub                 # Hub and CLI
npm run eval                     # 16 regression cases plus 16 offline prompt and verification cases
```

### 3. Deploy via Docker (Render / Railway)
- **Runtime:** `Docker` (`node:24-alpine` via [`Dockerfile`](Dockerfile))
- **Health Check Path:** `/health`
- **Environment Variables:** `NODE_ENV=production`, `SANDBOX_MODE=true`, `AI_PROVIDER=auto` (or `off`), `PUBLIC_URL=https://undoai-x.ai.studio`, `ALLOWED_ORIGIN=https://undoai-x.ai.studio`, plus optional server-only `FEATHERLESS_API_KEY` / `GEMINI_API_KEY`.
```bash
docker build -t undoai-workbench .
docker run -p 3000:3000 -e NODE_ENV=production -e SANDBOX_MODE=true undoai-workbench
```

---

<p align="center">
  <b>UndoAI · Test the edit. Then decide.</b>
</p>
