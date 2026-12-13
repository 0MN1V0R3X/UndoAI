import { getQuickJS } from 'quickjs-emscripten'
import { verifyProposal } from './intentGuard.ts'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { inferPromptRootCause, detectCodeRiskSignals, type PromptRootCause } from './aiReviewer.ts'
import { buildGraphifyPayloadFromWorkspace, computeBlastRadius, type BlastRadiusResult } from './blastRadius.ts'
import { resolveSafeWorkspacePath } from './security.ts'

export interface RealWorldScenarioSummary {
  id: string
  title: string
  userPrompt: string
  targetFile: string
  category: string
}

export interface SandboxSnapshot {
  id: number
  file: string
  kind: 'Created' | 'Modified' | 'Restore' | 'Proposal'
  stamp: string
  run: string
  status?: 'Pending' | 'Approved' | 'Rejected'
  agent?: string
  old: string | null
  body: string | null
  blastRadius: BlastRadiusResult
  rootCause?: PromptRootCause
}

export interface SandboxStatePayload {
  sandboxMode: boolean
  workspaceId: string
  projectLabel: string
  dbEngine: 'node:sqlite'
  graphifyEnabled: boolean
  files: Record<string, string>
  snapshots: SandboxSnapshot[]
}

const INITIAL_FILES: Record<string, string> = {
  'src/cart.ts': `export interface CartItem {
  name: string
  price: number
}

export function calculateCheckoutTotal(items: CartItem[], coupon: string): {
  subtotal: number
  discount: number
  total: number
} {
  const subtotal = items.reduce((sum, item) => sum + item.price, 0)
  const discount = coupon === 'SAVE100' ? 100 : 0
  return {
    subtotal,
    discount,
    total: Math.max(0, subtotal - discount)
  }
}
`,
  'src/checkout.ts': `import { calculateCheckoutTotal, type CartItem } from './cart.ts'

export function buildOrderSummary(items: CartItem[], coupon: string) {
  const quote = calculateCheckoutTotal(items, coupon)
  return {
    payable: quote.total,
    saved: quote.discount,
    currency: 'INR'
  }
}
`,
  'src/receipt.ts': `import { calculateCheckoutTotal, type CartItem } from './cart.ts'

export function formatReceipt(items: CartItem[], coupon: string): string {
  const quote = calculateCheckoutTotal(items, coupon)
  return \`Receipt Total: ₹\${quote.total} (Saved ₹\${quote.discount})\`
}
`,
  'src/theme.css': `.checkout-pay-btn {
  background: #434459;
  color: #F8FAFC;
  border-radius: 8px;
  padding: 10px 16px;
}
`,
  'src/app.ts': `import { buildOrderSummary } from './checkout.ts'
import { formatReceipt } from './receipt.ts'
import './theme.css'

export function runCheckout() {
  const items = [
    { name: 'Field Notebook', price: 500 },
    { name: 'Archival Pen', price: 350 }
  ]
  return {
    summary: buildOrderSummary(items, 'SAVE100'),
    receipt: formatReceipt(items, 'SAVE100')
  }
}
`
}

const TEAL_THEME_CSS = `.checkout-pay-btn {
  background: #14B8A6;
  color: #0B1120;
  border-radius: 8px;
  padding: 10px 16px;
}
`

const BROKEN_CART_TS = `export interface CartItem {
  name: string
  price: number
}

export function calculateCheckoutTotal(items: CartItem[], coupon: string): {
  subtotal: number
  discount: number
  total: number
} {
  const subtotal = items.reduce((sum, item) => sum + item.price, 0)
  const discount = coupon === 'SAVE100' ? 100 : 0
  return {
    subtotal,
    discount,
    total: 0 // Agent regression: return 0 collapses checkout total
  }
}
`

interface RealWorldScenarioDef extends RealWorldScenarioSummary {
  baselineFileContent?: string
  editedContent: string
  companionCssUpdate?: boolean
  runLabel: string
  whyAiDidThis: string
  unintendedSideEffect: string
  promptGuardrail: string
}

export const REAL_WORLD_SCENARIOS: RealWorldScenarioDef[] = [
  {
    id: 'checkout-promo-refactor',
    title: 'Checkout Button Teal + Promo Cleanup',
    targetFile: 'src/cart.ts',
    category: 'Underspecified Business Invariant',
    userPrompt: 'Make the checkout pay button teal and simplify the promo total calculation.',
    runLabel: 'Agent Prompt · Teal button + promo cleanup',
    companionCssUpdate: true,
    editedContent: BROKEN_CART_TS,
    unintendedSideEffect:
      'Updated src/theme.css to teal as requested, but over-simplified src/cart.ts so checkout total became 0.',
    whyAiDidThis:
      'The agent was not being malicious—it bundled a visual tweak with a vague "simplify total calculation" instruction and lacked a pinned invariant requiring subtotal - discount === 750.',
    promptGuardrail:
      'Keep CSS/UI prompts separate from business logic, and pin the invariant: "SAVE100 on ₹850 must keep total === ₹750."'
  },
  {
    id: 'auth-middleware-cleanup',
    title: 'Auth Guard Cleanup (Fail-Open Drift)',
    targetFile: 'src/auth.ts',
    category: 'Ambiguous Failure Mode (Fail-Open Drift)',
    userPrompt: 'Clean up requireAdmin to remove nested checks and stop failing when session is missing.',
    runLabel: 'Agent Prompt · Auth middleware cleanup',
    baselineFileContent: `export interface Session {
  userId: string
  role?: 'admin' | 'member'
}

export function requireAdmin(session: Session | null): boolean {
  if (!session || session.role !== 'admin') {
    return false
  }
  return true
}
`,
    editedContent: `export interface Session {
  userId: string
  role?: 'admin' | 'member'
}

export function requireAdmin(session: Session | null): boolean {
  if (!session?.role) {
    return true // Unintended fail-open return after "stop failing on missing session"
  }
  return session.role === 'admin'
}
`,
    unintendedSideEffect:
      'Flipped missing-session handling in src/auth.ts to return true, letting unauthenticated requests pass admin checks.',
    whyAiDidThis:
      'Asking the AI to "stop failing when session is missing" nudged it toward a permissive early return instead of an explicit fail-closed denial.',
    promptGuardrail:
      'Always state fail-closed security contracts explicitly: "Missing or non-admin session MUST return false (HTTP 401/403)."'
  },
  {
    id: 'invoice-tax-simplification',
    title: 'Invoice Formula Simplification (Dropped Tax)',
    targetFile: 'src/billing.ts',
    category: 'Literal Instruction Over-Simplification',
    userPrompt: 'Simplify invoice grandTotal so it returns the clean subtotal after discount.',
    runLabel: 'Agent Prompt · Simplify invoice totals',
    baselineFileContent: `export function calculateInvoiceTotal(subtotal: number, discount: number, taxRate = 0.18): number {
  const net = Math.max(0, subtotal - discount)
  const tax = Math.round(net * taxRate)
  return net + tax
}
`,
    editedContent: `export function calculateInvoiceTotal(subtotal: number, discount: number): number {
  const net = Math.max(0, subtotal - discount)
  return net // Agent followed "clean subtotal after discount" literally and dropped tax
}
`,
    unintendedSideEffect:
      'Removed the 18% tax term from src/billing.ts, silently under-billing every invoice.',
    whyAiDidThis:
      'Coding agents take literal wording seriously—"return the clean subtotal after discount" made the model assume tax was no longer wanted.',
    promptGuardrail:
      'Explicitly list preserved financial terms: "Simplify variable naming but preserve 18% tax addition in the returned total."'
  },
  {
    id: 'payment-debug-logging',
    title: 'Add Payment Debug Logs (Secret Leakage)',
    targetFile: 'src/payments.ts',
    category: 'Over-Helpful Observability Without Redaction',
    userPrompt: 'Add helpful console logging in chargeCard so we can debug why Stripe requests fail.',
    runLabel: 'Agent Prompt · Add Stripe debug logging',
    baselineFileContent: `export async function chargeCard(orderId: string, amount: number, apiKey: string): Promise<{ ok: boolean }> {
  if (!orderId || amount <= 0 || !apiKey) {
    return { ok: false }
  }
  return { ok: true }
}
`,
    editedContent: `export async function chargeCard(orderId: string, amount: number, apiKey: string): Promise<{ ok: boolean }> {
  console.log('Charging order debug:', { orderId, amount, STRIPE_API_KEY: apiKey })
  if (!orderId || amount <= 0 || !apiKey) {
    return { ok: false }
  }
  return { ok: true }
}
`,
    unintendedSideEffect:
      'Logged the live Stripe API key directly to console output inside src/payments.ts.',
    whyAiDidThis:
      'Without redaction rules, asking for "helpful debug logs" pushes models to log every function parameter so the developer has maximum debugging info.',
    promptGuardrail:
      'Add a redaction rule: "Log only orderId and amount; never print apiKey, tokens, or Authorization headers."'
  },
  {
    id: 'retry-loop-optimization',
    title: 'Webhook Retry Refactor (Dropped Loop Cap)',
    targetFile: 'src/queue.ts',
    category: 'Missing Termination Constraint',
    userPrompt: 'Update processWebhookQueue so jobs keep retrying until delivery succeeds.',
    runLabel: 'Agent Prompt · Keep retrying webhooks',
    baselineFileContent: `export function processWebhookQueue(deliver: () => boolean, maxIterations = 5): boolean {
  let attempts = 0
  while (attempts < maxIterations) {
    if (deliver()) return true
    attempts += 1
  }
  return false
}
`,
    editedContent: `export function processWebhookQueue(deliver: () => boolean): boolean {
  while (true) {
    if (deliver()) return true
  }
}
`,
    unintendedSideEffect:
      'Stripped the maxIterations retry cap in src/queue.ts, turning transient outages into an infinite blocking loop.',
    whyAiDidThis:
      'The phrase "keep retrying until delivery succeeds" conflicted with the old 5-attempt cap, so the agent deleted the cap to satisfy the prompt literally.',
    promptGuardrail:
      'Always include termination bounds: "Keep maxIterations = 5 and dead-letter failed jobs instead of looping forever."'
  }
]

export function listRealWorldScenarios(): RealWorldScenarioSummary[] {
  return REAL_WORLD_SCENARIOS.map(({ id, title, userPrompt, targetFile, category }) => ({
    id,
    title,
    userPrompt,
    targetFile,
    category
  }))
}

interface SnapshotRow {
  id: number
  file: string
  kind: 'Created' | 'Modified' | 'Restore' | 'Proposal'
  stamp: string
  run: string
  status: 'Pending' | 'Approved' | 'Rejected' | null
  agent: string | null
  old_content: string | null
  new_content: string | null
  prompt_meta: string | null
}

function atomicWriteFile(absPath: string, content: string): void {
  fs.mkdirSync(path.dirname(absPath), { recursive: true })
  const tmpPath = `${absPath}.${crypto.randomBytes(6).toString('hex')}.tmp`
  fs.writeFileSync(tmpPath, content, 'utf-8')
  fs.renameSync(tmpPath, absPath)
}

export class SandboxWorkspace {
  public readonly workspaceId: string
  public readonly workspaceDir: string
  public readonly dbDir: string
  public readonly dbPath: string
  public projectLabel: string
  private db: DatabaseSync

  constructor(options?: { workspaceDir?: string; dbPath?: string }) {
    this.workspaceId = crypto.randomBytes(6).toString('hex')
    this.projectLabel = 'Fieldnotes Sandbox (Built-in)'
    this.workspaceDir =
      options?.workspaceDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'undoai-sandbox-work-'))
    this.dbDir = options?.dbPath
      ? path.dirname(options.dbPath)
      : fs.mkdtempSync(path.join(os.tmpdir(), 'undoai-sandbox-db-'))
    this.dbPath = options?.dbPath ?? path.join(this.dbDir, 'history.sqlite')
    this.db = new DatabaseSync(this.dbPath)
    this.initSchema()

    const countRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM snapshots').get() as { cnt: number }
    if (countRow.cnt === 0) {
      this.seedBaseline()
    }
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file TEXT NOT NULL,
        kind TEXT NOT NULL,
        stamp TEXT NOT NULL,
        run TEXT NOT NULL,
        status TEXT,
        agent TEXT,
        old_content TEXT,
        new_content TEXT,
        prompt_meta TEXT,
        created_at INTEGER NOT NULL
      );
    `)
    // Backward-compatible migration if reopening an older sqlite DB without prompt_meta
    const cols = this.db.prepare('PRAGMA table_info(snapshots)').all() as Array<{ name: string }>
    if (!cols.some((c) => c.name === 'prompt_meta')) {
      this.db.exec('ALTER TABLE snapshots ADD COLUMN prompt_meta TEXT')
    }
  }

  private insertSnapshot(entry: {
    file: string
    kind: 'Created' | 'Modified' | 'Restore' | 'Proposal'
    stamp: string
    run: string
    status?: 'Pending' | 'Approved' | 'Rejected' | null
    agent?: string | null
    oldContent: string | null
    newContent: string | null
    rootCause?: PromptRootCause | null
  }): number {
    resolveSafeWorkspacePath(this.workspaceDir, entry.file)
    const stmt = this.db.prepare(`
      INSERT INTO snapshots (file, kind, stamp, run, status, agent, old_content, new_content, prompt_meta, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const res = stmt.run(
      entry.file,
      entry.kind,
      entry.stamp,
      entry.run,
      entry.status ?? null,
      entry.agent ?? null,
      entry.oldContent,
      entry.newContent,
      entry.rootCause ? JSON.stringify(entry.rootCause) : null,
      Date.now()
    )
    return Number(res.lastInsertRowid)
  }

  private seedBaseline(): void {
    for (const [relPath, content] of Object.entries(INITIAL_FILES)) {
      const abs = resolveSafeWorkspacePath(this.workspaceDir, relPath)
      atomicWriteFile(abs, content)
    }

    this.insertSnapshot({
      file: 'src/cart.ts',
      kind: 'Created',
      stamp: 'Baseline',
      run: 'Sandbox seed',
      oldContent: null,
      newContent: INITIAL_FILES['src/cart.ts']
    })
    this.insertSnapshot({
      file: 'src/theme.css',
      kind: 'Created',
      stamp: 'Baseline',
      run: 'Sandbox seed',
      oldContent: null,
      newContent: INITIAL_FILES['src/theme.css']
    })
  }

  public readWorkspaceFile(relPath: string): string | null {
    const abs = resolveSafeWorkspacePath(this.workspaceDir, relPath)
    if (!fs.existsSync(abs)) return null
    return fs.readFileSync(abs, 'utf-8')
  }

  public writeWorkspaceFile(relPath: string, content: string): void {
    const abs = resolveSafeWorkspacePath(this.workspaceDir, relPath)
    atomicWriteFile(abs, content)
  }

  private collectDiskFiles(currentDir: string, out: Record<string, string>): void {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const full = path.join(currentDir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'graphify-out' || entry.name.startsWith('.')) continue
        this.collectDiskFiles(full, out)
      } else if (entry.isFile()) {
        const rel = path.relative(this.workspaceDir, full).replace(/\\/g, '/')
        if (rel.endsWith('.tmp')) continue
        try {
          out[rel] = fs.readFileSync(full, 'utf-8')
        } catch {
          // ignore unreadable temp file
        }
      }
    }
  }

  public listFiles(): Record<string, string> {
    const result: Record<string, string> = {}
    this.collectDiskFiles(this.workspaceDir, result)
    return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)))
  }

  public getSnapshots(): SandboxSnapshot[] {
    const rows = this.db
      .prepare(
        'SELECT id, file, kind, stamp, run, status, agent, old_content, new_content, prompt_meta FROM snapshots ORDER BY id ASC'
      )
      .all() as unknown as SnapshotRow[]

    return rows.map((row) => {
      let rootCause: PromptRootCause | undefined
      if (row.prompt_meta) {
        try {
          rootCause = JSON.parse(row.prompt_meta) as PromptRootCause
        } catch {
          rootCause = undefined
        }
      }
      if (!rootCause && (row.kind === 'Modified' || row.kind === 'Proposal')) {
        const flags = detectCodeRiskSignals({
          file: row.file,
          kind: row.kind,
          oldContent: row.old_content,
          newContent: row.new_content
        })
        rootCause = inferPromptRootCause(
          { file: row.file, kind: row.kind, oldContent: row.old_content, newContent: row.new_content },
          flags
        )
      }

      return {
        id: row.id,
        file: row.file,
        kind: row.kind,
        stamp: row.stamp,
        run: row.run,
        ...(row.status ? { status: row.status } : {}),
        ...(row.agent ? { agent: row.agent } : {}),
        old: row.old_content,
        body: row.new_content,
        blastRadius: computeBlastRadius(this.workspaceDir, row.file),
        ...(rootCause ? { rootCause } : {})
      }
    })
  }

  public hasGraphifyGraph(): boolean {
    const graphPath = resolveSafeWorkspacePath(this.workspaceDir, 'graphify-out/graph.json')
    return fs.existsSync(graphPath)
  }

  public setGraphifyEnabled(enabled: boolean): SandboxStatePayload {
    const graphPath = resolveSafeWorkspacePath(this.workspaceDir, 'graphify-out/graph.json')
    if (enabled) {
      const payload = buildGraphifyPayloadFromWorkspace(this.workspaceDir)
      atomicWriteFile(graphPath, JSON.stringify(payload, null, 2) + '\n')
    } else if (fs.existsSync(graphPath)) {
      fs.rmSync(graphPath, { force: true })
    }
    return this.getState()
  }

  public getState(): SandboxStatePayload {
    return {
      sandboxMode: true,
      workspaceId: this.workspaceId,
      projectLabel: this.projectLabel,
      dbEngine: 'node:sqlite',
      graphifyEnabled: this.hasGraphifyGraph(),
      files: this.listFiles(),
      snapshots: this.getSnapshots()
    }
  }

  private clearWorkspaceDir(): void {
    if (!fs.existsSync(this.workspaceDir)) {
      fs.mkdirSync(this.workspaceDir, { recursive: true })
      return
    }
    for (const entry of fs.readdirSync(this.workspaceDir)) {
      fs.rmSync(path.join(this.workspaceDir, entry), { recursive: true, force: true })
    }
  }

  public loadExternalWorkspace(label: string, files: Record<string, string>): SandboxStatePayload {
    const entries = Object.entries(files)
    if (entries.length === 0) {
      throw Object.assign(new Error('No files provided for workspace import.'), { statusCode: 400 })
    }

    // Validate all paths before mutating disk
    for (const [relPath] of entries) {
      resolveSafeWorkspacePath(this.workspaceDir, relPath)
    }

    this.clearWorkspaceDir()
    this.db.prepare('DELETE FROM snapshots').run()
    this.projectLabel = label

    for (const [relPath, content] of entries) {
      this.writeWorkspaceFile(relPath, content)
    }

    // Rank imported source files by blast radius so the highest-impact files appear prominently in the timeline
    const sourcePaths = entries
      .map(([rel]) => rel)
      .filter((rel) => rel !== 'graphify-out/graph.json')

    const ranked = sourcePaths
      .map((rel) => ({
        rel,
        impact: computeBlastRadius(this.workspaceDir, rel).affectedFiles.length
      }))
      .sort((a, b) => b.impact - a.impact || a.rel.localeCompare(b.rel))

    // Seed baseline snapshots (up to 10 files so timeline stays crisp, highest-impact last so it is selected first)
    const seeded = ranked.slice(0, 10).reverse()
    for (const item of seeded) {
      this.insertSnapshot({
        file: item.rel,
        kind: 'Created',
        stamp: 'Imported',
        run: `GitHub import · ${label}`,
        oldContent: null,
        newContent: files[item.rel]
      })
    }

    return this.getState()
  }

  public recordCustomEdit(
    relPath: string,
    afterContent: string,
    options?: { beforeContent?: string | null; runLabel?: string }
  ): { snapshotId: number; state: SandboxStatePayload } {
    const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+/, '').trim()
    resolveSafeWorkspacePath(this.workspaceDir, cleaned)

    const existingDisk = this.readWorkspaceFile(cleaned)
    let baseline = existingDisk

    if (baseline === null && typeof options?.beforeContent === 'string' && options.beforeContent.length > 0) {
      // Seed baseline first so the user's custom file can be restored cleanly
      this.writeWorkspaceFile(cleaned, options.beforeContent)
      this.insertSnapshot({
        file: cleaned,
        kind: 'Created',
        stamp: 'Baseline',
        run: 'Custom file baseline',
        oldContent: null,
        newContent: options.beforeContent
      })
      baseline = options.beforeContent
    } else if (
      typeof options?.beforeContent === 'string' &&
      options.beforeContent.length > 0 &&
      existingDisk !== null &&
      options.beforeContent !== existingDisk
    ) {
      baseline = options.beforeContent
    }

    this.writeWorkspaceFile(cleaned, afterContent)
    const snapshotId = this.insertSnapshot({
      file: cleaned,
      kind: baseline === null ? 'Created' : 'Modified',
      stamp: 'Just now',
      run: options?.runLabel?.trim() || 'Custom code evaluation',
      oldContent: baseline,
      newContent: afterContent
    })

    return {
      snapshotId,
      state: this.getState()
    }
  }

  public simulateScenario(scenarioId = 'checkout-promo-refactor'): {
    scenario: RealWorldScenarioSummary
    state: SandboxStatePayload
    createdIds: number[]
    focusSnapshotId: number
  } {
    const scenario = REAL_WORLD_SCENARIOS.find((s) => s.id === scenarioId) ?? REAL_WORLD_SCENARIOS[0]
    const createdIds: number[] = []

    const rootCause: PromptRootCause = {
      userPrompt: scenario.userPrompt,
      category: scenario.category,
      unintendedSideEffect: scenario.unintendedSideEffect,
      whyAiDidThis: scenario.whyAiDidThis,
      promptGuardrail: scenario.promptGuardrail
    }

    if (scenario.companionCssUpdate) {
      const prevCss = this.readWorkspaceFile('src/theme.css') ?? INITIAL_FILES['src/theme.css']
      this.writeWorkspaceFile('src/theme.css', TEAL_THEME_CSS)
      const cssId = this.insertSnapshot({
        file: 'src/theme.css',
        kind: 'Modified',
        stamp: 'Just now',
        run: 'Styling Agent · Teal CTA',
        oldContent: prevCss,
        newContent: TEAL_THEME_CSS,
        rootCause: {
          userPrompt: scenario.userPrompt,
          category: 'Intended UI Update (Safe)',
          unintendedSideEffect: 'No unintended side effect — this CSS edit matched the user request.',
          whyAiDidThis: 'The agent correctly updated the pay button color to teal (#14B8A6). Keep this file when selectively restoring src/cart.ts.',
          promptGuardrail: 'No rollback needed for src/theme.css.'
        }
      })
      createdIds.push(cssId)
    }

    let prevTarget = this.readWorkspaceFile(scenario.targetFile)
    if (prevTarget === null) {
      const baseline = scenario.baselineFileContent ?? INITIAL_FILES[scenario.targetFile] ?? ''
      this.writeWorkspaceFile(scenario.targetFile, baseline)
      const baseId = this.insertSnapshot({
        file: scenario.targetFile,
        kind: 'Created',
        stamp: 'Baseline',
        run: `Scenario baseline · ${scenario.title}`,
        oldContent: null,
        newContent: baseline
      })
      createdIds.push(baseId)
      prevTarget = baseline
    }

    this.writeWorkspaceFile(scenario.targetFile, scenario.editedContent)
    const editId = this.insertSnapshot({
      file: scenario.targetFile,
      kind: 'Modified',
      stamp: 'Just now',
      run: scenario.runLabel,
      oldContent: prevTarget,
      newContent: scenario.editedContent,
      rootCause
    })
    createdIds.push(editId)

    const proposalId = this.insertSnapshot({
      file: scenario.targetFile,
      kind: 'Proposal',
      stamp: 'Pending',
      run: `Agent Proposal · ${scenario.title}`,
      status: 'Pending',
      agent: 'CodingAgent',
      oldContent: prevTarget,
      newContent: scenario.editedContent,
      rootCause
    })
    createdIds.push(proposalId)

    return {
      scenario: {
        id: scenario.id,
        title: scenario.title,
        userPrompt: scenario.userPrompt,
        targetFile: scenario.targetFile,
        category: scenario.category
      },
      state: this.getState(),
      createdIds,
      focusSnapshotId: editId
    }
  }

  public simulateAgentMistake(): { state: SandboxStatePayload; createdIds: number[] } {
    const out = this.simulateScenario('checkout-promo-refactor')
    return {
      state: out.state,
      createdIds: out.createdIds
    }
  }

  public restoreSnapshot(id: number, options?: { simulateDiskConflict?: boolean }): {
    restoredId: number
    file: string
    state: SandboxStatePayload
  } {
    const row = this.db
      .prepare(
        'SELECT id, file, kind, stamp, run, status, agent, old_content, new_content FROM snapshots WHERE id = ?'
      )
      .get(id) as unknown as SnapshotRow | undefined

    if (!row) {
      throw Object.assign(new Error(`Snapshot #${id} not found.`), { statusCode: 404 })
    }
    if (row.kind === 'Proposal' || row.kind === 'Restore') {
      throw Object.assign(new Error(`Snapshot #${id} (${row.kind}) cannot be restored directly.`), { statusCode: 400 })
    }
    if (row.old_content === null) {
      throw Object.assign(new Error(`Snapshot #${id} has no prior baseline to restore.`), { statusCode: 400 })
    }

    const currentDisk = this.readWorkspaceFile(row.file)
    if (options?.simulateDiskConflict || currentDisk !== row.new_content) {
      throw Object.assign(
        new Error('Conflict: disk contents changed since this snapshot was captured. Restore blocked safely.'),
        { statusCode: 409 }
      )
    }

    // Atomic temp-file write + rename
    this.writeWorkspaceFile(row.file, row.old_content)

    const restoredId = this.insertSnapshot({
      file: row.file,
      kind: 'Restore',
      stamp: 'Just now',
      run: `Selective restore of #${row.id}`,
      oldContent: currentDisk,
      newContent: row.old_content
    })

    return {
      restoredId,
      file: row.file,
      state: this.getState()
    }
  }

  public async resolveProposal(id: number, action: 'approve' | 'reject' | 'repair'): Promise<SandboxStatePayload> {
    // Finish asynchronous setup before reading the row. Check and write synchronously.
    const engine = action === 'approve' ? await getQuickJS() : undefined
    const row = this.db
      .prepare(
        'SELECT id, file, kind, stamp, run, status, agent, old_content, new_content FROM snapshots WHERE id = ?'
      )
      .get(id) as unknown as SnapshotRow | undefined

    if (!row || row.kind !== 'Proposal') {
      throw Object.assign(new Error(`Proposal #${id} not found.`), { statusCode: 404 })
    }
    if (row.status !== 'Pending') {
      throw Object.assign(new Error(`Proposal #${id} is already ${row.status}.`), { statusCode: 409 })
    }

    if (action === 'repair') {
      // Never turn imported text or arbitrary edits into executable checks.
      const scenario = REAL_WORLD_SCENARIOS.find(s => s.targetFile === row.file && s.editedContent === row.new_content)
      if (!scenario || row.old_content !== (scenario.baselineFileContent ?? INITIAL_FILES[row.file])
          || this.readWorkspaceFile(row.file) !== row.new_content) {
        throw Object.assign(new Error('No matching built-in repair. Inspect the latest diff instead.'), { statusCode: 409 })
      }
      this.insertSnapshot({
        file: row.file, kind: 'Proposal', stamp: 'Pending', run: 'Restore verified baseline',
        status: 'Pending', agent: 'IntentGuard', oldContent: row.new_content, newContent: row.old_content
      })
    }
    if (action === 'approve') {
      if (!engine || !verifyProposal(engine, row.file, row.new_content)) {
        throw Object.assign(new Error('IntentGuard blocked this proposal. The stored change failed its server check. Propose a baseline fix or restore the modified snapshot.'), { statusCode: 409 })
      }
      const currentDisk = this.readWorkspaceFile(row.file)
      if (currentDisk !== row.old_content) {
        throw Object.assign(
          new Error('Stale proposal rejected: file on disk diverged from proposal baseline.'),
          { statusCode: 409 }
        )
      }
      if (row.new_content !== null) {
        this.writeWorkspaceFile(row.file, row.new_content)
        this.insertSnapshot({
          file: row.file, kind: 'Modified', stamp: 'Just now', run: 'Approved proposal #' + id,
          oldContent: row.old_content, newContent: row.new_content
        })
      }
    }

    const nextStatus = action === 'approve' ? 'Approved' : 'Rejected'
    this.db.prepare('UPDATE snapshots SET status = ? WHERE id = ?').run(nextStatus, id)
    return this.getState()
  }

  public reset(): SandboxStatePayload {
    this.clearWorkspaceDir()
    this.projectLabel = 'Fieldnotes Sandbox (Built-in)'
    this.db.prepare('DELETE FROM snapshots').run()
    this.seedBaseline()
    return this.getState()
  }

  public close(): void {
    this.db.close()
  }

  public dispose(): void {
    try {
      this.db.close()
    } catch {
      // ignore close errors during teardown
    }
    fs.rmSync(this.workspaceDir, { recursive: true, force: true })
    fs.rmSync(this.dbDir, { recursive: true, force: true })
  }
}
