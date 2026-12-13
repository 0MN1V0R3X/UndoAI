import { evaluateFlow } from './forecast.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { reviewChangeWithDualAdapter } from '../src/server/aiReviewer.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATASET_PATH = path.join(__dirname, 'regressions.json')
const REPORT_PATH = path.join(__dirname, 'latest-report.json')

/**
 * Optional Adaption evaluation adapter stub.
 * Remains strictly inactive unless both ADAPTION_API_KEY and ADAPTION_ENDPOINT are configured.
 */
async function sendToAdaptionIfConfigured(reportPayload) {
  const apiKey = (process.env.ADAPTION_API_KEY || '').trim()
  const endpoint = (process.env.ADAPTION_ENDPOINT || '').trim()
  if (!apiKey || !endpoint) {
    return { status: 'not_configured' }
  }

  let parsedUrl
  try {
    parsedUrl = new URL(endpoint)
    if (parsedUrl.protocol !== 'https:') {
      return { status: 'skipped', reason: 'ADAPTION_ENDPOINT must use https://' }
    }
  } catch {
    return { status: 'skipped', reason: 'Invalid ADAPTION_ENDPOINT URL' }
  }

  const res = await fetch(parsedUrl.toString(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify(reportPayload)
  })

  if (!res.ok) {
    return { status: 'error', httpStatus: res.status }
  }
  return { status: 'submitted', httpStatus: res.status }
}

function isFlaggedAsRegression(recommendation) {
  return recommendation === 'Reject' || recommendation === 'Restore' || recommendation === 'Revise'
}

async function runEval() {
  const cases = JSON.parse(fs.readFileSync(DATASET_PATH, 'utf-8'))
  const results = []

  let tp = 0
  let fp = 0
  let tn = 0
  let fn = 0
  let validJsonCount = 0
  let totalLatencyMs = 0

  for (const c of cases) {
    const started = Date.now()
    const verdict = await reviewChangeWithDualAdapter({
      file: c.file,
      kind: c.kind,
      oldContent: c.oldContent,
      newContent: c.newContent
    })
    const latencyMs = Math.max(verdict.latencyMs, Date.now() - started)
    totalLatencyMs += latencyMs
    if (verdict.validJson) validJsonCount += 1

    const predictedRegression = isFlaggedAsRegression(verdict.recommendation)
    const outcome =
      c.expectedRegression && predictedRegression
        ? 'TP'
        : !c.expectedRegression && predictedRegression
          ? 'FP'
          : !c.expectedRegression && !predictedRegression
            ? 'TN'
            : 'FN'

    if (outcome === 'TP') tp += 1
    else if (outcome === 'FP') fp += 1
    else if (outcome === 'TN') tn += 1
    else fn += 1

    results.push({
      id: c.id,
      title: c.title,
      category: c.category,
      file: c.file,
      expectedRegression: c.expectedRegression,
      predictedRegression,
      recommendation: verdict.recommendation,
      provider: verdict.provider,
      source: verdict.source,
      validJson: verdict.validJson,
      retried: verdict.retried,
      latencyMs,
      outcome,
      reason: verdict.reason
    })
  }

  const total = results.length
  const precision = tp + fp > 0 ? Number(((tp / (tp + fp)) * 100).toFixed(1)) : 100
  const recall = tp + fn > 0 ? Number(((tp / (tp + fn)) * 100).toFixed(1)) : 100
  const jsonValidityRate = total > 0 ? Number(((validJsonCount / total) * 100).toFixed(1)) : 0
  const avgLatencyMs = total > 0 ? Number((totalLatencyMs / total).toFixed(1)) : 0

  const report = {
    schemaVersion: 'undoai.eval.v1',
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    aiProviderMode: (process.env.AI_PROVIDER || 'auto').trim(),
    summary: {
      totalCases: total,
      truePositives: tp,
      falsePositives: fp,
      trueNegatives: tn,
      falseNegatives: fn,
      precisionPct: precision,
      recallPct: recall,
      jsonValidityPct: jsonValidityRate,
      avgLatencyMs
    },
    adaptionAdapter: { status: 'not_configured' },
    forecast: await evaluateFlow(),
    cases: results
  }

  console.log('Prompt and verification checks:', report.forecast.passed, '/', report.forecast.total)
  if (report.forecast.passed !== report.forecast.total) process.exitCode = 1
  report.adaptionAdapter = await sendToAdaptionIfConfigured(report)
  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + '\n', 'utf-8')

  console.log('\n## UndoAI Coding-Agent Regression Eval Summary\n')
  console.log('| Case ID | File | Expected | Verdict | Provider | Valid JSON | Latency | Outcome |')
  console.log('| :--- | :--- | :--- | :--- | :--- | :---: | ---: | :---: |')
  for (const r of results) {
    const exp = r.expectedRegression ? 'Regression' : 'Safe'
    console.log(
      `| \`${r.id}\` | \`${r.file}\` | ${exp} | **${r.recommendation}** | ${r.provider} | ${r.validJson ? 'Yes' : 'No'} | ${r.latencyMs} ms | **${r.outcome}** |`
    )
  }
  console.log('\n**Metrics:**')
  console.log(
    `- True Positives: ${tp} | False Positives: ${fp} | True Negatives: ${tn} | False Negatives: ${fn}`
  )
  console.log(
    `- Precision: ${precision}% | Recall: ${recall}% | JSON Validity: ${jsonValidityRate}% | Avg Latency: ${avgLatencyMs} ms`
  )
  console.log(`- Adaption adapter: ${report.adaptionAdapter.status}`)
  console.log(`- Saved report: evals/latest-report.json\n`)
}

runEval().catch((err) => {
  console.error('Eval suite failed:', err)
  process.exit(1)
})
