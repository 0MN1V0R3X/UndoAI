# UndoAI

**Understand your prompt. Verify the agent's work.**

[Watch the 90-second demo](https://youtu.be/UlctEWwJxc0) · [Launch UndoAI](https://undoai-x.ai.studio/) · [Visual walkthrough](https://undoai-x.ai.studio/#how-it-works) · [HackOdisha 6.0 submission](https://devfolio.co/projects/undoai-1774)

> “Make the checkout button teal.” The button looks right. The cart total drops from 90 credits to zero. Would you check the receipt?

UndoAI helps you describe what must stay the same before a coding agent starts work. When the edits come back, it compares them with your request and shows where you still need a test.

[![Watch UndoAI catch a checkout regression on YouTube](https://i.ytimg.com/vi/UlctEWwJxc0/hqdefault.jpg)](https://youtu.be/UlctEWwJxc0)

## HackOdisha 6.0

[Pre-deadline source snapshot](https://github.com/0MN1V0R3X/UndoAI/tree/hackodisha-6.0) · [Judge Q&A](outputs/UndoAI-pitch.md) · [Evaluation report](https://github.com/0MN1V0R3X/UndoAI/blob/hackodisha-6.0/evals/latest-report.json)

The rule-based reviewer caught **7 of 8 regressions** and flagged **0 of 4 safe changes** on a separate 12-case dataset. This measures the baseline only. The report includes no trained Adaption result. The web app can use configured hosted providers with consent or work with built-in checks.

## Try the checkout example

Open [UndoAI](https://undoai-x.ai.studio/) and choose **Verify → Try a guided example → Check my changes**. You can use the example without a repository or API key.

| File | What changed | What to do |
| --- | --- | --- |
| `theme.css` | The button changed from blue to teal. | Keep the styling. |
| `cart.ts` | The calculation subtracts the entire amount instead of the discount. | Ask the agent to restore `amount - discount`. Test that 100 minus 10 gives 90. |

**See a repair in action.** Choose **Try sandbox demo**, select the pending proposal and click **Verify & apply**. IntentGuard blocks the broken calculation. Choose **Propose baseline fix**, then verify again. This separate exercise runs a built-in scenario. Pasted code stays text.

## Choose your workflow

| Goal | Start here | What you get |
| --- | --- | --- |
| Plan an edit | **Understand** | A plain-English forecast, technical notes and an editable prompt with acceptance checks |
| Review an agent's work | **Verify** | A comparison of your request with a Git diff or two versions of a file |
| Trace the impact | **History** | A timeline of sandbox edits and affected files using Graphify or the import scanner |
| Test pricing rules | **Advanced → ShadowOS** | Nine checks against a candidate pricing function |
| Work on your own machine | [Native CLI](bin/undoai.cjs) and Desktop Hub | Local snapshots, selective recovery and browser comparisons in Git worktrees |

## Run locally

Use Node.js 24 or newer. The default workflow works without a hosted model.

```bash
git clone https://github.com/0MN1V0R3X/UndoAI.git
cd UndoAI
npm ci
npm run dev
```

Open [localhost:3000](http://localhost:3000). Run `npm run doctor` to check the native setup or `npm run hub` to open the Desktop Hub.

## How the workbench reviews changes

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

The checked-in benchmark used offline rules on 10 regressions and 6 controls. This measures those fixtures only. HTTP tests are local checks.

**ArgosX Pro VibeScore 97/100** · [HackOdisha leaderboard](https://getargosx.com/events/hackodisha-6). UndoAI was tied for 13th in the provisional Pro standings on December 13, 2026. This is an event score, not an award or a guarantee of production safety.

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

### 1. Production build

```bash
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
