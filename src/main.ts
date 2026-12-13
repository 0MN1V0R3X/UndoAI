import './styles.css'
import { initFlow, setWorkspace } from './flow'
import {
  CHECK_PROJECTS,
  INITIAL_TIMELINE,
  BUGGY_PRICING_CODE,
  FIXED_PRICING_CODE,
  type BlastNodeInsight,
  type BlastRadiusSummary,
  type CandidatePreset,
  type PromptRootCauseSummary,
  type TimelineEntry
} from './scenarios'
import {
  DEFAULT_CHECKS,
  computeRiskFlags,
  evaluateCustomPlaywrightSpec,
  evaluateStoreGate,
  formatFailureExplanation,
  inspectPlaywrightSpec,
  normalizeCssColor,
  type GateEvaluation,
  type IntentCheck
} from './sim'
import {
  draftPlaywrightCheck,
  reviewSnapshot,
  synthesizeIntentCheck,
  type SupportedModel
} from './gemini'
import { renderCheckMetricsChart, type MetricRunPoint } from './CheckMetricsChart'
import {
  buildContextSimulation,
  buildDamageAndFixProfile,
  computeSideBySideDiff,
  type DamageAndFixProfile
} from './diffAndContext'

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id)
  if (!el) throw new Error(`Missing element #${id}`)
  return el as T
}

const CUSTOM_SPEC_OPTION = '__custom__'

let activeChecks: IntentCheck[] = [...DEFAULT_CHECKS]
let lastGate: GateEvaluation = evaluateStoreGate(BUGGY_PRICING_CODE, activeChecks)
let timelineEntries: TimelineEntry[] = INITIAL_TIMELINE.map((item) => ({ ...item }))
let sandboxFiles: Record<string, string> = {}
let selectedEntryId = timelineEntries[timelineEntries.length - 1].id
let lastSelectedTimelineIndex = timelineEntries.length - 1
let lastRailSignature = ''
let lastEventListSignature = ''
let lastWorkspaceFilesSignature = ''
let activeRunAbort: AbortController | null = null
let lastDraftedCode = ''
const customSpecsByProject: Record<string, string> = {}

interface RealWorldScenarioOption {
  id: string
  title: string
  userPrompt: string
  targetFile: string
  category: string
}

let realWorldScenarios: RealWorldScenarioOption[] = []

const metricsHistoryByProject: Record<string, MetricRunPoint[]> = {
  fieldnotes: [
    { label: 'Run #1', sha: '1e4a09b', successRate: 100, coverage: 78, verdict: 'passed' },
    { label: 'Run #2', sha: '2b8c31f', successRate: 100, coverage: 82, verdict: 'passed' },
    { label: 'Run #3', sha: '3d91e04', successRate: 67, coverage: 80, verdict: 'regression' },
    { label: 'Run #4', sha: '4f81a2c', successRate: 100, coverage: 86, verdict: 'passed' }
  ],
  mandir: [
    { label: 'Run #1', sha: '3a10c4e', successRate: 100, coverage: 74, verdict: 'passed' },
    { label: 'Run #2', sha: '4e52b91', successRate: 100, coverage: 79, verdict: 'passed' },
    { label: 'Run #3', sha: '5c83a12', successRate: 50, coverage: 77, verdict: 'regression' },
    { label: 'Run #4', sha: '6f2a901', successRate: 100, coverage: 84, verdict: 'passed' }
  ]
}

function getProjectMetrics(projectId: string): MetricRunPoint[] {
  if (!metricsHistoryByProject[projectId]) {
    metricsHistoryByProject[projectId] = [
      { label: 'Run #1', sha: 'init001', successRate: 100, coverage: 72, verdict: 'passed' }
    ]
  }
  return metricsHistoryByProject[projectId]
}

function refreshCheckMetricsChart(): void {
  const projectId = $<HTMLSelectElement>('projectSelect').value
  const project = CHECK_PROJECTS[projectId]
  const box = $('checkMetricsBox')
  if (!project || project.issue) {
    box.hidden = true
    return
  }
  box.hidden = false
  renderCheckMetricsChart($('checkMetricsChartRoot'), project.label, [...getProjectMetrics(projectId)])
}

type CodeLineTone = 'normal' | 'comment' | 'add' | 'warn' | 'err'

/**
 * Safely renders rich inline typography (`code`, **bold**, file paths, and function calls)
 * using pure DOM nodes (no innerHTML).
 */
function renderRichText(el: HTMLElement, raw: string): void {
  const nodes: Node[] = []
  const tokenRe =
    /`([^`]+)`|\*\*([^*]+)\*\*|([a-zA-Z_$][\w$]*\((?:[^()\n]|\([^()\n]*\)){0,160}\))|\b((?:src|store|tests|evals)\/[\w./-]+\.(?:ts|tsx|js|jsx|css|json|html))\b/g
  let lastIdx = 0
  let match: RegExpExecArray | null

  while ((match = tokenRe.exec(raw)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(document.createTextNode(raw.slice(lastIdx, match.index)))
    }
    if (match[1] !== undefined) {
      const code = document.createElement('code')
      code.className = 'rich-code'
      code.textContent = match[1]
      nodes.push(code)
    } else if (match[2] !== undefined) {
      const strong = document.createElement('strong')
      strong.className = 'rich-strong'
      strong.textContent = match[2]
      nodes.push(strong)
    } else if (match[3] !== undefined) {
      const code = document.createElement('code')
      code.className = 'rich-code'
      code.textContent = match[3]
      nodes.push(code)
    } else if (match[4] !== undefined) {
      const code = document.createElement('code')
      code.className = 'rich-code'
      code.textContent = match[4]
      nodes.push(code)
    }
    lastIdx = tokenRe.lastIndex
  }

  if (lastIdx < raw.length) {
    nodes.push(document.createTextNode(raw.slice(lastIdx)))
  }

  el.replaceChildren(...nodes)
}

interface ParsedVerificationAnswer {
  expression: string | null
  expectedAnswer: string | null
  statusLabel: string
}

function parseVerificationAnswer(testText: string, recommendation: string): ParsedVerificationAnswer {
  const cleaned = testText.replace(/^Test:\s*/i, '').trim()
  const isPositiveVerdict = /^(keep|approve)$/i.test(recommendation.trim())
  const statusLabel = isPositiveVerdict
    ? 'VERIFIED PASS CRITERIA · EXPECTED ANSWER'
    : 'SUCCESS ANSWER CHECK · EXPECTED AFTER RESTORE'

  const callMatch = /([a-zA-Z_$][\w$]*\((?:[^()\n]|\([^()\n]*\)){0,160}\))/.exec(cleaned)
  const expression = callMatch ? callMatch[1] : null

  let expectedAnswer: string | null = null
  const returnsMatch =
    /\b(?:returns?|evaluates?\s+to|equals?|produces?|shows?)\s+(?:a\s+total\s+of\s+|an?\s+amount\s+of\s+)?([^.;\n]+)/i.exec(
      cleaned
    )
  if (returnsMatch) {
    const rawExpected = returnsMatch[1].trim().replace(/\.$/, '')
    const numericTotal = /^(?:total\s+of\s+)?([₹⦻$]?\d+(?:\.\d+)?)\b/i.exec(rawExpected)
    if (numericTotal && /total/i.test(cleaned)) {
      expectedAnswer = `✓ Pass · total === ${numericTotal[1]}`
    } else if (/^(?:true|false|null|\d+(?:\.\d+)?)$/i.test(rawExpected)) {
      expectedAnswer = `✓ Pass · returns ${rawExpected}`
    } else {
      expectedAnswer = `✓ Pass · ${rawExpected}`
    }
  } else if (/without\s+writing|never\s+log|no\s+secret/i.test(cleaned)) {
    expectedAnswer = '✓ Pass · Zero secrets or API keys written to logs'
  } else if (/terminates?|does\s+not\s+hang/i.test(cleaned)) {
    expectedAnswer = '✓ Pass · Exits cleanly within max attempt bound'
  }

  return { expression, expectedAnswer, statusLabel }
}

let lastAiTestCopyText = ''
let lastFixCodeCopyText = ''
let lastBetterPromptCopyText = ''

function renderVsCodeSplitDiff(entry: TimelineEntry): void {
  const tbody = $('vscodeDiffBody')
  const diff = computeSideBySideDiff(entry.old, entry.body)
  $('diffAddedCount').textContent = `+${diff.additions}`
  $('diffRemovedCount').textContent = `-${diff.deletions}`
  $('diffFileLabel').textContent = entry.file

  if (diff.rows.length === 0) {
    const tr = document.createElement('tr')
    const td = document.createElement('td')
    td.colSpan = 6
    td.className = 'muted'
    td.style.padding = '12px'
    td.textContent = 'No diff content available for this snapshot.'
    tr.appendChild(td)
    tbody.replaceChildren(tr)
    return
  }

  tbody.replaceChildren(
    ...diff.rows.map((row) => {
      const tr = document.createElement('tr')

      const lNum = document.createElement('td')
      lNum.className = `vdiff-ln ${row.leftKind === 'removed' ? 'vdiff-cell-removed' : row.leftKind === 'empty' ? 'vdiff-cell-empty' : ''}`.trim()
      lNum.textContent = row.leftNum !== null ? String(row.leftNum) : ''

      const lSign = document.createElement('td')
      lSign.className = `vdiff-sign ${row.leftKind === 'removed' ? 'vdiff-cell-removed' : row.leftKind === 'empty' ? 'vdiff-cell-empty' : ''}`.trim()
      lSign.textContent = row.leftKind === 'removed' ? '−' : ''

      const lCode = document.createElement('td')
      lCode.className = `vdiff-code vdiff-split-mid ${row.leftKind === 'removed' ? 'vdiff-cell-removed' : row.leftKind === 'empty' ? 'vdiff-cell-empty' : ''}`.trim()
      lCode.textContent = row.leftText || ' '

      const rNum = document.createElement('td')
      rNum.className = `vdiff-ln ${row.rightKind === 'added' ? 'vdiff-cell-added' : row.rightKind === 'empty' ? 'vdiff-cell-empty' : ''}`.trim()
      rNum.textContent = row.rightNum !== null ? String(row.rightNum) : ''

      const rSign = document.createElement('td')
      rSign.className = `vdiff-sign ${row.rightKind === 'added' ? 'vdiff-cell-added' : row.rightKind === 'empty' ? 'vdiff-cell-empty' : ''}`.trim()
      rSign.textContent = row.rightKind === 'added' ? '+' : ''

      const rCode = document.createElement('td')
      rCode.className = `vdiff-code ${row.rightKind === 'added' ? 'vdiff-cell-added' : row.rightKind === 'empty' ? 'vdiff-cell-empty' : ''}`.trim()
      rCode.textContent = row.rightText || ' '

      tr.append(lNum, lSign, lCode, rNum, rSign, rCode)
      return tr
    })
  )
}

function renderInstantAiAnalysis(entry: TimelineEntry, flags: string[], damage: DamageAndFixProfile): void {
  const severeFlags = flags.filter((f) => f !== 'Sensitive file name')
  const isProposal = entry.kind === 'Proposal'
  const recommendation = severeFlags.length > 0 ? (isProposal ? 'Reject' : 'Restore') : isProposal ? 'Approve' : 'Keep'
  const blastList = entry.blastRadius?.affectedFiles ?? []
  const blastNote = blastList.length > 0 ? ` Impacts downstream: ${blastList.map((f) => `\`${f}\``).join(', ')}.` : ''

  let testStr = `Verify \`${entry.file}\` against baseline assertions before shipping.`
  if (flags.includes('Zeroed total calculation')) {
    testStr = "Verify that calculateCheckoutTotal([{ name: 'Item', price: 50 }], '') returns a total of 50 (and 750 with coupon 'SAVE100' on 850)."
  } else if (flags.includes('Inverted auth check')) {
    testStr = 'Verify that requireAdmin(null) returns false and rejects unauthenticated callers.'
  } else if (flags.includes('Dropped tax calculation')) {
    testStr = 'Verify that calculateInvoiceTotal(1000, 100, 0.18) returns 1062 (net 900 + 18% tax 162).'
  } else if (flags.includes('Sensitive credential logged')) {
    testStr = "Verify that chargeCard('ord_1', 500, 'sk_live_secret') completes without writing STRIPE_API_KEY to console logs."
  } else if (flags.includes('Loop termination guard removed')) {
    testStr = 'Verify that processWebhookQueue(() => false, 5) terminates after 5 attempts and returns false.'
  }

  renderAiReviewResult({
    change:
      severeFlags.length > 0
        ? `Flagged **${severeFlags.join(', ')}** in \`${entry.file}\`.`
        : `Scoped ${entry.kind.toLowerCase()} in \`${entry.file}\` with no regression markers detected.`,
    impact: `${damage.severitySummary}${blastNote}`,
    recommendation,
    reason:
      severeFlags.length > 0
        ? damage.damagePoints[0] ?? `Detected ${severeFlags.join('; ')}.`
        : 'All deterministic safety checks passed for this snapshot.',
    test: testStr,
    source: 'Instant local analysis · Click Run AI / Gemini Review for LLM check'
  })
}

function renderContextSimulationPanel(entry: TimelineEntry, flags: string[], flash = false): void {
  const sim = buildContextSimulation(entry, flags)
  const card = $('contextSimCard')
  if (flash) {
    card.classList.remove('sim-flash')
    void card.offsetWidth
    card.classList.add('sim-flash')
  }

  const statusEl = $('contextSimStatus')
  statusEl.setAttribute('data-state', sim.overallState)
  statusEl.textContent =
    sim.overallState === 'broken'
      ? 'REGRESSION DETECTED'
      : sim.overallState === 'restored'
        ? 'RESTORED · PASS'
        : 'CLEAN · PASS'

  $('contextSimTitle').textContent = sim.contextTitle
  renderRichText($('contextSimSummary'), sim.runtimeSummary)

  const swatchRow = $('contextSimSwatch')
  if (sim.swatch) {
    swatchRow.hidden = false
    const makeSwatch = (label: string, color: string) => {
      const wrap = document.createElement('span')
      wrap.className = 'sim-swatch-item'
      const chip = document.createElement('span')
      chip.className = 'sim-swatch-chip'
      chip.style.background = color
      wrap.append(chip, document.createTextNode(`${label}: ${color}`))
      return wrap
    }
    const arrow = document.createElement('span')
    arrow.className = 'muted mono'
    arrow.textContent = '→'
    swatchRow.replaceChildren(makeSwatch('Before', sim.swatch.beforeColor), arrow, makeSwatch('After', sim.swatch.afterColor))
  } else {
    swatchRow.hidden = true
    swatchRow.replaceChildren()
  }

  const tbody = $('contextSimBody')
  tbody.replaceChildren(
    ...sim.cases.map((c) => {
      const tr = document.createElement('tr')

      const tdLabel = document.createElement('td')
      const strong = document.createElement('strong')
      strong.textContent = c.label
      const note = document.createElement('div')
      note.className = 'muted small-note'
      note.textContent = c.note
      tdLabel.append(strong, note)

      const tdInput = document.createElement('td')
      tdInput.className = 'sim-cell-code'
      tdInput.textContent = c.input

      const tdBefore = document.createElement('td')
      tdBefore.className = 'sim-cell-code'
      tdBefore.textContent = c.beforeOutput

      const tdAfter = document.createElement('td')
      tdAfter.className = `sim-cell-code ${c.status === 'fail' ? 'sim-cell-fail' : 'sim-cell-pass'}`
      tdAfter.textContent = c.afterOutput

      const tdOutcome = document.createElement('td')
      tdOutcome.className = c.status === 'fail' ? 'gate-fail mono' : 'gate-pass mono'
      tdOutcome.textContent = c.status === 'fail' ? 'FAIL' : c.status === 'changed' ? 'UPDATED' : 'PASS'

      tr.append(tdLabel, tdInput, tdBefore, tdAfter, tdOutcome)
      return tr
    })
  )
}

function renderSeverityDamageAndFix(entry: TimelineEntry, damage: DamageAndFixProfile, canRestore: boolean): void {
  const badge = $('severityBadgeText')
  badge.textContent = `${damage.severityLevel} · ${damage.severityScore}/100`
  badge.setAttribute('data-level', damage.severityLevel)

  renderRichText($('severitySummaryText'), damage.severitySummary)
  const fill = $('severityMeterFill')
  fill.style.width = `${damage.severityScore}%`
  fill.setAttribute('data-level', damage.severityLevel)
  $('severityScoreLabel').textContent = `${damage.severityScore} / 100`

  const dmgList = $('damagePointsList')
  dmgList.replaceChildren(
    ...damage.damagePoints.map((pt) => {
      const li = document.createElement('li')
      renderRichText(li, pt)
      return li
    })
  )

  $('fixTitleText').textContent = damage.fixTitle
  renderRichText($('fixExplanationText'), damage.fixExplanation)
  $('fixCodePreview').textContent = damage.fixedCode || '// No code change required'
  lastFixCodeCopyText = damage.fixedCode
  $('copyFixCodeBtn').textContent = 'Copy Fixed Code'

  const applyBtn = $<HTMLButtonElement>('applyFixBtn')
  if (damage.severityLevel === 'LOW' || entry.kind === 'Restore') {
    applyBtn.disabled = true
    applyBtn.textContent = entry.kind === 'Restore' ? 'Already Restored' : 'Safe to Keep'
  } else {
    applyBtn.disabled = !canRestore
    applyBtn.textContent = canRestore ? 'Apply Safe Fix (Restore File)' : 'Select Latest Snapshot to Restore'
  }
}

function renderAiReviewResult(r: {
  change: string
  impact: string
  recommendation: string
  reason: string
  test: string
  source: string
  advisory?: string
  latencyMs?: number
  completionStatus?: 'completed' | 'fallback'
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number }
}): void {
  $('aiReviewCard').hidden = false
  const verdictEl = $('aiVerdictTitle')
  verdictEl.textContent = `Recommendation: ${r.recommendation}`
  verdictEl.setAttribute('data-verdict', r.recommendation.toLowerCase())
  $('aiSourceTag').textContent = r.source

  const telemetryEl = $('aiTelemetryMeta')
  if (typeof r.latencyMs === 'number' || r.completionStatus || r.usage) {
    const parts: string[] = []
    if (r.completionStatus) {
      parts.push(r.completionStatus === 'completed' ? 'status: completed' : 'status: fallback')
    }
    if (typeof r.latencyMs === 'number') {
      parts.push(`${r.latencyMs} ms`)
    }
    if (r.usage?.totalTokens) {
      parts.push(`${r.usage.totalTokens} tokens`)
    } else if (r.usage?.promptTokens || r.usage?.completionTokens) {
      parts.push(`in ${r.usage.promptTokens ?? 0} / out ${r.usage.completionTokens ?? 0} tok`)
    }
    telemetryEl.textContent = parts.join(' · ')
  } else {
    telemetryEl.textContent = 'Click Run AI Review or Gemini Review for live verdict'
  }

  renderRichText($('aiChangeText'), r.change)
  renderRichText($('aiImpactText'), r.impact)
  renderRichText($('aiReasonText'), r.reason)

  const parsed = parseVerificationAnswer(r.test, r.recommendation)
  $('aiTestStatusLabel').textContent = parsed.statusLabel
  lastAiTestCopyText = r.test
  $('copyAiTestBtn').textContent = 'Copy check'

  const answerGrid = $('aiAnswerGrid')
  if (parsed.expression || parsed.expectedAnswer) {
    answerGrid.hidden = false
    $('aiTestExpression').textContent = parsed.expression ?? 'Target verification assertion'
    $('aiTestExpectedAnswer').textContent = parsed.expectedAnswer ?? '✓ Pass · Matches baseline contract'
  } else {
    answerGrid.hidden = true
  }

  const formattedTestLead = parsed.expectedAnswer
    ? `**Success check:** ${r.test}`
    : `**Verification step:** ${r.test}`
  renderRichText($('aiTestText'), formattedTestLead)

  const advisoryEl = $('aiAdvisoryText')
  if (r.advisory) {
    renderRichText(advisoryEl, r.advisory)
    advisoryEl.hidden = false
  } else {
    advisoryEl.textContent = ''
    advisoryEl.hidden = true
  }
}

function renderHackerLines(
  pre: HTMLElement,
  entries: Array<{ text: string; tone?: CodeLineTone }>,
  hasError = false
): void {
  pre.classList.toggle('hacker-has-error', hasError)
  pre.replaceChildren(
    ...entries.map((item, idx) => {
      const lineEl = document.createElement('span')
      const tone = item.tone ?? 'normal'
      lineEl.className = tone === 'normal' ? 'code-line' : `code-line code-line-${tone}`
      const numEl = document.createElement('span')
      numEl.className = 'code-line-num'
      numEl.textContent = String(idx + 1).padStart(2, '0')
      lineEl.append(numEl, document.createTextNode(item.text))
      return lineEl
    })
  )
}

function classifyCodeLine(line: string): CodeLineTone {
  const trimmed = line.trim()
  if (
    /amount\s*-\s*amount|\breturn\s+0\s*;?|\btotal\s*:\s*0\b|\bwhile\s*\(\s*true\s*\)|console\.(?:log|info|debug|warn|error)\s*\([^)]*(?:SECRET|API_KEY|TOKEN|PASSWORD|PRIVATE_KEY)|fail-open|dropped tax|\bERR_BREACH\b|\bCOMPROMISED\b|\bBLOCKED\b|\bFAILED\b|^\s*Error:|Expected(?: string| substring)?:|Received(?: string| substring)?:|\(file deleted\)/i.test(
      trimmed
    )
  ) {
    return 'err'
  }
  if (/^\s*\/\//.test(trimmed)) return 'comment'
  return 'normal'
}

function renderHackerTechnicalReview(
  pre: HTMLElement,
  report: {
    project: string
    spec: string
    customSpec: boolean
    base: string
    candidate: string
    verdict: 'passed' | 'regression' | 'inconclusive'
    passRate: number
    coverage: number
    reason: string | null
    tests: Array<{ title: string; state: 'pass' | 'assertion' | 'inconclusive'; error?: string }>
  }
): void {
  const isErr = report.verdict === 'regression'
  const isWarn = report.verdict === 'inconclusive'
  const statusBanner = isErr
    ? '[BREACH::REGRESSION_DETECTED]'
    : isWarn
      ? '[WARN::INCONCLUSIVE_TRACE]'
      : '[VERIFIED::INTEGRITY_CLEAN]'
  const integrity = isErr ? 'COMPROMISED' : isWarn ? 'UNVERIFIED' : 'INTACT'
  const gateLock = isErr ? 'BLOCKED' : isWarn ? 'HOLD' : 'UNLOCKED'

  const lines: Array<{ text: string; tone: CodeLineTone }> = [
    { text: '// [UNDOAI::SEC_REVIEW] // KERNEL_AUDIT_TRACE', tone: 'comment' },
    { text: `// TARGET_REPO   :: ${report.project}`, tone: 'comment' },
    { text: `// SPEC_VECTOR   :: ${report.spec}${report.customSpec ? ' (CUSTOM_INJECTED)' : ''}`, tone: 'comment' },
    { text: `// COMMIT_DIFF   :: ${report.base || 'NONE'} -> ${report.candidate}`, tone: 'comment' },
    { text: `// GATE_VERDICT  :: ${statusBanner}`, tone: isErr ? 'err' : isWarn ? 'warn' : 'add' },
    { text: 'const auditReview = {', tone: 'normal' },
    { text: `  integrity: ${JSON.stringify(integrity)},`, tone: isErr ? 'err' : isWarn ? 'warn' : 'add' },
    { text: `  verdict: ${JSON.stringify(report.verdict)},`, tone: isErr ? 'err' : isWarn ? 'warn' : 'add' },
    { text: `  passRate: "${report.passRate}%",`, tone: report.passRate < 100 ? 'err' : 'add' },
    { text: `  codeCoverage: "${report.coverage}%",`, tone: 'normal' }
  ]

  if (report.reason) {
    lines.push({ text: '  breachTrace: [', tone: 'err' })
    report.reason.split('\n').forEach((rLine) => {
      lines.push({ text: `    ${JSON.stringify(rLine)},`, tone: 'err' })
    })
    lines.push({ text: '  ],', tone: 'err' })
  } else {
    lines.push({ text: '  breachTrace: null,', tone: 'comment' })
  }

  lines.push({ text: '  assertions: [', tone: 'normal' })
  if (report.tests.length === 0) {
    lines.push({ text: '    // no assertions executed', tone: 'warn' })
  } else {
    report.tests.forEach((t, idx) => {
      const comma = idx < report.tests.length - 1 ? ',' : ''
      const status = t.state === 'pass' ? 'OK_PASS' : t.state === 'assertion' ? 'ERR_BREACH' : 'WARN_INCOMPLETE'
      const tone: CodeLineTone = t.state === 'assertion' ? 'err' : t.state === 'inconclusive' ? 'warn' : 'add'
      lines.push({
        text: `    { probe: ${JSON.stringify(t.title)}, status: "${status}" }${comma}`,
        tone
      })
    })
  }
  lines.push({ text: '  ]', tone: 'normal' })
  lines.push({ text: '};', tone: 'normal' })
  lines.push({
    text: `// [EOF::AUDIT_LOCK] :: approve_gate=${gateLock}`,
    tone: isErr ? 'err' : isWarn ? 'warn' : 'comment'
  })

  renderHackerLines(pre, lines, isErr)
}

async function exitOutcomeRows(): Promise<void> {
  const ul = $('outcomeTests')
  const rows = Array.from(ul.querySelectorAll<HTMLLIElement>('.outcome-row'))
  if (!rows.length) {
    ul.replaceChildren()
    return
  }
  rows.forEach((row, idx) => {
    row.style.setProperty('--row-index', String(idx))
    row.classList.add('outcome-row-exit')
  })
  await new Promise<void>((resolve) => setTimeout(resolve, Math.min(340, 210 + rows.length * 28)))
  ul.replaceChildren()
}

function renderOutcomeRows(
  tests: Array<{ title: string; state: 'pass' | 'assertion' | 'inconclusive' }>
): void {
  const ul = $('outcomeTests')
  ul.replaceChildren(
    ...tests.map((t, idx) => {
      const li = document.createElement('li')
      li.className = `outcome-row state-${t.state}`
      li.style.setProperty('--row-index', String(idx))

      const left = document.createElement('span')
      left.className = 'outcome-row-title'
      const dot = document.createElement('span')
      dot.className = 'outcome-dot'
      left.append(dot, document.createTextNode(t.title))

      const badge = document.createElement('span')
      badge.className = 'outcome-badge'
      badge.textContent = { pass: 'OK · Passed', assertion: 'ERR · Failed', inconclusive: 'WARN · Incomplete' }[t.state]

      li.append(left, badge)
      return li
    })
  )
}

function isCustomSpecSelected(): boolean {
  return $<HTMLSelectElement>('journeyFileSelect').value === CUSTOM_SPEC_OPTION
}

function currentModel(): SupportedModel {
  return ($<HTMLSelectElement>('modelSelect').value as SupportedModel) || 'gemini-3.5-flash-lite'
}

type AppTab = 'understand' | 'verify' | 'advanced' | 'check' | 'shadow' | 'timeline' | 'architecture' | 'guide' | 'about'

let previousTab: AppTab = 'understand'
function showTab(tab: AppTab): void {
  if (tab !== 'about') {
    previousTab = tab
    if (location.hash === '#how-it-works') history.replaceState(null, '', location.pathname + location.search)
  }
  document.querySelector<HTMLElement>('.coach')!.hidden = tab !== 'understand' && tab !== 'verify'
  document.querySelectorAll<HTMLButtonElement>('.tab').forEach((btn) => {
    const selected = btn.dataset.tab === (['check','shadow','architecture','guide'].includes(tab) ? 'advanced' : tab)
    btn.classList.toggle('active', selected)
    if (selected) btn.setAttribute('aria-current', 'page')
    else btn.removeAttribute('aria-current')
  })
  window.scrollTo(0, 0)
  ;(['understand', 'verify', 'advanced', 'check', 'shadow', 'timeline', 'architecture', 'guide', 'about'] as const).forEach((name) => {
    $(`view-${name}`).hidden = name !== tab
  })
  if (tab === 'about') document.querySelector<HTMLElement>('#view-about h1')!.focus()
  if (tab === 'timeline') {
    requestAnimationFrame(updateRailIndicator)
  }
}

function populateProjectView(): void {
  const id = $<HTMLSelectElement>('projectSelect').value
  const project = CHECK_PROJECTS[id]
  const dirty = $<HTMLInputElement>('dirtyToggle').checked
  const candSelect = $<HTMLSelectElement>('candidateScenario')
  const fileSelect = $<HTMLSelectElement>('journeyFileSelect')

  $('dirtyNote').hidden = !dirty
  $('checkOutcome').hidden = true
  $('draftOutput').hidden = true
  $('useDraftInCustomBtn').hidden = true
  $('draftMsg').textContent = ''

  if (project.issue) {
    $('comparisonLabel').textContent = project.baselineSha
      ? `Baseline commit ${project.baselineSha}`
      : 'No earlier commit available yet.'
    $('setupIssue').textContent = project.issue
    $('setupIssue').hidden = false
    $('journeysSection').hidden = true
    $('customSpecPanel').hidden = true
    $('outcomeTests').replaceChildren()
    candSelect.replaceChildren()
    fileSelect.replaceChildren()
    refreshCheckMetricsChart()
    return
  }

  $('setupIssue').hidden = true
  $('journeysSection').hidden = false

  const prevVal = candSelect.value
  candSelect.replaceChildren(...project.presets.map((p) => new Option(p.label, p.id)))
  if (project.presets.some((p) => p.id === prevVal)) candSelect.value = prevVal

  const prevFile = fileSelect.value
  fileSelect.replaceChildren(
    ...project.files.map((f) => new Option(f.name, f.name)),
    new Option('Custom Playwright spec (inline editor)', CUSTOM_SPEC_OPTION)
  )
  if (prevFile === CUSTOM_SPEC_OPTION) {
    fileSelect.value = CUSTOM_SPEC_OPTION
  }
  const editor = $<HTMLTextAreaElement>('customSpecEditor')
  editor.value = customSpecsByProject[id] ?? project.files[0]?.exampleCode ?? ''
  updateComparisonCopy()
  updateJourneyFileList()
  refreshCheckMetricsChart()
}

function selectedPreset(): CandidatePreset | undefined {
  const project = CHECK_PROJECTS[$<HTMLSelectElement>('projectSelect').value]
  const presetId = $<HTMLSelectElement>('candidateScenario').value
  return project.presets.find((p) => p.id === presetId) ?? project.presets[0]
}

function updateComparisonCopy(): void {
  const project = CHECK_PROJECTS[$<HTMLSelectElement>('projectSelect').value]
  if (project.issue) return
  const preset = selectedPreset()
  const baseRef = $<HTMLInputElement>('baselineInput').value.trim() || 'HEAD^'
  const candSha = preset?.candidateSha || 'HEAD'
  $('comparisonLabel').textContent =
    baseRef === 'HEAD^'
      ? `Comparing ${candSha} against ${project.baselineSha} · your latest commit against the previous one.`
      : `Comparing ${candSha} against ${baseRef}.`
}

function updateJourneyFileList(): void {
  const projectId = $<HTMLSelectElement>('projectSelect').value
  const project = CHECK_PROJECTS[projectId]
  const fileName = $<HTMLSelectElement>('journeyFileSelect').value
  const customMode = fileName === CUSTOM_SPEC_OPTION
  const ul = $('journeyTitles')

  $('customSpecPanel').hidden = !customMode
  $('toggleCustomSpecBtn').textContent = customMode ? 'Use built-in check file' : 'Write custom Playwright spec'

  if (customMode) {
    const editor = $<HTMLTextAreaElement>('customSpecEditor')
    const code = editor.value
    customSpecsByProject[projectId] = code
    const parsed = inspectPlaywrightSpec(code)
    const status = $('customSpecStatus')
    if (parsed.error) {
      editor.classList.add('code-has-error')
      status.textContent = `Spec syntax error: ${parsed.error}`
      status.className = 'msg err'
      ul.replaceChildren()
    } else if (parsed.titles.length === 0) {
      editor.classList.add('code-has-error')
      status.textContent = 'Add at least one test("...", async ({ page }) => { ... }) block.'
      status.className = 'msg err'
      ul.replaceChildren()
    } else {
      editor.classList.remove('code-has-error')
      status.textContent = `Ready · ${parsed.titles.length} test${parsed.titles.length === 1 ? '' : 's'}, ${parsed.assertionCount} assertion${parsed.assertionCount === 1 ? '' : 's'} detected.`
      status.className = 'msg'
      ul.replaceChildren(
        ...parsed.titles.map((title) => {
          const li = document.createElement('li')
          li.textContent = title
          return li
        })
      )
    }
    return
  }

  const file = project.files.find((f) => f.name === fileName) ?? project.files[0]
  if (!file) {
    ul.replaceChildren()
    return
  }
  ul.replaceChildren(
    ...file.titles.map((title) => {
      const li = document.createElement('li')
      li.textContent = title
      return li
    })
  )
}

async function runSimulatedCheck(): Promise<void> {
  if (activeRunAbort) return
  const project = CHECK_PROJECTS[$<HTMLSelectElement>('projectSelect').value]
  const preset = selectedPreset()
  if (!preset || project.issue) return

  activeRunAbort = new AbortController()
  const signal = activeRunAbort.signal
  $('runCheckBtn').setAttribute('disabled', 'true')
  $('cancelCheckBtn').hidden = false
  $('checkOutcome').hidden = false
  $('technicalDetails').hidden = true
  $('outcomeExplanation').textContent = ''
  $('outcomeExplanation').className = ''
  $('outcomePhase').removeAttribute('data-verdict')

  await exitOutcomeRows()

  const waitPhase = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, ms)
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(t)
          reject(new Error('Interrupted'))
        },
        { once: true }
      )
    })

  try {
    for (const phase of ['Preparing copies', 'Checking the earlier version', 'Checking your change']) {
      $('outcomeHeadline').textContent = phase
      $('outcomePhase').textContent = 'RUNNING'
      await waitPhase(440)
    }

    const customMode = isCustomSpecSelected()
    const customSpecName = $<HTMLInputElement>('customSpecFileName').value.trim() || 'tests/custom.spec.ts'
    const outcome = customMode
      ? await evaluateCustomPlaywrightSpec(
          project.id,
          preset.id,
          $<HTMLTextAreaElement>('customSpecEditor').value,
          $<HTMLTextAreaElement>('pricingEditor').value
        )
      : {
          verdict: preset.verdict,
          reason: preset.reason,
          tests: preset.tests
        }

    const headlines: Record<CandidatePreset['verdict'], string> = {
      passed: 'Your change passed these checks',
      regression: 'Your change broke a check',
      inconclusive: 'UndoAI couldn’t finish this check'
    }
    $('outcomeHeadline').textContent = headlines[outcome.verdict]
    $('outcomePhase').textContent = outcome.verdict.toUpperCase()
    $('outcomePhase').setAttribute('data-verdict', outcome.verdict)
    renderOutcomeRows(outcome.tests)

    if (outcome.verdict === 'regression' && outcome.reason) {
      renderRichText($('outcomeExplanation'), formatFailureExplanation(outcome.reason))
      $('outcomeExplanation').className = 'bad-text rich-body'
    } else if (outcome.verdict === 'inconclusive' && outcome.reason) {
      renderRichText(
        $('outcomeExplanation'),
        outcome.reason.startsWith('Custom Playwright spec') || outcome.reason.startsWith('No test(')
          ? outcome.reason
          : `${outcome.reason} Select revisions with shared test files to re-run.`
      )
      $('outcomeExplanation').className = 'warn-text rich-body'
    } else {
      renderRichText($('outcomeExplanation'), '**All exercised journeys passed** and matched the baseline behavior.')
      $('outcomeExplanation').className = 'rich-body'
    }

    const totalTests = outcome.tests.length
    const passedTests = outcome.tests.filter((t) => t.state === 'pass').length
    const passRate = totalTests > 0 ? Math.round((passedTests / totalTests) * 100) : outcome.verdict === 'passed' ? 100 : 0
    const history = getProjectMetrics(project.id)
    const prevCov = history[history.length - 1]?.coverage ?? 80
    const coverageDelta =
      outcome.verdict === 'passed'
        ? customMode
          ? 3
          : 2
        : outcome.verdict === 'regression'
          ? -4
          : -1
    const coverage = Math.max(40, Math.min(99, prevCov + coverageDelta))
    const specLabel = customMode ? customSpecName : $<HTMLSelectElement>('journeyFileSelect').value

    history.push({
      label: `Run #${history.length + 1}`,
      sha: preset.candidateSha,
      successRate: passRate,
      coverage,
      verdict: outcome.verdict,
      specName: specLabel
    })
    if (history.length > 10) history.shift()
    refreshCheckMetricsChart()

    $('technicalDetails').hidden = false
    renderHackerTechnicalReview($('technicalJson'), {
      project: project.label,
      spec: specLabel,
      customSpec: customMode,
      base: project.baselineSha,
      candidate: preset.candidateSha,
      verdict: outcome.verdict,
      passRate,
      coverage,
      reason: outcome.reason ?? null,
      tests: outcome.tests
    })
  } catch {
    $('outcomeHeadline').textContent = 'UndoAI couldn’t finish this check'
    $('outcomePhase').textContent = 'CANCELLED'
    $('outcomePhase').setAttribute('data-verdict', 'inconclusive')
    $('outcomeExplanation').textContent = 'Check cancelled. You can run it again.'
    $('outcomeExplanation').className = 'warn-text'
    $('technicalDetails').hidden = false
    renderHackerTechnicalReview($('technicalJson'), {
      project: project.label,
      spec: $<HTMLSelectElement>('journeyFileSelect').value,
      customSpec: isCustomSpecSelected(),
      base: project.baselineSha,
      candidate: preset.candidateSha,
      verdict: 'inconclusive',
      passRate: 0,
      coverage: getProjectMetrics(project.id).at(-1)?.coverage ?? 80,
      reason: 'SIGINT :: Run interrupted by operator.',
      tests: []
    })
  } finally {
    activeRunAbort = null
    $('runCheckBtn').removeAttribute('disabled')
    $('cancelCheckBtn').hidden = true
  }
}

function setSymbolMoney(el: HTMLElement, amount: number, negative = false): void {
  const sym = document.createElement('span')
  sym.className = 'sym'
  sym.textContent = '⦻'
  const prefix = negative ? document.createTextNode('−') : document.createTextNode('')
  const num = document.createTextNode(String(amount))
  el.replaceChildren(prefix, sym, num)
}

function renderShadowGate(): void {
  const code = $<HTMLTextAreaElement>('pricingEditor').value
  lastGate = evaluateStoreGate(code, activeChecks)

  setSymbolMoney($('baseSaving'), lastGate.baseSummary.discount, lastGate.baseSummary.discount > 0)
  setSymbolMoney($('baseTotal'), lastGate.baseSummary.total)
  $<HTMLButtonElement>('basePayBtn').style.backgroundColor = normalizeCssColor(lastGate.baseSummary.color)

  setSymbolMoney($('candSaving'), lastGate.candSummary.discount, lastGate.candSummary.discount > 0)
  setSymbolMoney($('candTotal'), lastGate.candSummary.total)
  $<HTMLButtonElement>('candPayBtn').style.backgroundColor = normalizeCssColor(lastGate.candSummary.color)

  $('shadowScoreText').textContent = `${lastGate.passedCount} / ${lastGate.rows.length}`
  $('shadowVerdictTag').textContent = lastGate.passed ? 'APPROVED · PASS' : 'BLOCKED · FAILED'
  $('shadowVerdictTag').setAttribute('data-state', lastGate.passed ? 'passed' : 'failed')
  $<HTMLTextAreaElement>('pricingEditor').classList.toggle('code-has-error', !lastGate.passed)

  const body = $('shadowChecksBody')
  body.replaceChildren(
    ...lastGate.rows.map((r) => {
      const tr = document.createElement('tr')
      const cells = [r.name, `Step ${r.at}`, r.baseValue, r.candValue, r.pass ? 'Pass' : 'Fail']
      cells.forEach((val, idx) => {
        const td = document.createElement('td')
        td.textContent = val
        if (idx === 4) td.className = r.pass ? 'gate-pass' : 'gate-fail'
        tr.appendChild(td)
      })
      return tr
    })
  )

  updateTimelineSelectionUI()
}

function updateRailIndicator(): void {
  const rail = $('timelineRail')
  const indicator = $('railIndicator')
  const activeBtn = rail.querySelector<HTMLButtonElement>('button.active')
  if (!activeBtn || rail.clientWidth === 0) {
    indicator.style.opacity = '0'
    return
  }
  const offsetLeft = activeBtn.offsetLeft - rail.scrollLeft
  indicator.style.width = `${activeBtn.offsetWidth}px`
  indicator.style.transform = `translateX(${offsetLeft}px)`
  indicator.style.opacity = '1'
}

function updateScrubberProgress(index: number, total: number): void {
  const scrubber = $<HTMLInputElement>('timelineScrubber')
  const max = Math.max(0, total - 1)
  const clamped = Math.max(0, Math.min(max, index))
  scrubber.max = String(max)
  scrubber.value = String(clamped)
  const pct = max > 0 ? (clamped / max) * 100 : 100
  scrubber.style.setProperty('--scrub-progress', `${pct}%`)
}

function animateTimelineTransition(direction: -1 | 0 | 1): void {
  if (direction === 0) return
  const card = $('timelineDetailCard')
  card.classList.remove('anim-forward', 'anim-backward')
  void card.offsetWidth
  card.classList.add(direction > 0 ? 'anim-forward' : 'anim-backward')
}

function selectTimelineEntry(id: number): void {
  if (id === selectedEntryId) return
  const prevIdx = timelineEntries.findIndex((e) => e.id === selectedEntryId)
  const nextIdx = timelineEntries.findIndex((e) => e.id === id)
  selectedEntryId = id
  renderTimeline(prevIdx >= 0 && nextIdx >= 0 ? (nextIdx > prevIdx ? 1 : -1) : 0)
}

function exportTimelineJson(): void {
  const filter = $<HTMLSelectElement>('eventFilter').value
  const exportedAt = new Date().toISOString()
  const stamp = exportedAt.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace('T', '-')
  const fileName = `undoai-timeline-${stamp}.json`

  const sessionRail = timelineEntries.map((entry, idx) => {
    const riskFlags = computeRiskFlags(entry)
    const riskLevel =
      entry.kind === 'Restore'
        ? 'restore'
        : riskFlags.length > 1
          ? 'high'
          : riskFlags.length === 1
            ? 'warn'
            : 'normal'
    return {
      index: idx + 1,
      id: entry.id,
      file: entry.file,
      kind: entry.kind,
      status: entry.status ?? null,
      stamp: entry.stamp,
      run: entry.run,
      agent: entry.agent ?? null,
      riskLevel,
      riskFlags
    }
  })

  const payload = {
    schemaVersion: 'undoai.timeline.v1',
    exportedAt,
    activeFilter: filter,
    selectedEntryId,
    intentGuard: {
      passed: lastGate.passed,
      passedCount: lastGate.passedCount,
      totalChecks: lastGate.rows.length
    },
    sessionRail,
    snapshots: timelineEntries.map((entry, idx) => ({
      index: idx + 1,
      ...entry,
      riskFlags: computeRiskFlags(entry)
    }))
  }

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)

  $('timelineActionMsg').textContent = `Exported ${timelineEntries.length} snapshots to ${fileName}.`
  $('timelineActionMsg').className = 'msg'
}

function renderTimeline(transitionDirection: -1 | 0 | 1 = 0): void {
  const filter = $<HTMLSelectElement>('eventFilter').value
  const visible = timelineEntries.filter((e) => {
    if (filter === 'proposal') return e.kind === 'Proposal'
    if (filter === 'flagged') return computeRiskFlags(e).length > 0
    return true
  })

  if (!visible.some((e) => e.id === selectedEntryId) && visible.length) {
    selectedEntryId = visible[visible.length - 1].id
  }

  const rail = $('timelineRail')
  const railSignature = timelineEntries
    .map((e) => `${e.id}:${e.kind}:${e.status ?? ''}:${computeRiskFlags(e).length}`)
    .join('|')

  if (railSignature !== lastRailSignature) {
    lastRailSignature = railSignature
    rail.replaceChildren(
      ...timelineEntries.map((e, i) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.id = `rail-tab-${e.id}`
        btn.setAttribute('role', 'tab')
        btn.setAttribute('aria-label', `Snapshot #${i + 1}: ${e.file} (${e.kind})`)
        btn.dataset.entryId = String(e.id)
        const flags = computeRiskFlags(e)
        btn.className = [
          e.kind === 'Restore' ? 'risk-undo' : flags.length > 1 ? 'risk-high' : flags.length ? 'risk-warn' : ''
        ]
          .filter(Boolean)
          .join(' ')
        btn.textContent = `#${i + 1}`
        btn.title = `${e.file} (${e.kind})`
        btn.onclick = () => selectTimelineEntry(e.id)
        return btn
      })
    )
  }

  rail.querySelectorAll<HTMLButtonElement>('button[data-entry-id]').forEach((btn) => {
    const isActive = Number(btn.dataset.entryId) === selectedEntryId
    btn.classList.toggle('active', isActive)
    btn.setAttribute('aria-selected', String(isActive))
    btn.tabIndex = isActive ? 0 : -1
    if (isActive) {
      btn.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' })
    }
  })

  const idx = timelineEntries.findIndex((e) => e.id === selectedEntryId)
  updateScrubberProgress(idx, timelineEntries.length)

  const list = $('eventList')
  const listEntries = visible.slice().reverse()
  const listSignature = `${filter}::${listEntries.map((e) => `${e.id}:${e.kind}:${e.status ?? ''}:${e.stamp}`).join('|')}`

  if (listSignature !== lastEventListSignature) {
    lastEventListSignature = listSignature
    list.replaceChildren(
      ...listEntries.map((e) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.dataset.entryId = String(e.id)
        btn.className = 'event-item'
        const title = document.createElement('strong')
        title.textContent = e.file
        const sub = document.createElement('small')
        sub.textContent = `${e.kind}${e.status ? ` · ${e.status}` : ''} · ${e.stamp}`
        btn.append(title, sub)
        btn.onclick = () => selectTimelineEntry(e.id)
        return btn
      })
    )
  }

  list.querySelectorAll<HTMLButtonElement>('button[data-entry-id]').forEach((btn) => {
    const isActive = Number(btn.dataset.entryId) === selectedEntryId
    btn.classList.toggle('active', isActive)
    if (isActive) {
      btn.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
  })

  updateTimelineSelectionUI()
  requestAnimationFrame(updateRailIndicator)
  if (transitionDirection !== 0 && idx !== lastSelectedTimelineIndex) {
    animateTimelineTransition(transitionDirection)
  }
  lastSelectedTimelineIndex = idx
}

let selectedBlastNodeFile = ''
let currentGraphifyEnabled = false

function fallbackNodeInsight(
  blast: BlastRadiusSummary,
  file: string,
  tier: 'origin' | 'direct' | 'transitive'
): BlastNodeInsight {
  const found = blast.nodeInsights?.find((n) => n.file === file)
  if (found) return found
  return {
    file,
    tier,
    role: tier === 'origin' ? 'Edited Module' : tier === 'direct' ? 'Direct Dependent' : 'Transitive Dependent',
    whyItMatters:
      tier === 'origin'
        ? `Target file modified in this snapshot (${blast.source}).`
        : tier === 'direct'
          ? `Directly imports \`${blast.targetFile}\` and can break if exported contracts change.`
          : `Transitively impacted by \`${blast.targetFile}\` via intermediate imports.`,
    suggestedChecks: [
      `Verify baseline assertions covering \`${file}\` still pass.`,
      `Check end-to-end flow linking \`${blast.targetFile}\` to \`${file}\`.`
    ]
  }
}

function renderBlastNodeInspector(blast: BlastRadiusSummary, file: string, tier: 'origin' | 'direct' | 'transitive'): void {
  const inspector = $('blastNodeInspector')
  const insight = fallbackNodeInsight(blast, file, tier)
  inspector.hidden = false
  $('blastNodeRole').textContent = insight.role.toUpperCase()
  $('blastNodeTitle').textContent = insight.file
  const tierLabel =
    tier === 'origin'
      ? 'Edited file'
      : tier === 'direct'
        ? 'Direct dependent (1 hop)'
        : 'Transitive dependent (2+ hops)'
  $('blastNodeTier').textContent = `${tierLabel} · ${blast.source}`
  renderRichText($('blastNodeWhy'), insight.whyItMatters)
  $('blastNodeChecks').replaceChildren(
    ...insight.suggestedChecks.map((chk) => {
      const li = document.createElement('li')
      renderRichText(li, chk)
      return li
    })
  )
}

function createBlastTier(
  blast: BlastRadiusSummary,
  label: string,
  files: string[],
  tier: 'origin' | 'direct' | 'transitive',
  tierClass: string,
  nodeClass: string
): HTMLDivElement {
  const tierEl = document.createElement('div')
  tierEl.className = `blast-tier ${tierClass}`.trim()

  const heading = document.createElement('span')
  heading.className = 'blast-tier-label'
  heading.textContent = label

  const items = document.createElement('div')
  items.className = 'blast-tier-items'

  if (files.length === 0) {
    const empty = document.createElement('span')
    empty.className = 'blast-node-empty'
    empty.textContent = 'None'
    items.appendChild(empty)
  } else {
    files.forEach((f) => {
      const node = document.createElement('button')
      node.type = 'button'
      node.className = `blast-node blast-node-btn ${nodeClass}`.trim()
      node.dataset.blastFile = f
      const isSelected = selectedBlastNodeFile === f
      node.classList.toggle('is-selected', isSelected)
      node.setAttribute('aria-pressed', String(isSelected))
      node.textContent = f
      node.title = `Inspect why ${f} matters and suggested checks`
      node.onclick = () => {
        selectedBlastNodeFile = f
        $('blastFlowDiagram')
          .querySelectorAll<HTMLButtonElement>('button.blast-node-btn')
          .forEach((btn) => {
            const active = btn.dataset.blastFile === f
            btn.classList.toggle('is-selected', active)
            btn.setAttribute('aria-pressed', String(active))
          })
        renderBlastNodeInspector(blast, f, tier)
      }
      items.appendChild(node)
    })
  }

  tierEl.append(heading, items)
  return tierEl
}

function renderBlastRadius(blast?: BlastRadiusSummary): void {
  const card = $('blastRadiusCard')
  const statBlast = $('statBlastSummary')
  const inspector = $('blastNodeInspector')
  if (!blast) {
    card.hidden = true
    inspector.hidden = true
    statBlast.textContent = 'No dependency graph'
    return
  }
  card.hidden = false
  const count = blast.affectedFiles.length
  const badge = $('blastSeverityBadge')
  badge.textContent = `${blast.severity.toUpperCase()} · ${count} downstream ${count === 1 ? 'file' : 'files'}`
  badge.setAttribute('data-severity', blast.severity)

  statBlast.textContent = `${blast.targetFile} · ${count} impacted (${blast.source})`

  const sourceTag = $('blastSourceTag')
  sourceTag.textContent =
    blast.source === 'graphify' ? 'Graphify · graphify-out/graph.json' : 'Static import scanner · static-fallback'
  sourceTag.setAttribute('data-source', blast.source)

  const toggleBtn = $<HTMLButtonElement>('toggleGraphifyBtn')
  toggleBtn.textContent =
    blast.source === 'graphify' ? 'Switch to Static Fallback' : 'Load Graphify graph.json'
  currentGraphifyEnabled = blast.source === 'graphify'

  renderRichText($('blastSummaryText'), `${blast.summary} Click any file below to see why it matters and what checks to run.`)

  const allNodes = [blast.targetFile, ...blast.directDependents, ...blast.transitiveDependents]
  if (!allNodes.includes(selectedBlastNodeFile)) {
    selectedBlastNodeFile = blast.directDependents[0] ?? blast.targetFile
  }

  const flow = $('blastFlowDiagram')
  const arrow1 = document.createElement('div')
  arrow1.className = 'blast-arrow'
  arrow1.setAttribute('aria-hidden', 'true')
  arrow1.textContent = '→'

  const arrow2 = document.createElement('div')
  arrow2.className = 'blast-arrow'
  arrow2.setAttribute('aria-hidden', 'true')
  arrow2.textContent = '→'

  flow.replaceChildren(
    createBlastTier(
      blast,
      'Edited file',
      [blast.targetFile],
      'origin',
      blast.severity === 'high' ? 'blast-tier-origin is-high' : 'blast-tier-origin',
      'blast-node-origin'
    ),
    arrow1,
    createBlastTier(blast, 'Direct dependents', blast.directDependents, 'direct', 'blast-tier-direct', 'blast-node-direct'),
    arrow2,
    createBlastTier(blast, 'Transitive dependents', blast.transitiveDependents, 'transitive', '', '')
  )

  const selectedTier: 'origin' | 'direct' | 'transitive' =
    selectedBlastNodeFile === blast.targetFile
      ? 'origin'
      : blast.directDependents.includes(selectedBlastNodeFile)
        ? 'direct'
        : 'transitive'
  renderBlastNodeInspector(blast, selectedBlastNodeFile, selectedTier)
}

function renderRootCause(rootCause?: PromptRootCauseSummary, fallbackBetterPrompt?: string): void {
  const card = $('rootCauseCard')
  const catEl = $('rcaCategory')
  if (!rootCause && !fallbackBetterPrompt) {
    card.hidden = true
    catEl.textContent = ''
    return
  }
  card.hidden = false
  const category = rootCause?.category ?? 'Scoped, Low-Risk Change'
  catEl.textContent = category
  const isSafe = /safe|low-risk/i.test(category)
  catEl.classList.toggle('is-safe', isSafe)

  const promptRow = $('rcaPromptRow')
  if (rootCause?.userPrompt) {
    promptRow.hidden = false
    renderRichText($('rcaPromptText'), `“${rootCause.userPrompt}”`)
  } else {
    promptRow.hidden = true
    $('rcaPromptText').textContent = ''
  }

  renderRichText(
    $('rcaSideEffectText'),
    rootCause?.unintendedSideEffect ?? 'No unintended side effects detected in this file snapshot.'
  )
  renderRichText(
    $('rcaWhyText'),
    rootCause?.whyAiDidThis ?? 'The change stayed within expected scope without introducing silent behavioral drift.'
  )

  const betterPrompt = fallbackBetterPrompt || rootCause?.promptGuardrail || ''
  lastBetterPromptCopyText = betterPrompt
  $('copyBetterPromptBtn').textContent = 'Copy Better Prompt'
  renderRichText($('rcaGuardrailText'), betterPrompt)
}

function detectWorkspaceFileRegressionLabel(content: string, latestEntry?: TimelineEntry): string | null {
  if (/amount\s*-\s*amount|\breturn\s+0\s*;?|\btotal\s*:\s*0\b/.test(content)) {
    return 'Regression · total: 0'
  }
  if (/if\s*\(\s*!(?:session|auth|user)\??\./.test(content) && /return\s+(?:true|next\(\)|\{\s*allowed:\s*true)/.test(content)) {
    return 'Regression · auth fail-open'
  }
  if (/console\.(?:log|info|debug|warn|error)\s*\([^)]*(?:SECRET|API_KEY|TOKEN|PASSWORD|PRIVATE_KEY)/i.test(content)) {
    return 'Regression · secret logged'
  }
  if (/\bwhile\s*\(\s*true\s*\)/.test(content)) {
    return 'Regression · unbounded loop'
  }
  if (latestEntry && latestEntry.kind === 'Modified') {
    const severe = computeRiskFlags(latestEntry).filter((f) => f !== 'Sensitive file name')
    if (severe.includes('Dropped tax calculation')) return 'Regression · dropped tax'
    if (severe.length > 0) return `Regression · ${severe[0].toLowerCase()}`
  }
  return null
}

function renderWorkspaceFilesBar(selectedEntry?: TimelineEntry): void {
  const container = $('workspaceFilesBar')
  const filePaths = Object.keys(sandboxFiles)
  if (filePaths.length === 0) {
    lastWorkspaceFilesSignature = ''
    container.replaceChildren()
    return
  }

  const filesSignature = filePaths.join('|')
  const shouldRebuild = filesSignature !== lastWorkspaceFilesSignature

  if (shouldRebuild) {
    lastWorkspaceFilesSignature = filesSignature
    container.replaceChildren(
      ...filePaths.map((filePath, idx) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.dataset.filePath = filePath
        btn.className = 'ws-file-card ws-file-card-enter'
        btn.style.setProperty('--card-index', String(idx))

        const nameEl = document.createElement('span')
        nameEl.className = 'ws-file-name'
        nameEl.textContent = filePath

        const stateEl = document.createElement('span')
        stateEl.className = 'ws-file-state'

        btn.append(nameEl, stateEl)
        btn.addEventListener(
          'animationend',
          () => {
            btn.classList.remove('ws-file-card-enter')
          },
          { once: true }
        )
        return btn
      })
    )
  }

  const impactedSet = new Set(selectedEntry?.blastRadius?.affectedFiles ?? [])
  const directSet = new Set(selectedEntry?.blastRadius?.directDependents ?? [])

  container.querySelectorAll<HTMLButtonElement>('button.ws-file-card').forEach((btn) => {
    const filePath = btn.dataset.filePath ?? ''
    const content = sandboxFiles[filePath] ?? ''
    const latestForFile = timelineEntries.filter((e) => e.file === filePath && e.kind !== 'Proposal').at(-1)
    const regressionLabel = detectWorkspaceFileRegressionLabel(content, latestForFile)
    const isBroken = Boolean(regressionLabel)
    const isModifiedSafe = Boolean(latestForFile && latestForFile.kind === 'Modified' && !isBroken)
    const isImpacted = impactedSet.has(filePath)
    const isSelected = selectedEntry?.file === filePath

    btn.classList.toggle('state-broken', isBroken)
    btn.classList.toggle('state-impacted', !isBroken && isImpacted)
    btn.classList.toggle('state-modified', !isBroken && !isImpacted && isModifiedSafe)
    btn.classList.toggle('is-selected', isSelected)

    const stateEl = btn.querySelector<HTMLElement>('.ws-file-state')
    if (stateEl) {
      if (regressionLabel) {
        stateEl.textContent = regressionLabel
      } else if (isImpacted) {
        stateEl.textContent = directSet.has(filePath) ? 'Impacted · direct' : 'Impacted · transitive'
      } else if (isModifiedSafe) {
        stateEl.textContent = 'Modified · safe'
      } else if (latestForFile?.kind === 'Restore') {
        stateEl.textContent = 'Restored · clean'
      } else {
        stateEl.textContent = 'Baseline · clean'
      }
    }

    btn.onclick = () => {
      if (latestForFile) {
        selectTimelineEntry(latestForFile.id)
      } else {
        $('timelineActionMsg').textContent = `${filePath} is untouched on disk and depends on upstream sandbox modules.`
        $('timelineActionMsg').className = 'msg'
      }
    }
  })
}

function updateTimelineSelectionUI(): void {
  const entry = timelineEntries.find((e) => e.id === selectedEntryId) ?? timelineEntries[timelineEntries.length - 1]
  if (!entry) return
  const flags = computeRiskFlags(entry)
  const damage = buildDamageAndFixProfile(entry, flags)

  $('selectedEventFile').textContent = entry.file
  $('selectedEventMeta').textContent = `${entry.kind}${entry.status ? ` · ${entry.status}` : ''} · ${entry.run} · ${entry.stamp}`
  $('railCountMeta').textContent = `${timelineEntries.length} snapshot${timelineEntries.length === 1 ? '' : 's'}`

  const isPendingProposal = entry.kind === 'Proposal' && entry.status === 'Pending'
  const latestOnFile = timelineEntries.filter((e) => e.file === entry.file && e.kind !== 'Proposal').at(-1)
  const canRestore = Boolean(
    !isPendingProposal && entry.kind !== 'Restore' && latestOnFile && latestOnFile.id === entry.id && entry.old !== null
  )

  // 01. VS Code / Git side-by-side diff
  renderVsCodeSplitDiff(entry)
  // 02. Instant AI review summary (upgraded live on Run AI Review / Gemini Review)
  renderInstantAiAnalysis(entry, flags, damage)
  // 03. Live simulation of that context
  renderContextSimulationPanel(entry, flags, false)
  // 04. Severity, damage & Blast Radius + 05. Fix for that mistake
  renderSeverityDamageAndFix(entry, damage, canRestore)
  renderBlastRadius(entry.blastRadius)
  // 06. Root cause & better prompt for that fix
  renderRootCause(entry.rootCause, damage.betterPrompt)
  renderWorkspaceFilesBar(entry)

  const riskChildren: Node[] = []
  flags.forEach((f, idx) => {
    if (idx > 0) {
      const sep = document.createElement('span')
      sep.className = 'meta-sep'
      sep.textContent = '·'
      riskChildren.push(sep)
    }
    const span = document.createElement('span')
    span.className = 'risk-inline-item'
    span.textContent = f
    riskChildren.push(span)
  })
  $('selectedRiskBadges').replaceChildren(...riskChildren)

  $('repairProposalBtn').hidden = !isPendingProposal || entry.agent === 'IntentGuard'
  $('rejectProposalBtn').hidden = !isPendingProposal
  $('approveProposalBtn').hidden = !isPendingProposal
  $('restoreSnapshotBtn').hidden = isPendingProposal || entry.kind === 'Restore'
  $<HTMLButtonElement>('restoreSnapshotBtn').disabled = !canRestore

  if (isPendingProposal) {
    $('timelineActionMsg').textContent = 'The server checks this exact proposal before applying it. Rejecting leaves existing file edits unchanged.'
    $('timelineActionMsg').className = 'msg'
  } else {
    $('timelineActionMsg').textContent = ''
    $('timelineActionMsg').className = 'msg'
  }
}

interface SandboxApiState {
  sandboxMode: boolean
  workspaceId: string
  projectLabel?: string
  dbEngine: string
  graphifyEnabled?: boolean
  files?: Record<string, string>
  snapshots: TimelineEntry[]
}

interface EvalCaseRow {
  id: string
  file: string
  expectedRegression: boolean
  recommendation: string
  provider: string
  validJson: boolean
  latencyMs: number
  classification?: string
  outcome?: string
}

interface EvalSummaryStats {
  totalCases: number
  truePositives: number
  falsePositives: number
  trueNegatives: number
  falseNegatives: number
  missedRegressions?: number
  precisionPct: number
  recallPct: number
  accuracyPct?: number
  jsonValidityPct: number
  avgLatencyMs: number
}

interface AdaptionSpecializationPayload {
  status: string
  trainFile: string
  evalFile: string
  dataset: {
    trainCount: number
    trainRegressions: number
    trainControls: number
    evalCount: number
    evalRegressions: number
    evalControls: number
    leakageFree: boolean
  }
  baseline: {
    label: string
    summary: EvalSummaryStats
  }
  adaption: {
    label: string
    configured: boolean
    jobId: string | null
    model: string | null
    note: string
    summary: EvalSummaryStats | null
  }
}

interface EvalReportPayload {
  forecast?: { total:number; passed:number }
  generatedAt: string
  providerMode?: string
  aiProviderMode?: string
  summary: EvalSummaryStats
  adaptionSpecialization?: AdaptionSpecializationPayload
  results?: EvalCaseRow[]
  cases?: EvalCaseRow[]
}

let currentWorkspaceId = ''
async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json',
      ...(currentWorkspaceId && url.startsWith('/api/sandbox/') && init?.method === 'POST'
        ? { 'X-UndoAI-Workspace': currentWorkspaceId } : {}) },
    ...init
  })
  const data = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`)
  }
  return data
}

function applySandboxState(state: SandboxApiState, preferredEntryId?: number, direction: -1 | 0 | 1 = 0): void {
  $<HTMLInputElement>('allowReviewHost').checked = false
  currentWorkspaceId = state.workspaceId
  setWorkspace(state)
  if (state.files) {
    sandboxFiles = { ...state.files }
  }
  if (!Array.isArray(state.snapshots) || state.snapshots.length === 0) return
  timelineEntries = state.snapshots.map((item) => ({ ...item }))
  if (preferredEntryId && timelineEntries.some((e) => e.id === preferredEntryId)) {
    selectedEntryId = preferredEntryId
  } else if (!timelineEntries.some((e) => e.id === selectedEntryId)) {
    selectedEntryId = timelineEntries[timelineEntries.length - 1].id
  }
  const fileCount = Object.keys(sandboxFiles).length
  $('statWorkspace').textContent = `${state.dbEngine} · ${fileCount} files · ${timelineEntries.length} snapshots`
  if (state.projectLabel) {
    $('activeProjectLabel').textContent = state.projectLabel
  }
  lastRailSignature = ''
  lastEventListSignature = ''
  renderTimeline(direction)
}

async function loadSandboxState(): Promise<void> {
  try {
    const state = await apiJson<SandboxApiState>('/api/sandbox/state')
    applySandboxState(state, state.snapshots.at(-1)?.id, 0)
  } catch {
    $('statWorkspace').textContent = 'Local preview fallback'
  }
}

function updateScenarioPromptPreview(): void {
  const select = $<HTMLSelectElement>('scenarioSelect')
  const preview = $('scenarioPromptPreview')
  const selected = realWorldScenarios.find((s) => s.id === select.value) ?? realWorldScenarios[0]
  if (!selected) return

  const label = document.createElement('strong')
  label.textContent = 'Developer prompt: '
  const quote = document.createTextNode(`“${selected.userPrompt}”`)
  const sep = document.createTextNode(' · ')
  const cat = document.createElement('span')
  cat.className = 'mono small-note cyan-text'
  cat.textContent = selected.category
  preview.replaceChildren(label, quote, sep, cat)
}

async function loadRealWorldScenarios(): Promise<void> {
  try {
    const res = await apiJson<{ scenarios: RealWorldScenarioOption[] }>('/api/sandbox/scenarios')
    if (!Array.isArray(res.scenarios) || res.scenarios.length === 0) return
    realWorldScenarios = res.scenarios
    const select = $<HTMLSelectElement>('scenarioSelect')
    select.replaceChildren(
      ...realWorldScenarios.map((s) => new Option(`${s.title} (${s.targetFile})`, s.id))
    )
    updateScenarioPromptPreview()
  } catch {
    // Keep default fallback option
  }
}

async function loadEvalReport(): Promise<void> {
  try {
    const report = await apiJson<EvalReportPayload>('/api/eval-report')
    const s = report.summary
    const passed = s.truePositives + s.trueNegatives
    const modeLabel = report.providerMode ?? report.aiProviderMode ?? 'auto'
    const rows = report.results ?? report.cases ?? []
    $('flowScore').textContent = report.forecast ? report.forecast.passed + '/' + report.forecast.total + ' prompt and verification checks passed (offline)' : ''
    $('statEvalScore').textContent = `${passed}/${s.totalCases} passed · ${s.precisionPct}% precision`
    $('evalGeneratedMeta').textContent = `Updated ${new Date(report.generatedAt).toLocaleString()} · mode: ${modeLabel}`

    const summaryItems = [
      { label: 'Cases Passed', value: `${passed} / ${s.totalCases}`, ok: passed === s.totalCases },
      { label: 'Precision', value: `${s.precisionPct}%`, ok: s.precisionPct === 100 },
      { label: 'Recall', value: `${s.recallPct}%`, ok: s.recallPct === 100 },
      { label: 'JSON Validity', value: `${s.jsonValidityPct}%`, ok: s.jsonValidityPct === 100 },
      { label: 'Avg Latency', value: `${s.avgLatencyMs} ms`, ok: false }
    ]

    $('evalSummaryStrip').replaceChildren(
      ...summaryItems.map((item) => {
        const cell = document.createElement('div')
        cell.className = 'eval-stat-cell'
        const lbl = document.createElement('span')
        lbl.className = 'eval-stat-label'
        lbl.textContent = item.label
        const val = document.createElement('strong')
        val.className = item.ok ? 'eval-stat-val ok' : 'eval-stat-val'
        val.textContent = item.value
        cell.append(lbl, val)
        return cell
      })
    )

    $('evalTableBody').replaceChildren(
      ...rows.map((r) => {
        const tr = document.createElement('tr')
        const outcome = r.classification ?? r.outcome ?? ''
        const cells = [
          r.id,
          r.file,
          r.expectedRegression ? 'Regression' : 'Safe',
          r.recommendation,
          r.provider,
          r.validJson ? 'Yes' : 'No',
          `${r.latencyMs} ms`,
          outcome
        ]
        cells.forEach((text, idx) => {
          const td = document.createElement('td')
          td.textContent = text
          if (idx === 0 || idx === 1 || idx === 6) td.className = 'mono'
          if (idx === 6) td.style.textAlign = 'right'
          if (idx === 7) td.className = outcome === 'TP' || outcome === 'TN' ? 'gate-pass mono' : 'gate-fail mono'
          tr.appendChild(td)
        })
        return tr
      })
    )

    renderAdaptionSpecialization(report.adaptionSpecialization)
  } catch {
    $('statEvalScore').textContent = 'Run npm run eval'
    $('evalGeneratedMeta').textContent = 'No eval report found yet'
  }
}

function renderAdaptionSpecialization(spec?: AdaptionSpecializationPayload): void {
  const advSummary = document.getElementById('advancedAdaptionSummary')
  const advMetrics = document.getElementById('advancedAdaptionMetrics')
  const statusMeta = document.getElementById('adaptionStatusMeta')
  const datasetNote = document.getElementById('adaptionDatasetNote')
  const compareStrip = document.getElementById('adaptionCompareStrip')
  const compareBody = document.getElementById('adaptionCompareBody')

  if (!spec) {
    if (advSummary) advSummary.textContent = 'Run npm run eval to generate separated train and held-out benchmark metrics.'
    if (statusMeta) statusMeta.textContent = 'Not generated'
    return
  }

  const base = spec.baseline.summary
  const adap = spec.adaption.summary
  const ds = spec.dataset
  const statusLabel =
    spec.status === 'measured'
      ? `Measured${spec.adaption.jobId ? ` · Job ${spec.adaption.jobId}` : ''}`
      : 'Baseline preserved · awaiting Adaption endpoint'

  if (statusMeta) statusMeta.textContent = statusLabel
  if (datasetNote) {
    datasetNote.textContent =
      `Separated dataset: ${ds.trainCount} train (${ds.trainRegressions} regressions, ${ds.trainControls} controls in ${spec.trainFile}) vs ${ds.evalCount} disjoint held-out eval (${ds.evalRegressions} regressions, ${ds.evalControls} controls in ${spec.evalFile}) · leakage-free: ${ds.leakageFree ? 'verified' : 'failed'}. ${spec.adaption.note}`
  }

  const makeStatCells = (items: Array<{ label: string; value: string; ok?: boolean }>) =>
    items.map((item) => {
      const cell = document.createElement('div')
      cell.className = 'eval-stat-cell'
      const lbl = document.createElement('span')
      lbl.className = 'eval-stat-label'
      lbl.textContent = item.label
      const val = document.createElement('strong')
      val.className = item.ok ? 'eval-stat-val ok' : 'eval-stat-val'
      val.textContent = item.value
      cell.append(lbl, val)
      return cell
    })

  const activeMetrics = adap ?? base
  const activeTag = adap ? 'Adaption (measured)' : 'Deterministic baseline'
  const summaryStats = [
    { label: 'Held-Out Precision', value: `${activeMetrics.precisionPct}%`, ok: activeMetrics.precisionPct >= 95 },
    { label: 'Held-Out Recall', value: `${activeMetrics.recallPct}%`, ok: activeMetrics.recallPct >= 90 },
    { label: 'False Positives', value: String(activeMetrics.falsePositives), ok: activeMetrics.falsePositives === 0 },
    { label: 'Missed Regressions', value: String(activeMetrics.falseNegatives), ok: activeMetrics.falseNegatives === 0 },
    { label: 'Train / Held-Out Split', value: `${ds.trainCount} / ${ds.evalCount}`, ok: ds.leakageFree }
  ]

  if (advSummary) {
    advSummary.textContent = `${activeTag} on ${ds.evalCount} held-out cases (checkout, auth, billing, retry). ${spec.adaption.note}`
  }
  if (advMetrics) {
    advMetrics.replaceChildren(...makeStatCells(summaryStats.slice(0, 4)))
  }
  if (compareStrip) {
    compareStrip.replaceChildren(...makeStatCells(summaryStats))
  }

  if (compareBody) {
    const buildRow = (
      reviewer: string,
      status: string,
      s: EvalSummaryStats | null
    ): HTMLTableRowElement => {
      const tr = document.createElement('tr')
      const cells = s
        ? [
            reviewer,
            status,
            `${s.precisionPct}%`,
            `${s.recallPct}%`,
            String(s.falsePositives),
            String(s.falseNegatives),
            `${s.avgLatencyMs} ms`
          ]
        : [reviewer, status, '—', '—', '—', '—', '—']
      cells.forEach((text, idx) => {
        const td = document.createElement('td')
        td.textContent = text
        if (idx >= 2) {
          td.className = 'mono'
          td.style.textAlign = 'right'
        }
        tr.appendChild(td)
      })
      return tr
    }

    compareBody.replaceChildren(
      buildRow(spec.baseline.label, 'Measured (active)', base),
      buildRow(
        spec.adaption.label + (spec.adaption.jobId ? ` (${spec.adaption.jobId})` : ''),
        adap ? 'Measured (live)' : 'Unconfigured · baseline preserved',
        adap
      )
    )
  }
}

function wireEvents(): void {
  document.querySelectorAll<HTMLButtonElement>('.tab').forEach((btn) => {
    btn.onclick = () => showTab(btn.dataset.tab as AppTab)
  })

  $('jumpShadowBtn').onclick = () => showTab('shadow')
  $('projectSelect').onchange = populateProjectView
  $('candidateScenario').onchange = updateComparisonCopy
  $('baselineInput').oninput = updateComparisonCopy
  $('dirtyToggle').onchange = () => {
    $('dirtyNote').hidden = !$<HTMLInputElement>('dirtyToggle').checked
  }
  $('journeyFileSelect').onchange = updateJourneyFileList
  $('toggleCustomSpecBtn').onclick = () => {
    const fileSelect = $<HTMLSelectElement>('journeyFileSelect')
    if (fileSelect.value === CUSTOM_SPEC_OPTION) {
      const project = CHECK_PROJECTS[$<HTMLSelectElement>('projectSelect').value]
      if (project.files[0]) fileSelect.value = project.files[0].name
    } else {
      fileSelect.value = CUSTOM_SPEC_OPTION
    }
    updateJourneyFileList()
  }
  $<HTMLTextAreaElement>('customSpecEditor').oninput = updateJourneyFileList
  $('loadExampleSpecBtn').onclick = () => {
    const project = CHECK_PROJECTS[$<HTMLSelectElement>('projectSelect').value]
    if (project.files[0]) {
      $<HTMLTextAreaElement>('customSpecEditor').value = project.files[0].exampleCode
      updateJourneyFileList()
    }
  }
  $('clearCustomSpecBtn').onclick = () => {
    $<HTMLTextAreaElement>('customSpecEditor').value = ''
    updateJourneyFileList()
  }
  $('runCheckBtn').onclick = () => {
    runSimulatedCheck().catch(console.error)
  }
  $('cancelCheckBtn').onclick = () => activeRunAbort?.abort()

  $('draftCheckBtn').onclick = async () => {
    const project = CHECK_PROJECTS[$<HTMLSelectElement>('projectSelect').value]
    const selectedFile = project.files.find((f) => f.name === $<HTMLSelectElement>('journeyFileSelect').value) ?? project.files[0]
    if (!selectedFile) return
    const exampleName = isCustomSpecSelected()
      ? ($<HTMLInputElement>('customSpecFileName').value.trim() || 'tests/custom.spec.ts')
      : selectedFile.name
    const exampleCode = isCustomSpecSelected() && $<HTMLTextAreaElement>('customSpecEditor').value.trim()
      ? $<HTMLTextAreaElement>('customSpecEditor').value
      : selectedFile.exampleCode
    $<HTMLButtonElement>('draftCheckBtn').disabled = true
    $('useDraftInCustomBtn').hidden = true
    $('draftMsg').textContent = 'Drafting check…'
    $('draftMsg').className = 'msg'
    try {
      const result = await draftPlaywrightCheck(
        exampleName,
        exampleCode,
        $<HTMLTextAreaElement>('draftPrompt').value,
        currentModel()
      )
      lastDraftedCode = result.code
      renderHackerLines(
        $('draftOutput'),
        [
          { text: `// [UNDOAI::SPEC_SYNTH] :: ${exampleName} (${result.source})`, tone: 'comment' },
          ...result.code.split('\n').map((line) => ({ text: line, tone: classifyCodeLine(line) }))
        ],
        false
      )
      $('draftOutput').hidden = false
      $('useDraftInCustomBtn').hidden = false
      $('draftMsg').textContent = `Draft ready (${result.source}). Click “Use in custom spec” to run it here, or save beside ${selectedFile.name}.`
    } catch (err) {
      lastDraftedCode = ''
      $('draftOutput').hidden = true
      $('useDraftInCustomBtn').hidden = true
      $('draftMsg').textContent = err instanceof Error ? err.message : 'Failed to draft check.'
      $('draftMsg').className = 'msg err'
    } finally {
      $<HTMLButtonElement>('draftCheckBtn').disabled = false
    }
  }
  $('useDraftInCustomBtn').onclick = () => {
    const drafted = lastDraftedCode.trim()
    if (!drafted) return
    $<HTMLSelectElement>('journeyFileSelect').value = CUSTOM_SPEC_OPTION
    $<HTMLTextAreaElement>('customSpecEditor').value = drafted
    updateJourneyFileList()
    $<HTMLTextAreaElement>('customSpecEditor').focus()
  }

  $<HTMLSelectElement>('shadowPresetSelect').onchange = (ev) => {
    const v = (ev.target as HTMLSelectElement).value
    if (v === 'bug') $<HTMLTextAreaElement>('pricingEditor').value = BUGGY_PRICING_CODE
    else if (v === 'fix') $<HTMLTextAreaElement>('pricingEditor').value = FIXED_PRICING_CODE
    renderShadowGate()
  }
  $<HTMLTextAreaElement>('pricingEditor').oninput = () => {
    $<HTMLSelectElement>('shadowPresetSelect').value = 'custom'
    renderShadowGate()
  }
  $('runShadowGateBtn').onclick = renderShadowGate

  $('addIntentCheckBtn').onclick = async () => {
    const btn = $<HTMLButtonElement>('addIntentCheckBtn')
    btn.disabled = true
    $('intentRuleMsg').textContent = 'Adding check…'
    $('intentRuleMsg').className = 'msg'
    try {
      const { check, source } = await synthesizeIntentCheck($<HTMLInputElement>('intentRuleInput').value, currentModel())
      const prior = activeChecks.find(
        (c) => c.at === check.at && c.read === check.read && c.selector === check.selector
      )
      if (prior && (prior.expect !== check.expect || prior.preserve !== check.preserve)) {
        throw new Error(`Conflicting existing check: ${prior.name}`)
      }
      if (!prior) activeChecks.push(check)
      $('intentRuleMsg').textContent = prior ? `Already covered (${prior.name}).` : `Added check (${source}).`
      renderShadowGate()
    } catch (err) {
      $('intentRuleMsg').textContent = err instanceof Error ? err.message : 'Could not add check.'
      $('intentRuleMsg').className = 'msg err'
    } finally {
      btn.disabled = false
    }
  }

  $<HTMLInputElement>('timelineScrubber').oninput = (ev) => {
    const idx = Number((ev.target as HTMLInputElement).value)
    if (timelineEntries[idx]) {
      selectTimelineEntry(timelineEntries[idx].id)
    }
  }
  $('timelineRail').addEventListener('scroll', updateRailIndicator, { passive: true })
  $('timelineRail').addEventListener('keydown', (ev: KeyboardEvent) => {
    const tabs = Array.from($('timelineRail').querySelectorAll<HTMLButtonElement>('button[role="tab"]'))
    if (tabs.length === 0) return
    const currentIdx = tabs.findIndex((b) => b === document.activeElement || b.tabIndex === 0)
    let nextIdx = -1
    if (ev.key === 'ArrowRight') nextIdx = (currentIdx + 1) % tabs.length
    else if (ev.key === 'ArrowLeft') nextIdx = (currentIdx - 1 + tabs.length) % tabs.length
    else if (ev.key === 'Home') nextIdx = 0
    else if (ev.key === 'End') nextIdx = tabs.length - 1
    if (nextIdx >= 0) {
      ev.preventDefault()
      const nextBtn = tabs[nextIdx]
      nextBtn.focus()
      selectTimelineEntry(Number(nextBtn.dataset.entryId))
    }
  })
  window.addEventListener('resize', updateRailIndicator)
  $('eventFilter').onchange = () => renderTimeline(0)
  $('exportTimelineBtn').onclick = exportTimelineJson

  $('copyAiTestBtn').onclick = async () => {
    if (!lastAiTestCopyText) return
    const btn = $<HTMLButtonElement>('copyAiTestBtn')
    try {
      await navigator.clipboard.writeText(lastAiTestCopyText)
      btn.textContent = '✓ Copied'
      setTimeout(() => {
        btn.textContent = 'Copy check'
      }, 1500)
    } catch {
      btn.textContent = 'Copy failed'
    }
  }

  $('copyFixCodeBtn').onclick = async () => {
    if (!lastFixCodeCopyText) return
    const btn = $<HTMLButtonElement>('copyFixCodeBtn')
    try {
      await navigator.clipboard.writeText(lastFixCodeCopyText)
      btn.textContent = '✓ Copied'
      setTimeout(() => {
        btn.textContent = 'Copy Fixed Code'
      }, 1500)
    } catch {
      btn.textContent = 'Copy failed'
    }
  }

  $('copyBetterPromptBtn').onclick = async () => {
    if (!lastBetterPromptCopyText) return
    const btn = $<HTMLButtonElement>('copyBetterPromptBtn')
    try {
      await navigator.clipboard.writeText(lastBetterPromptCopyText)
      btn.textContent = '✓ Copied Prompt'
      setTimeout(() => {
        btn.textContent = 'Copy Better Prompt'
      }, 1500)
    } catch {
      btn.textContent = 'Copy failed'
    }
  }

  $('rerunContextSimBtn').onclick = () => {
    const entry = timelineEntries.find((e) => e.id === selectedEntryId) ?? timelineEntries.at(-1)
    if (!entry) return
    renderContextSimulationPanel(entry, computeRiskFlags(entry), true)
  }

  $('runDualReviewBtn').onclick = async () => {
    const entry = timelineEntries.find((e) => e.id === selectedEntryId)
    if (!entry) return
    const btn = $<HTMLButtonElement>('runDualReviewBtn')
    btn.disabled = true
    btn.textContent = 'Reviewing…'
    try {
      const r = await apiJson<{
        change: string
        impact: string
        recommendation: string
        reason: string
        test: string
        source: string
        advisory?: string
        latencyMs?: number
        completionStatus?: 'completed' | 'fallback'
        usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number }
        rootCause?: PromptRootCauseSummary
      }>('/api/review', {
        method: 'POST',
        body: JSON.stringify({ entry, localFlags: computeRiskFlags(entry), allowHosted: $<HTMLInputElement>('allowReviewHost').checked })
      })
      renderAiReviewResult(r)
      if (r.rootCause) {
        const damage = buildDamageAndFixProfile(entry, computeRiskFlags(entry))
        renderRootCause(
          {
            ...r.rootCause,
            userPrompt: entry.rootCause?.userPrompt ?? r.rootCause.userPrompt
          },
          damage.betterPrompt
        )
      }
    } catch (err) {
      $('timelineActionMsg').textContent = err instanceof Error ? err.message : 'AI review failed.'
      $('timelineActionMsg').className = 'msg err'
    } finally {
      btn.disabled = false
      btn.textContent = 'Run AI Review'
    }
  }

  $('toggleGraphifyBtn').onclick = async () => {
    const btn = $<HTMLButtonElement>('toggleGraphifyBtn')
    btn.disabled = true
    try {
      const nextEnabled = !currentGraphifyEnabled
      const res = await apiJson<{ graphifyEnabled: boolean; state: SandboxApiState }>('/api/sandbox/graphify-mode', {
        method: 'POST',
        body: JSON.stringify({ enabled: nextEnabled })
      })
      applySandboxState(res.state, selectedEntryId, 0)
      $('timelineActionMsg').textContent = res.graphifyEnabled
        ? 'Loaded genuine Graphify graph (graphify-out/graph.json) for this sandbox workspace.'
        : 'Switched dependency analysis back to static import scanner (static-fallback).'
      $('timelineActionMsg').className = 'msg'
    } catch (err) {
      $('timelineActionMsg').textContent = err instanceof Error ? err.message : 'Could not switch dependency source.'
      $('timelineActionMsg').className = 'msg err'
    } finally {
      btn.disabled = false
    }
  }

  $('runAiReviewBtn').onclick = async () => {
    const entry = timelineEntries.find((e) => e.id === selectedEntryId)
    if (!entry) return
    const btn = $<HTMLButtonElement>('runAiReviewBtn')
    btn.disabled = true
    btn.textContent = 'Reviewing…'
    try {
      if (!$<HTMLInputElement>('allowReviewHost').checked) throw Error('Enable hosted review to send this snapshot to Gemini.')
      const r = await reviewSnapshot(entry, currentModel())
      renderAiReviewResult(r)
    } catch (err) {
      $('timelineActionMsg').textContent = err instanceof Error ? err.message : 'Gemini review failed.'
      $('timelineActionMsg').className = 'msg err'
    } finally {
      btn.disabled = false
      btn.textContent = 'Gemini Review'
    }
  }

  const triggerSimulateAgentMistake = async (explicitScenarioId?: string) => {
    showTab('timeline')
    const scenarioId = explicitScenarioId || $<HTMLSelectElement>('scenarioSelect').value || 'checkout-promo-refactor'
    const btn = $<HTMLButtonElement>('simulateMistakeBtn')
    const topBtn = $<HTMLButtonElement>('topSimulateBtn')
    const runBtn = $<HTMLButtonElement>('runScenarioBtn')
    btn.disabled = true
    topBtn.disabled = true
    runBtn.disabled = true
    try {
      const res = await apiJson<{
        scenario?: RealWorldScenarioOption
        state: SandboxApiState
        createdIds: number[]
        focusSnapshotId?: number
      }>('/api/sandbox/simulate-mistake', {
        method: 'POST',
        body: JSON.stringify({ scenarioId })
      })
      const focusId = res.focusSnapshotId ?? res.createdIds[1] ?? res.state.snapshots.at(-1)?.id
      applySandboxState(res.state, focusId, 1)
      const scTitle = res.scenario?.title ?? 'Agent edit'
      const scTarget = res.scenario?.targetFile ?? 'src/cart.ts'
      $('timelineActionMsg').textContent =
        `Simulated “${scTitle}” on ${scTarget}. Inspect the side-by-side diff, AI verdict, live simulation, and click Apply Safe Fix.`
      $('timelineActionMsg').className = 'msg err'
    } catch (err) {
      $('timelineActionMsg').textContent = err instanceof Error ? err.message : 'Could not simulate agent mistake.'
      $('timelineActionMsg').className = 'msg err'
    } finally {
      btn.disabled = false
      topBtn.disabled = false
      runBtn.disabled = false
    }
  }

  $('brandHomeLink').onclick = (ev) => {
    ev.preventDefault()
    showTab('understand')
  }
  $('scenarioSelect').onchange = updateScenarioPromptPreview
  $('runScenarioBtn').onclick = () => triggerSimulateAgentMistake()
  $('topSimulateBtn').onclick = () => triggerSimulateAgentMistake()
  $('simulateMistakeBtn').onclick = () => triggerSimulateAgentMistake()

  const executeRestoreSelected = async () => {
    const entry = timelineEntries.find((e) => e.id === selectedEntryId)
    if (!entry) return
    const btn = $<HTMLButtonElement>('restoreSnapshotBtn')
    const applyBtn = $<HTMLButtonElement>('applyFixBtn')
    btn.disabled = true
    applyBtn.disabled = true
    try {
      const simulateDiskConflict = $<HTMLInputElement>('diskConflictToggle').checked
      const res = await apiJson<{ restoredId: number; file: string; state: SandboxApiState }>(
        `/api/sandbox/restore/${entry.id}`,
        {
          method: 'POST',
          body: JSON.stringify({ simulateDiskConflict })
        }
      )
      applySandboxState(res.state, res.restoredId, 1)
      $('timelineActionMsg').textContent =
        `Restored ${res.file} via conflict-checked atomic write (node:sqlite snapshot #${res.restoredId}).`
      $('timelineActionMsg').className = 'msg'
    } catch (err) {
      $('timelineActionMsg').textContent = err instanceof Error ? err.message : 'Restore failed.'
      $('timelineActionMsg').className = 'msg err'
      btn.disabled = false
      applyBtn.disabled = false
    }
  }

  $('restoreSnapshotBtn').onclick = executeRestoreSelected
  $('applyFixBtn').onclick = executeRestoreSelected

  $('repairProposalBtn').onclick = () => decideProposal('repair')
  $('approveProposalBtn').onclick = () => decideProposal('approve')
  $('rejectProposalBtn').onclick = () => decideProposal('reject')
  async function decideProposal(action: 'approve' | 'reject' | 'repair') {
    const entry = timelineEntries.find((e) => e.id === selectedEntryId)
    if (!entry) return
    try {
      const res = await apiJson<{ state: SandboxApiState }>(
        `/api/sandbox/proposals/${entry.id}/${action}`,
        {
          method: 'POST',
          body: '{}'
        }
      )
      if (action === 'repair') {
        const fix = res.state.snapshots.slice().reverse().find(item => item.agent === 'IntentGuard' && item.file === entry.file && item.status === 'Pending')
        applySandboxState(res.state, fix?.id, 0)
        $('timelineActionMsg').textContent = 'Original proposal rejected. Review the baseline fix before applying.'
        return
      }
      applySandboxState(res.state, entry.id, 0)
      $('timelineActionMsg').textContent = `Proposal #${entry.id} ${action === 'approve' ? 'approved and applied' : 'rejected'}.`
      $('timelineActionMsg').className = 'msg'
    } catch (err) {
      $('timelineActionMsg').textContent = err instanceof Error ? err.message : 'Could not resolve proposal.'
      $('timelineActionMsg').className = 'msg err'
    }
  }

  $('resetTimelineBtn').onclick = async () => {
    const btn = $<HTMLButtonElement>('resetTimelineBtn')
    btn.disabled = true
    try {
      const res = await apiJson<{ state: SandboxApiState }>('/api/sandbox/reset', {
        method: 'POST',
        body: '{}'
      })
      applySandboxState(res.state, res.state.snapshots.at(-1)?.id, 0)
      $('githubImportMsg').textContent = ''
      $('customEditMsg').textContent = ''
      $('timelineActionMsg').textContent = 'Sandbox reset to clean baseline workspace (node:sqlite).'
      $('timelineActionMsg').className = 'msg'
    } catch (err) {
      $('timelineActionMsg').textContent = err instanceof Error ? err.message : 'Sandbox reset failed.'
      $('timelineActionMsg').className = 'msg err'
    } finally {
      btn.disabled = false
    }
  }

  // Evaluate Your Own Repo / Code Panel
  const setEvaluatorMode = (mode: 'github' | 'diff') => {
    $('evalPaneGithub').hidden = mode !== 'github'
    $('evalPaneDiff').hidden = mode !== 'diff'
    const ghBtn = $('evalModeGithubBtn')
    const diffBtn = $('evalModeDiffBtn')
    ghBtn.classList.toggle('active', mode === 'github')
    diffBtn.classList.toggle('active', mode === 'diff')
    ghBtn.setAttribute('aria-selected', String(mode === 'github'))
    diffBtn.setAttribute('aria-selected', String(mode === 'diff'))
    ghBtn.tabIndex = mode === 'github' ? 0 : -1
    diffBtn.tabIndex = mode === 'diff' ? 0 : -1
  }

  const openEvaluator = (mode: 'github' | 'diff') => {
    showTab('timeline')
    $('evaluatorPanel').hidden = false
    setEvaluatorMode(mode)
    if (mode === 'github') {
      $<HTMLInputElement>('githubRepoInput').focus()
    } else {
      $<HTMLInputElement>('customFilePathInput').focus()
    }
  }

  $('toggleEvaluatorBtn').onclick = () => {
    const panel = $('evaluatorPanel')
    panel.hidden = !panel.hidden
  }
  $('openGuideQuickBtn').onclick = () => showTab('guide')
  $('evalModeGithubBtn').onclick = () => setEvaluatorMode('github')
  $('evalModeDiffBtn').onclick = () => setEvaluatorMode('diff')
  ;[
    [$('evalModeGithubBtn'), $('evalModeDiffBtn'), 'diff'],
    [$('evalModeDiffBtn'), $('evalModeGithubBtn'), 'github']
  ].forEach(([btn, otherBtn, otherMode]) => {
    ;(btn as HTMLElement).addEventListener('keydown', (ev: KeyboardEvent) => {
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
        ev.preventDefault()
        setEvaluatorMode(otherMode as 'github' | 'diff')
        ;(otherBtn as HTMLElement).focus()
      }
    })
  })

  $('sampleRepoBtn').onclick = () => {
    $<HTMLInputElement>('githubRepoInput').value = 'https://github.com/0MN1V0R3X/UndoAI'
    $<HTMLInputElement>('githubRepoInput').focus()
  }

  $('importGithubBtn').onclick = async () => {
    const input = $<HTMLInputElement>('githubRepoInput')
    const btn = $<HTMLButtonElement>('importGithubBtn')
    const msg = $('githubImportMsg')
    const repoUrl = input.value.trim()
    if (!repoUrl) {
      msg.textContent = 'Enter a public GitHub URL such as https://github.com/owner/repo.'
      msg.className = 'msg err'
      return
    }
    btn.disabled = true
    btn.textContent = 'Loading repo…'
    msg.textContent = 'Fetching public source files via GitHub API…'
    msg.className = 'msg'
    try {
      const res = await apiJson<{
        repoLabel: string
        branch: string
        importedCount: number
        totalRepoFiles: number
        state: SandboxApiState
      }>('/api/sandbox/import-github', {
        method: 'POST',
        body: JSON.stringify({ repoUrl })
      })
      applySandboxState(res.state, res.state.snapshots.at(-1)?.id, 1)
      msg.textContent = `Loaded ${res.importedCount} source files from ${res.repoLabel}@${res.branch} (out of ${res.totalRepoFiles} files) into node:sqlite.`
      msg.className = 'msg'
      $('timelineActionMsg').textContent = `Imported ${res.repoLabel}@${res.branch}. Select any file or switch to “Paste Custom Diff” to test an edit.`
      $('timelineActionMsg').className = 'msg'
    } catch (err) {
      msg.textContent = err instanceof Error ? err.message : 'GitHub import failed.'
      msg.className = 'msg err'
    } finally {
      btn.disabled = false
      btn.textContent = 'Load Repo into Sandbox'
    }
  }

  $('loadSelectedFileToDiffBtn').onclick = () => {
    const entry = timelineEntries.find((e) => e.id === selectedEntryId) ?? timelineEntries.at(-1)
    if (!entry) return
    const current = sandboxFiles[entry.file] ?? entry.body ?? ''
    $<HTMLInputElement>('customFilePathInput').value = entry.file
    $<HTMLTextAreaElement>('customBeforeEditor').value = current
    $<HTMLTextAreaElement>('customAfterEditor').value = current
    $('customEditMsg').textContent = `Loaded ${entry.file} from disk. Modify the “After” box and click Record Edit & Analyze.`
    $('customEditMsg').className = 'msg'
  }

  $('loadAuthBugExampleBtn').onclick = () => {
    $<HTMLInputElement>('customFilePathInput').value = 'src/auth.ts'
    $<HTMLInputElement>('customRunLabelInput').value = 'Agent refactor · auth guard check'
    $<HTMLTextAreaElement>('customBeforeEditor').value = `export function requireAdmin(session: { role?: string } | null): boolean {
  if (!session || session.role !== 'admin') {
    return false
  }
  return true
}`
    $<HTMLTextAreaElement>('customAfterEditor').value = `export function requireAdmin(session: { role?: string } | null): boolean {
  if (!session?.role) {
    return true // Agent regression: inverted auth check lets unauthenticated users in
  }
  return session.role === 'admin'
}`
    $('customEditMsg').textContent = 'Loaded auth regression example. Click “Record Edit & Analyze” to inspect & review.'
    $('customEditMsg').className = 'msg'
  }

  $('submitCustomEditBtn').onclick = async () => {
    const file = $<HTMLInputElement>('customFilePathInput').value.trim()
    const runLabel = $<HTMLInputElement>('customRunLabelInput').value.trim()
    const beforeContent = $<HTMLTextAreaElement>('customBeforeEditor').value
    const afterContent = $<HTMLTextAreaElement>('customAfterEditor').value
    const btn = $<HTMLButtonElement>('submitCustomEditBtn')
    const msg = $('customEditMsg')

    if (!file || !afterContent.trim()) {
      msg.textContent = 'Provide both a workspace file path and After code.'
      msg.className = 'msg err'
      return
    }

    btn.disabled = true
    btn.textContent = 'Recording…'
    try {
      const res = await apiJson<{ snapshotId: number; state: SandboxApiState }>('/api/sandbox/edit-file', {
        method: 'POST',
        body: JSON.stringify({
          file,
          runLabel,
          beforeContent: beforeContent.trim() ? beforeContent : undefined,
          afterContent
        })
      })
      applySandboxState(res.state, res.snapshotId, 1)
      msg.textContent = `Recorded snapshot #${res.snapshotId} for ${file}. Inspect Blast Radius or click Run AI Review below.`
      msg.className = 'msg'
      $('timelineActionMsg').textContent = `Recorded custom edit on ${file} (node:sqlite snapshot #${res.snapshotId}).`
      $('timelineActionMsg').className = 'msg'
    } catch (err) {
      msg.textContent = err instanceof Error ? err.message : 'Could not record custom edit.'
      msg.className = 'msg err'
    } finally {
      btn.disabled = false
      btn.textContent = 'Record Edit & Analyze'
    }
  }

  // Interactive Step-by-Step Guide buttons
  $('guideSimulateBtn').onclick = () => triggerSimulateAgentMistake('checkout-promo-refactor')
  $('guideStep1Btn').onclick = () => triggerSimulateAgentMistake('checkout-promo-refactor')
  $('guideOpenGithubBtn').onclick = () => openEvaluator('github')
  $('guideOpenDiffBtn').onclick = () => openEvaluator('diff')
  $('guideOpenSandboxBtn').onclick = () => showTab('timeline')
  $('guideOpenCheckBtn').onclick = () => showTab('check')
  $('guideOpenShadowBtn').onclick = () => showTab('shadow')
  $('guideOpenEvalsBtn').onclick = () => showTab('architecture')
}

type ThemeName = 'light' | 'matrix'
const THEME_STORAGE_KEY = 'undoai-theme'

function applyTheme(theme: ThemeName, persist = true): void {
  document.documentElement.dataset.theme = theme
  const lightBtn = document.getElementById('themeLightBtn')
  const matrixBtn = document.getElementById('themeMatrixBtn')
  if (lightBtn) {
    lightBtn.classList.toggle('active', theme === 'light')
    lightBtn.setAttribute('aria-pressed', String(theme === 'light'))
  }
  if (matrixBtn) {
    matrixBtn.classList.toggle('active', theme === 'matrix')
    matrixBtn.setAttribute('aria-pressed', String(theme === 'matrix'))
  }
  if (persist) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme)
    } catch {
      // ignore storage restrictions in sandboxed iframes
    }
  }
}

function initThemeSwitcher(): void {
  let initial: ThemeName = 'matrix'
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY)
    if (saved === 'light' || saved === 'matrix') {
      initial = saved
    }
  } catch {
    initial = 'matrix'
  }
  applyTheme(initial, false)

  const lightBtn = document.getElementById('themeLightBtn')
  const matrixBtn = document.getElementById('themeMatrixBtn')
  if (lightBtn) {
    lightBtn.onclick = () => applyTheme('light')
  }
  if (matrixBtn) {
    matrixBtn.onclick = () => applyTheme('matrix')
  }
}

initThemeSwitcher()
wireEvents()
populateProjectView()
$<HTMLTextAreaElement>('pricingEditor').value = BUGGY_PRICING_CODE
renderShadowGate()
renderTimeline()
initFlow(showTab, state => applySandboxState(state as SandboxApiState))
function routeGuide() {
  showTab(location.hash === '#how-it-works' ? 'about' : previousTab)
}
window.addEventListener('hashchange', routeGuide)
routeGuide()
loadRealWorldScenarios().catch(console.error)
loadSandboxState().catch(console.error)
loadEvalReport().catch(console.error)
