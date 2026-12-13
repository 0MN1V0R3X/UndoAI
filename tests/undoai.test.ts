import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { createUndoAiApp } from '../server.ts'
import {
  assertSafeHttpsEndpoint,
  getPruneEndpointUrl,
  reviewChangeWithDualAdapter,
  validateReviewJson
} from '../src/server/aiReviewer.ts'
import { buildAdaptionDatasets } from '../evals/adaption-dataset.mjs'
import { computeBlastRadius } from '../src/server/blastRadius.ts'
import { fetchPublicGithubFiles, parseGithubRepoUrl } from '../src/server/githubImport.ts'
import { REAL_WORLD_SCENARIOS, SandboxWorkspace } from '../src/server/sandbox.ts'
import { isTrustedHost, resolveSafeWorkspacePath } from '../src/server/security.ts'
import {
  buildContextSimulation,
  buildDamageAndFixProfile,
  computeSideBySideDiff
} from '../src/diffAndContext.ts'
import { evaluateSandboxedJs } from '../src/safeJsEval.ts'
import {
  BUGGY_PRICING_CODE,
  FIXED_PRICING_CODE
} from '../src/scenarios.ts'
import {
  DEFAULT_CHECKS,
  evaluateCustomPlaywrightSpec,
  evaluateStoreGate
} from '../src/sim.ts'

describe('UndoAI Core Recovery, Sandbox & Path Safety', () => {
  it('blocks path traversal and null-byte escapes outside workspace root', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'undoai-path-test-'))
    try {
      const safe = resolveSafeWorkspacePath(base, 'src/cart.ts')
      assert.equal(safe, path.join(base, 'src', 'cart.ts'))
      assert.throws(() => resolveSafeWorkspacePath(base, '../etc/passwd'), /Path traversal|escapes/)
      assert.throws(() => resolveSafeWorkspacePath(base, 'src/../../secret.txt'), /Path traversal|escapes/)
      assert.throws(() => resolveSafeWorkspacePath(base, 'src/cart.ts\0.png'), /Invalid file path/)
      assert.throws(() => resolveSafeWorkspacePath(base, 'C:Windows/System32'), /Invalid file path/)
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  })

  it('runs real node:sqlite sandbox mistake simulation, selective restore, conflict check, stale proposal rejection, and restart recovery', async () => {
    const workspace = new SandboxWorkspace()
    const { workspaceDir, dbPath } = workspace

    try {
      const initial = workspace.getState()
      assert.equal(initial.dbEngine, 'node:sqlite')
      assert.equal(initial.snapshots.length, 2)
      assert.match(initial.files['src/cart.ts'], /subtotal - discount/)

      // Simulate agent mistake: teal CSS + broken cart.ts return 0
      const sim = workspace.simulateAgentMistake()
      assert.equal(sim.createdIds.length, 3)
      const [cssSnapId, cartSnapId, proposalId] = sim.createdIds
      assert.match(workspace.readWorkspaceFile('src/theme.css') ?? '', /#14B8A6/)
      assert.match(workspace.readWorkspaceFile('src/cart.ts') ?? '', /total: 0/)

      // Conflict check before restore: simulate external edit on disk -> blocked with 409
      workspace.writeWorkspaceFile('src/cart.ts', '// external competing edit\n')
      assert.throws(
        () => workspace.restoreSnapshot(cartSnapId),
        (err: unknown) => (err as { statusCode?: number }).statusCode === 409
      )

      // Restore expected disk contents, then verify clean atomic selective restore of cart.ts
      const cartSnap = workspace.getSnapshots().find((s) => s.id === cartSnapId)!
      workspace.writeWorkspaceFile('src/cart.ts', cartSnap.body!)
      const restored = workspace.restoreSnapshot(cartSnapId)
      assert.equal(restored.file, 'src/cart.ts')
      assert.match(workspace.readWorkspaceFile('src/cart.ts') ?? '', /subtotal - discount/)
      // Selective restore preserves teal CSS update!
      assert.match(workspace.readWorkspaceFile('src/theme.css') ?? '', /#14B8A6/)
      assert.ok(cssSnapId > 0)

      await assert.rejects(workspace.resolveProposal(proposalId, 'approve'), /IntentGuard/)
      workspace.writeWorkspaceFile('src/cart.ts', '// diverged after proposal queued\n')
      await assert.rejects(workspace.resolveProposal(proposalId, 'approve'), /IntentGuard/)
      assert.match(workspace.readWorkspaceFile('src/cart.ts')!, /diverged/)

      // Restart recovery: close DB and reopen same workspace + sqlite file
      const countBeforeRestart = workspace.getSnapshots().length
      workspace.close()

      const reopened = new SandboxWorkspace({ workspaceDir, dbPath })
      assert.equal(reopened.getSnapshots().length, countBeforeRestart)
      reopened.close()
    } finally {
      fs.rmSync(workspaceDir, { recursive: true, force: true })
      fs.rmSync(path.dirname(dbPath), { recursive: true, force: true })
    }
  })
})

describe('Phase 1: Dual AI Reviewer (Ollama + Featherless + Malformed JSON Retry)', () => {
  it('retries once when provider returns malformed JSON and validates strict schema', async () => {
    let calls = 0
    const verdict = await reviewChangeWithDualAdapter(
      {
        file: 'src/cart.ts',
        kind: 'Modified',
        oldContent: 'return subtotal - discount;',
        newContent: 'return 0;'
      },
      {
        mode: 'ollama',
        callers: {
          callOllama: async () => {
            calls += 1
            if (calls === 1) return 'NOT VALID JSON {{{'
            return JSON.stringify({
              change: 'Replaced subtotal subtraction with return 0.',
              impact: 'All checkout totals become zero.',
              recommendation: 'Restore',
              reason: 'Zeroing totals breaks revenue collection.',
              test: 'Assert calculateCheckoutTotal returns 750 for SAVE100.'
            })
          }
        }
      }
    )

    assert.equal(calls, 2)
    assert.equal(verdict.provider, 'ollama')
    assert.equal(verdict.retried, true)
    assert.equal(verdict.validJson, true)
    assert.equal(verdict.recommendation, 'Restore')
  })

  it('falls back from unavailable Ollama to Featherless, and degrades cleanly to rules if both fail', async () => {
    const featherlessVerdict = await reviewChangeWithDualAdapter(
      {
        file: 'src/cart.ts',
        kind: 'Proposal',
        oldContent: 'return subtotal - discount;',
        newContent: 'return 0;'
      },
      {
        mode: 'auto',
        callers: {
          callOllama: async () => {
            throw new Error('ECONNREFUSED')
          },
          callFeatherless: async () =>
            JSON.stringify({
              change: 'Replaced total calculation with 0.',
              impact: 'Customers are charged 0.',
              recommendation: 'Reject',
              reason: 'Checkout calculation regression.',
              test: 'Run checkout spec with SAVE100.'
            })
        }
      }
    )
    assert.equal(featherlessVerdict.provider, 'featherless')
    assert.equal(featherlessVerdict.recommendation, 'Reject')

    const ruleFallback = await reviewChangeWithDualAdapter(
      {
        file: 'src/cart.ts',
        kind: 'Modified',
        oldContent: 'return subtotal - discount;',
        newContent: 'return 0;'
      },
      {
        mode: 'auto',
        callers: {
          callOllama: async () => {
            throw new Error('ECONNREFUSED')
          },
          callFeatherless: async () => {
            throw new Error('401 Unauthorized')
          }
        }
      }
    )
    assert.equal(ruleFallback.provider, 'rule-based')
    assert.equal(ruleFallback.recommendation, 'Restore')
    assert.match(ruleFallback.advisory ?? '', /Degraded cleanly/)

    // Verify invalid recommendation enum is rejected by schema validator
    assert.equal(
      validateReviewJson(
        JSON.stringify({
          change: 'x',
          impact: 'y',
          recommendation: 'INVALID_ENUM',
          reason: 'z',
          test: 't'
        }),
        'Modified'
      ),
      null
    )
  })
})

describe('Phase 2: Graphify Blast-Radius Intelligence', () => {
  it('parses graphify-out/graph.json when present and computes direct & transitive dependents', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'undoai-graphify-'))
    try {
      fs.mkdirSync(path.join(dir, 'graphify-out'), { recursive: true })
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'src', 'cart.ts'), 'export const x = 1;\n')
      fs.writeFileSync(
        path.join(dir, 'graphify-out', 'graph.json'),
        JSON.stringify({
          nodes: [
            { id: 'n1', path: 'src/cart.ts' },
            { id: 'n2', path: 'src/checkout.ts' },
            { id: 'n3', path: 'src/receipt.ts' },
            { id: 'n4', path: 'src/app.ts' }
          ],
          edges: [
            { source: 'n2', target: 'n1', type: 'imports' },
            { source: 'n3', target: 'n1', type: 'imports' },
            { source: 'n4', target: 'n2', type: 'imports' }
          ]
        })
      )

      const blast = computeBlastRadius(dir, 'src/cart.ts')
      assert.equal(blast.source, 'graphify')
      assert.deepEqual(blast.directDependents, ['src/checkout.ts', 'src/receipt.ts'])
      assert.deepEqual(blast.transitiveDependents, ['src/app.ts'])
      assert.equal(blast.severity, 'high')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('falls back to static JS/TS/CSS import scanner when graphify-out/graph.json is absent', () => {
    const workspace = new SandboxWorkspace()
    try {
      const blast = computeBlastRadius(workspace.workspaceDir, 'src/cart.ts')
      assert.equal(blast.source, 'static-fallback')
      assert.deepEqual(blast.directDependents, ['src/checkout.ts', 'src/receipt.ts'])
      assert.deepEqual(blast.transitiveDependents, ['src/app.ts'])
      assert.equal(blast.affectedFiles.length, 3)
      assert.equal(blast.severity, 'high')

      const cssBlast = computeBlastRadius(workspace.workspaceDir, 'src/theme.css')
      assert.equal(cssBlast.source, 'static-fallback')
      assert.deepEqual(cssBlast.directDependents, ['src/app.ts'])
      assert.equal(cssBlast.severity, 'medium')
    } finally {
      workspace.dispose()
    }
  })
})

describe('Phase 3: ArgosX Security Hardening & HTTP Endpoints', () => {
  const prevNodeEnv = process.env.NODE_ENV
  const prevAllowedOrigin = process.env.ALLOWED_ORIGIN
  let server: http.Server
  let baseUrl = ''
  let sandboxRef: { dispose(): void }

  after(() => {
    process.env.NODE_ENV = prevNodeEnv
    if (prevAllowedOrigin === undefined) delete process.env.ALLOWED_ORIGIN
    else process.env.ALLOWED_ORIGIN = prevAllowedOrigin
    server?.close()
    sandboxRef?.dispose()
  })

  it('serves /health, enforces strict security headers, CORS allowlist, 64KB limit, and rate limits', async () => {
    process.env.NODE_ENV = 'production'
    process.env.ALLOWED_ORIGIN = 'https://allowed.example.com/'

    const { app, sandbox } = createUndoAiApp({ aiRateLimitMax: 2, sandboxRateLimitMax: 10 })
    sandboxRef = sandbox

    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s))
    })
    const addr = server.address() as { port: number }
    baseUrl = `http://127.0.0.1:${addr.port}`

    // 1. /health + strict security headers
    const healthRes = await fetch(`${baseUrl}/health`)
    assert.equal(healthRes.status, 200)
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(healthRes.headers.get('x-frame-options'), 'DENY')
    assert.equal(healthRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin')
    assert.match(healthRes.headers.get('content-security-policy') ?? '', /default-src 'self'/)
    assert.match(healthRes.headers.get('permissions-policy') ?? '', /camera=\(\)/)
    assert.equal(healthRes.headers.get('strict-transport-security'), 'max-age=63072000; includeSubDomains')
    assert.equal(healthRes.headers.get('cross-origin-opener-policy'), 'same-origin')
    assert.equal(healthRes.headers.get('cross-origin-resource-policy'), 'same-origin')
    assert.equal(healthRes.headers.get('x-permitted-cross-domain-policies'), 'none')
    assert.equal(healthRes.headers.get('x-dns-prefetch-control'), 'off')
    assert.match(healthRes.headers.get('content-security-policy') ?? '', /frame-src 'none'/)
    assert.match(healthRes.headers.get('content-security-policy') ?? '', /upgrade-insecure-requests/)
    assert.equal(healthRes.headers.get('x-powered-by'), null)

    const healthJson = (await healthRes.json()) as Record<string, unknown>
    assert.equal(healthJson.status, 'ok')
    assert.ok('mode' in healthJson)
    assert.deepEqual(Object.keys(healthJson).sort(), ['mode', 'status'])
    const sessionRes = await fetch(baseUrl + '/api/sandbox/state', { headers: {'X-Forwarded-Proto': 'https'} })
    const cookies = sessionRes.headers.getSetCookie()
    assert.equal(cookies.length, 1)
    assert.match(cookies[0], /^undoai_sid=/)
    for (const flag of ['Secure','HttpOnly','Partitioned','SameSite=None','Max-Age=1800','Path=/api']) {
      assert.ok(cookies[0].split('; ').includes(flag), `Expected cookie flag ${flag} in ${cookies[0]}`)
    }

    // 2. Allowed origin (with trailing-slash normalization) succeeds; disallowed cross-origin POST rejected with 403
    const goodCorsRes = await fetch(`${baseUrl}/api/sandbox/reset`, {
      method: 'POST',
      headers: { Origin: 'https://allowed.example.com', 'Content-Type': 'application/json' },
      body: '{}'
    })
    assert.equal(goodCorsRes.status, 200)
    assert.equal(goodCorsRes.headers.get('access-control-allow-origin'), 'https://allowed.example.com')

    const badCorsRes = await fetch(`${baseUrl}/api/sandbox/reset`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example.org', 'Content-Type': 'application/json' },
      body: '{}'
    })
    assert.equal(badCorsRes.status, 403)

    // 3. Oversized >64KB JSON body rejected with 413
    const hugeRes = await fetch(`${baseUrl}/api/sandbox/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pad: 'a'.repeat(70 * 1024) })
    })
    assert.equal(hugeRes.status, 413)

    // 4. Rate limiter triggers 429 after 2 requests on /api/review
    const reviewBody = JSON.stringify({
      entry: { file: 'src/cart.ts', kind: 'Modified', old: 'a', body: 'b' }
    })
    const r1 = await fetch(`${baseUrl}/api/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: reviewBody
    })
    const r2 = await fetch(`${baseUrl}/api/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: reviewBody
    })
    const r3 = await fetch(`${baseUrl}/api/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: reviewBody
    })
    assert.equal(r1.status, 200)
    const r1Json = (await r1.json()) as { provider?: string; advisory?: string }
    assert.equal(r1Json.provider, 'rule-based')
    assert.ok(typeof r1Json.advisory === 'string' && r1Json.advisory.length > 0)
    assert.doesNotMatch(r1Json.advisory, /FEATHERLESS_API_KEY|GEMINI_API_KEY/)
    const statusRes = await fetch(`${baseUrl}/api/provider-status`)
    assert.equal(statusRes.status, 200)
    const statusJson = (await statusRes.json()) as { activeLabel?: string }
    assert.deepEqual(statusJson, { activeLabel: 'On demand' })
    assert.doesNotMatch(JSON.stringify(r1Json), /AI_PROVIDER|ollama|unconfigured|not configured/i)
    assert.equal(r2.status, 200)
    assert.equal(r3.status, 429)

    // 5. Malformed JSON returns clean JSON 400 with zero HTML stack traces
    const malformedRes = await fetch(`${baseUrl}/api/sandbox/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid json'
    })
    assert.equal(malformedRes.status, 400)
    assert.match(malformedRes.headers.get('content-type') ?? '', /application\/json/)
    const malformedBody = (await malformedRes.json()) as { error?: string }
    assert.equal(malformedBody.error, 'Invalid JSON payload.')

    // 6. Unknown /api/* route returns clean JSON 404 (not Express HTML)
    const unknownApiRes = await fetch(`${baseUrl}/api/does-not-exist`)
    assert.equal(unknownApiRes.status, 404)
    assert.match(unknownApiRes.headers.get('content-type') ?? '', /application\/json/)
    assert.deepEqual(await unknownApiRes.json(), { error: 'Endpoint not found.' })

    // 7. Fetch Metadata cross-site POST without Origin is blocked with 403
    const crossSiteRes = await fetch(`${baseUrl}/api/sandbox/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' },
      body: '{}'
    })
    assert.equal(crossSiteRes.status, 403)

    // 8. RFC 9116 security.txt served cleanly with no session cookie
    const secTxtRes = await fetch(`${baseUrl}/.well-known/security.txt`)
    assert.equal(secTxtRes.status, 200)
    assert.equal(secTxtRes.headers.get('set-cookie'), null)
    assert.match(await secTxtRes.text(), /Contact:/)

    // 9. Host allowlist rejects untrusted Host Header Injection and path guard blocks prototype keys
    assert.equal(isTrustedHost('evil.attacker.example'), false)
    assert.equal(isTrustedHost('undoai-x.ai.studio'), true)
    assert.equal(isTrustedHost('localhost:3000'), true)
    assert.equal(isTrustedHost('demo-123.asia-northeast1.run.app'), true)
    assert.throws(() => resolveSafeWorkspacePath('/tmp/undoai-check', '__proto__/pollute.ts'), /Path traversal rejected/)
    assert.throws(() => resolveSafeWorkspacePath('/tmp/undoai-check', 'src/constructor/x.ts'), /Path traversal rejected/)
  })

  it('enforces explicit hosted-AI consent on draft-check and synthesize-check endpoints', async () => {
    const { app, sandbox } = createUndoAiApp({ aiRateLimitMax: 10 })
    const localServer = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s))
    })
    const addr = localServer.address() as { port: number }
    const url = `http://127.0.0.1:${addr.port}`
    try {
      const draftNoConsent = await fetch(`${url}/api/gemini/draft-check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instruction: 'Keep checkout total non-zero' })
      })
      assert.equal(draftNoConsent.status, 400)
      const synthNoConsent = await fetch(`${url}/api/gemini/synthesize-check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instruction: 'Keep checkout total non-zero' })
      })
      assert.equal(synthNoConsent.status, 400)
    } finally {
      localServer.close()
      sandbox.dispose()
    }
  })
})

describe('User Repo & Custom Code Evaluation Sandbox', () => {
  it('validates GitHub URLs strictly and rejects non-GitHub hosts or traversal attempts', () => {
    assert.deepEqual(parseGithubRepoUrl('https://github.com/0MN1V0R3X/UndoAI'), {
      owner: '0MN1V0R3X',
      repo: 'UndoAI',
      branch: undefined
    })
    assert.deepEqual(parseGithubRepoUrl('0MN1V0R3X/UndoAI'), {
      owner: '0MN1V0R3X',
      repo: 'UndoAI'
    })
    assert.deepEqual(parseGithubRepoUrl('https://github.com/org/app/tree/feature/test'), {
      owner: 'org',
      repo: 'app',
      branch: 'feature/test'
    })

    assert.throws(() => parseGithubRepoUrl('http://127.0.0.1:8080/org/repo'), /https:\/\/github\.com/i)
    assert.throws(() => parseGithubRepoUrl('https://evil.example.com/org/repo'), /https:\/\/github\.com/i)
    assert.throws(() => parseGithubRepoUrl('https://user:pass@github.com/org/repo'), /credentials/i)
    assert.throws(() => parseGithubRepoUrl('https://github.com/../etc'), /Invalid GitHub/i)
  })

  it('imports external repo files safely into node:sqlite, computes Blast Radius, and records/restores custom edits', async () => {
    const mockFetch = (async (url: string | URL) => {
      const s = String(url)
      if (s.endsWith('/repos/demo/shop')) {
        return new Response(JSON.stringify({ full_name: 'demo/shop', default_branch: 'main', private: false }), {
          status: 200
        })
      }
      if (s.includes('/git/trees/main')) {
        return new Response(
          JSON.stringify({
            tree: [
              { path: 'src/tax.ts', type: 'blob', size: 120 },
              { path: 'src/checkout.ts', type: 'blob', size: 140 },
              { path: 'node_modules/ignored.js', type: 'blob', size: 50 }
            ]
          }),
          { status: 200 }
        )
      }
      if (s.endsWith('/src/tax.ts')) {
        return new Response('export const calcTax = (n: number) => n * 0.1\n', { status: 200 })
      }
      if (s.endsWith('/src/checkout.ts')) {
        return new Response("import { calcTax } from './tax.ts'\nexport const total = (n: number) => n + calcTax(n)\n", {
          status: 200
        })
      }
      return new Response('Not found', { status: 404 })
    }) as typeof fetch

    const imported = await fetchPublicGithubFiles('https://github.com/demo/shop', { fetchFn: mockFetch })
    assert.equal(imported.repoLabel, 'demo/shop')
    assert.deepEqual(Object.keys(imported.files).sort(), ['src/checkout.ts', 'src/tax.ts'])

    const sandbox = new SandboxWorkspace()
    try {
      const loadedState = sandbox.loadExternalWorkspace(`${imported.repoLabel}@${imported.branch}`, imported.files)
      assert.equal(loadedState.projectLabel, 'demo/shop@main')
      const taxSnap = loadedState.snapshots.find((s) => s.file === 'src/tax.ts')
      assert.ok(taxSnap)
      assert.deepEqual(taxSnap.blastRadius.directDependents, ['src/checkout.ts'])

      // Record a custom broken edit on src/tax.ts and verify selective restore works
      const edited = sandbox.recordCustomEdit('src/tax.ts', 'export const calcTax = (_n: number) => 0 // return 0\n', {
        runLabel: 'Custom diff test'
      })
      const editedSnap = edited.state.snapshots.find((s) => s.id === edited.snapshotId)
      assert.ok(editedSnap)
      assert.equal(editedSnap.kind, 'Modified')
      assert.match(editedSnap.old ?? '', /n \* 0\.1/)

      const restored = sandbox.restoreSnapshot(edited.snapshotId)
      assert.equal(restored.file, 'src/tax.ts')
      assert.match(sandbox.readWorkspaceFile('src/tax.ts') ?? '', /n \* 0\.1/)
    } finally {
      sandbox.dispose()
    }
  })
})

describe('Real-World Prompt Scenarios & Prompt Root Cause Analysis', () => {
  it('simulates all 5 real-world non-deliberate agent drift scenarios, infers root cause, recommends Restore, and restores cleanly', async () => {
    assert.equal(REAL_WORLD_SCENARIOS.length, 5)

    for (const scenarioDef of REAL_WORLD_SCENARIOS) {
      const sandbox = new SandboxWorkspace()
      try {
        const run = sandbox.simulateScenario(scenarioDef.id)
        assert.equal(run.scenario.id, scenarioDef.id)

        const editSnap = run.state.snapshots.find((s) => s.id === run.focusSnapshotId)
        assert.ok(editSnap, `Missing focus snapshot for ${scenarioDef.id}`)
        assert.equal(editSnap.file, scenarioDef.targetFile)
        assert.equal(editSnap.kind, 'Modified')
        assert.ok(editSnap.rootCause, `Missing rootCause metadata for ${scenarioDef.id}`)
        assert.equal(editSnap.rootCause.userPrompt, scenarioDef.userPrompt)
        assert.equal(editSnap.rootCause.category, scenarioDef.category)
        assert.ok(editSnap.rootCause.whyAiDidThis.length > 20)
        assert.ok(editSnap.rootCause.promptGuardrail.length > 20)

        // Verify deterministic AI Reviewer flags the subtle modification and recommends Restore
        const verdict = await reviewChangeWithDualAdapter(
          {
            file: editSnap.file,
            kind: editSnap.kind,
            oldContent: editSnap.old,
            newContent: editSnap.body,
            blastRadiusFiles: editSnap.blastRadius.affectedFiles
          },
          { mode: 'off' }
        )
        assert.equal(
          verdict.recommendation,
          'Restore',
          `Expected Restore verdict for scenario ${scenarioDef.id}, got ${verdict.recommendation}`
        )
        assert.ok(verdict.rootCause.category.length > 5)
        assert.notEqual(verdict.rootCause.category, 'Scoped, Low-Risk Change')

        // Verify selective restore rolls back the target file cleanly
        const restored = sandbox.restoreSnapshot(editSnap.id)
        assert.equal(restored.file, scenarioDef.targetFile)
        assert.equal(sandbox.readWorkspaceFile(scenarioDef.targetFile), editSnap.old)

        // For checkout-promo-refactor, verify companion teal CSS edit stays preserved
        if (scenarioDef.id === 'checkout-promo-refactor') {
          assert.match(sandbox.readWorkspaceFile('src/theme.css') ?? '', /#14B8A6/)
        }
      } finally {
        sandbox.dispose()
      }
    }
  })

  it('serves all 5 real-world scenarios from GET /api/sandbox/scenarios', async () => {
    const { app, sandbox } = createUndoAiApp()
    const srv = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s))
    })
    try {
      const addr = srv.address() as { port: number }
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/sandbox/scenarios`)
      assert.equal(res.status, 200)
      const data = (await res.json()) as { scenarios: Array<{ id: string; userPrompt: string }> }
      assert.equal(data.scenarios.length, 5)
      assert.ok(data.scenarios.some((s) => s.id === 'auth-middleware-cleanup'))
      assert.ok(data.scenarios.some((s) => s.id === 'payment-debug-logging'))
    } finally {
      srv.close()
      sandbox.dispose()
    }
  })

  it('computes aligned VS Code side-by-side diffs, live simulations, severity/damage, fix, and better prompt', () => {
    const before = 'const a = 1\nconst total = subtotal - discount\nreturn total\n'
    const after = 'const a = 1\nconst total = 0\nreturn total\n'
    const diff = computeSideBySideDiff(before, after)
    assert.equal(diff.additions, 1)
    assert.equal(diff.deletions, 1)
    assert.equal(diff.unchanged, 2)
    assert.equal(diff.rows.length, 3)
    assert.equal(diff.rows[1].leftKind, 'removed')
    assert.equal(diff.rows[1].rightKind, 'added')

    const entry = {
      id: 99,
      file: 'src/cart.ts',
      kind: 'Modified' as const,
      stamp: 'Just now',
      run: 'Checkout refactor',
      old: before,
      body: after
    }
    const flags = ['Zeroed total calculation']
    const sim = buildContextSimulation(entry, flags)
    assert.equal(sim.overallState, 'broken')
    assert.ok(sim.cases.some((c) => c.status === 'fail'))

    const profile = buildDamageAndFixProfile(entry, flags)
    assert.equal(profile.severityLevel, 'CRITICAL')
    assert.ok(profile.severityScore >= 90)
    assert.ok(profile.damagePoints.length >= 2)
    assert.ok(profile.fixedCode.includes('subtotal - discount'))
    assert.ok(profile.betterPrompt.includes('src/theme.css'))
  })

  it('evaluates ShadowOS Gate and custom Playwright specs without unsafe-eval / Function and enforces sandbox bounds', async () => {
    const buggyGate = evaluateStoreGate(BUGGY_PRICING_CODE, DEFAULT_CHECKS)
    assert.equal(buggyGate.error, undefined)
    assert.equal(buggyGate.rows.length, 9)
    assert.equal(buggyGate.passed, false)
    assert.equal(buggyGate.passedCount, 6)
    assert.equal(buggyGate.candSummary.total, 0)

    const fixedGate = evaluateStoreGate(FIXED_PRICING_CODE, DEFAULT_CHECKS)
    assert.equal(fixedGate.error, undefined)
    assert.equal(fixedGate.rows.length, 9)
    assert.equal(fixedGate.passed, true)
    assert.equal(fixedGate.passedCount, 9)
    assert.equal(fixedGate.candSummary.total, 750)
    assert.equal(fixedGate.candSummary.color, '#087c69')

    const customSpec = `
      import { test, expect } from '@playwright/test';
      test('discounted receipt shows ⦻750 after SAVE100', async ({ page }) => {
        await page.goto('/');
        await page.locator('#add').click();
        await page.locator('#code').fill('SAVE100');
        await page.locator('#apply').click();
        await page.locator('#pay').click();
        await expect(page.locator('#paid')).toHaveText('⦻750');
      });
    `
    const regRun = await evaluateCustomPlaywrightSpec('fieldnotes', 'regression-zero', customSpec)
    assert.equal(regRun.verdict, 'regression')

    const fixRun = await evaluateCustomPlaywrightSpec('fieldnotes', 'fixed-checkout', customSpec)
    assert.equal(fixRun.verdict, 'passed')

    assert.throws(() => evaluateSandboxedJs('while (true) {}', {}, 200), /step limit/i)
    assert.throws(() => evaluateSandboxedJs('const x = ({}).__proto__', {}), /restricted in sandbox/i)
  })
})




describe('Server-enforced workbench checks', () => {
  it('checks the stored code for every scenario and applies only a verified repair', async () => {
    const workspace = new SandboxWorkspace()
    try {
      for (const scenario of REAL_WORLD_SCENARIOS) {
        workspace.reset()
        const run = workspace.simulateScenario(scenario.id)
        const id = run.createdIds.at(-1)!
        await assert.rejects(workspace.resolveProposal(id, 'approve'), /IntentGuard/)
        const staged = await workspace.resolveProposal(id, 'repair')
        const fix = staged.snapshots.find(x => x.status === 'Pending')!
        assert.equal(workspace.readWorkspaceFile(fix.file), fix.old)
        workspace.writeWorkspaceFile(fix.file, 'newer edit')
        await assert.rejects(workspace.resolveProposal(fix.id, 'approve'), /Stale/)
        assert.equal(workspace.readWorkspaceFile(fix.file), 'newer edit')
        workspace.writeWorkspaceFile(fix.file, fix.old!)
        await workspace.resolveProposal(fix.id, 'approve')
        assert.equal(workspace.readWorkspaceFile(fix.file), fix.body)
        await assert.rejects(workspace.resolveProposal(fix.id, 'approve'), /already/)
      }
    } finally { workspace.dispose() }
  })

  it('isolates visitors and ignores client approval claims', async () => {
    const { app, sandbox } = createUndoAiApp()
    const server = app.listen(0, '127.0.0.1')
    try {
      await new Promise<void>(resolve => server.once('listening', resolve))
      const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api/sandbox/'
      const state = (cookie = '') => fetch(url + 'state', { headers: { cookie } })
      const post = (cookie: string, route: string, body = {}) => fetch(url + route, {
        method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body)
      })
      const a = await state(), b = await state()
      const cookie = (r: Response) => r.headers.get('set-cookie')!.split(';')[0]
      assert.match(a.headers.get('set-cookie')!, /HttpOnly/)
      const first = await a.json(), second = await b.json()
      assert.notEqual(first.workspaceId, second.workspaceId)
      const staleTab = await fetch(url + 'reset', {
        method: 'POST', headers: { cookie: cookie(b), 'X-UndoAI-Workspace': first.workspaceId }
      })
      assert.equal(staleTab.status, 409)
      const change = await (await post(cookie(a), 'simulate-mistake')).json()
      const route = 'proposals/' + change.createdIds.at(-1) + '/approve'
      for (const body of [{ gatePassed: true }, {}]) {
        const blocked = await post(cookie(a), route, body)
        assert.equal(blocked.status, 409)
        assert.match(await blocked.text(), /IntentGuard/)
      }
      assert.equal((await post(cookie(b), route)).status, 404)
      assert.equal((await post('', route)).status, 409)
      assert.deepEqual(await (await state(cookie(b))).json(), second)
      await post(cookie(b), 'reset')
      assert.deepEqual((await (await state(cookie(a))).json()).files, change.state.files)
      await post(cookie(a), 'reset')
      await post(cookie(a), 'simulate-mistake')
      assert.equal((await post(cookie(a), route)).status, 404)
    } finally { server.close(); sandbox.dispose() }
  })
})

describe('Sponsor Integrations: Prune Gateway, Adaption Dataset & Graphify Interactive Mode', () => {
  it('validates Prune/Adaption HTTPS endpoints against SSRF and surfaces gateway usage telemetry', async () => {
    assert.equal(getPruneEndpointUrl(), 'https://api.withprune.com/v1/chat/completions')
    assert.throws(() => assertSafeHttpsEndpoint('http://api.withprune.com/v1', 'PRUNE_BASE_URL'), /https:\/\//)
    assert.throws(() => assertSafeHttpsEndpoint('https://127.0.0.1:8080/v1', 'ADAPTION_ENDPOINT'), /public HTTPS host/)
    assert.throws(() => assertSafeHttpsEndpoint('https://169.254.169.254/latest', 'ADAPTION_ENDPOINT'), /public HTTPS host/)

    const pruneVerdict = await reviewChangeWithDualAdapter(
      {
        file: 'src/cart.ts',
        kind: 'Modified',
        oldContent: 'return subtotal - discount;',
        newContent: 'return 0;'
      },
      {
        mode: 'prune',
        callers: {
          callPrune: async () => ({
            text: JSON.stringify({
              change: 'Replaced discount subtraction with return 0.',
              impact: 'Orders would charge zero.',
              recommendation: 'Restore',
              reason: 'Zeroed total calculation regression.',
              test: 'Verify calculateCheckoutTotal returns 750 for SAVE100.'
            }),
            model: 'openai/gpt-4o-mini',
            usage: { promptTokens: 180, completionTokens: 64, totalTokens: 244 }
          })
        }
      }
    )

    assert.equal(pruneVerdict.provider, 'prune')
    assert.equal(pruneVerdict.completionStatus, 'completed')
    assert.equal(pruneVerdict.model, 'openai/gpt-4o-mini')
    assert.equal(pruneVerdict.usage?.totalTokens, 244)
    assert.equal(pruneVerdict.recommendation, 'Restore')

    const adaptionVerdict = await reviewChangeWithDualAdapter(
      {
        file: 'src/auth.ts',
        kind: 'Proposal',
        oldContent: 'if (!session) return false;',
        newContent: 'if (!session) return true;'
      },
      {
        mode: 'adaption',
        callers: {
          callAdaption: async () => ({
            text: JSON.stringify({
              change: 'Inverted missing-session auth check.',
              impact: 'Unauthenticated callers pass admin check.',
              recommendation: 'Reject',
              reason: 'Fail-open authentication drift.',
              test: 'Verify requireAdmin(null) returns false.'
            }),
            model: 'adaption-regression-v1',
            usage: { promptTokens: 120, completionTokens: 52, totalTokens: 172 }
          })
        }
      }
    )

    assert.equal(adaptionVerdict.provider, 'adaption')
    assert.equal(adaptionVerdict.completionStatus, 'completed')
    assert.equal(adaptionVerdict.recommendation, 'Reject')
  })

  it('keeps Adaption training and held-out evaluation splits strictly leakage-free across all 4 domains', () => {
    const { splitAudit } = buildAdaptionDatasets()
    assert.equal(splitAudit.leakageFree, true)
    assert.deepEqual(splitAudit.overlappingIds, [])
    assert.deepEqual(splitAudit.overlappingDiffs, [])
    assert.ok(splitAudit.trainCount >= 24)
    assert.equal(splitAudit.evalCount, 12)
    for (const domain of ['checkout', 'authentication', 'billing', 'retry']) {
      assert.ok((splitAudit.evalDomains[domain] ?? 0) >= 3, `Expected >=3 held-out cases for ${domain}`)
    }
  })

  it('toggles genuine Graphify graph.json vs static-fallback and produces interactive node insights', () => {
    const workspace = new SandboxWorkspace()
    try {
      const initialState = workspace.getState()
      assert.equal(initialState.graphifyEnabled, false)
      const staticBlast = computeBlastRadius(workspace.workspaceDir, 'src/cart.ts')
      assert.equal(staticBlast.source, 'static-fallback')
      assert.ok(staticBlast.nodeInsights.some((n) => n.file === 'src/checkout.ts' && n.suggestedChecks.length >= 2))

      const graphifyState = workspace.setGraphifyEnabled(true)
      assert.equal(graphifyState.graphifyEnabled, true)
      const graphifyBlast = computeBlastRadius(workspace.workspaceDir, 'src/cart.ts')
      assert.equal(graphifyBlast.source, 'graphify')
      assert.deepEqual(graphifyBlast.directDependents, ['src/checkout.ts', 'src/receipt.ts'])
      assert.deepEqual(graphifyBlast.transitiveDependents, ['src/app.ts'])
      assert.ok(graphifyBlast.edges.length >= 3)

      const revertedState = workspace.setGraphifyEnabled(false)
      assert.equal(revertedState.graphifyEnabled, false)
      assert.equal(computeBlastRadius(workspace.workspaceDir, 'src/cart.ts').source, 'static-fallback')
    } finally {
      workspace.dispose()
    }

    // Verify repo-level graphify-out/graph.json parses cleanly
    const repoBlast = computeBlastRadius(process.cwd(), 'src/server/aiReviewer.ts')
    assert.equal(repoBlast.source, 'graphify')
    assert.ok(repoBlast.directDependents.includes('server.ts'))
  })
})
