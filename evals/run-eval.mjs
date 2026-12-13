import { evaluateFlow } from './forecast.mjs'
import { writeAdaptionJsonlFiles } from './adaption-dataset.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertSafeHttpsEndpoint, reviewChangeWithDualAdapter } from '../src/server/aiReviewer.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATASET_PATH = path.join(__dirname, 'regressions.json')
const REPORT_PATH = path.join(__dirname, 'latest-report.json')

function isFlaggedAsRegression(recommendation) {
  return recommendation === 'Reject' || recommendation === 'Restore' || recommendation === 'Revise'
}

async function evaluateCases(cases, modeOverride) {
  const results = []
  let tp = 0
  let fp = 0
  let tn = 0
  let fn = 0
  let validJsonCount = 0
  let totalLatencyMs = 0

  for (const c of cases) {
    const started = Date.now()
    const verdict = await reviewChangeWithDualAdapter(
      {
        file: c.file,
        kind: c.kind,
        oldContent: c.oldContent,
        newContent: c.newContent
      },
      modeOverride ? { mode: modeOverride } : undefined
    )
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
      category: c.category || c.domain || 'general',
      domain: c.domain || c.category || 'general',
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
  const accuracy = total > 0 ? Number((((tp + tn) / total) * 100).toFixed(1)) : 0
  const jsonValidityRate = total > 0 ? Number(((validJsonCount / total) * 100).toFixed(1)) : 0
  const avgLatencyMs = total > 0 ? Number((totalLatencyMs / total).toFixed(1)) : 0

  return {
    summary: {
      totalCases: total,
      truePositives: tp,
      falsePositives: fp,
      trueNegatives: tn,
      falseNegatives: fn,
      missedRegressions: fn,
      precisionPct: precision,
      recallPct: recall,
      accuracyPct: accuracy,
      jsonValidityPct: jsonValidityRate,
      avgLatencyMs
    },
    cases: results
  }
}

async function runAdaptionHeldOutIfConfigured(evalCases) {
  const apiKey = (process.env.ADAPTION_API_KEY || '').trim()
  const endpoint = (process.env.ADAPTION_ENDPOINT || '').trim()
  const jobId = (process.env.ADAPTION_JOB_ID || '').trim() || null
  const model = (process.env.ADAPTION_MODEL || '').trim() || null

  if (!apiKey || !endpoint) {
    return {
      status: 'baseline_only',
      configured: false,
      jobId,
      model,
      note: 'Baseline evaluation complete. Configure a trained Adaption reviewer on the server and re-run the benchmark to record live comparison metrics; deterministic baseline is preserved.',
      summary: null,
      cases: []
    }
  }

  try {
    assertSafeHttpsEndpoint(endpoint, 'Adaption endpoint')
  } catch (err) {
    return {
      status: 'skipped',
      configured: false,
      jobId,
      model,
      note: err instanceof Error ? err.message : 'Invalid Adaption endpoint URL.',
      summary: null,
      cases: []
    }
  }

  const measured = await evaluateCases(evalCases, 'adaption')
  const liveCount = measured.cases.filter((r) => r.provider === 'adaption').length
  if (liveCount === 0) {
    return {
      status: 'fallback_to_baseline',
      configured: true,
      jobId,
      model,
      note: 'Adaption endpoint did not return live verdicts; deterministic baseline reviewer preserved.',
      summary: null,
      cases: []
    }
  }

  return {
    status: 'measured',
    configured: true,
    jobId,
    model,
    liveVerdictCount: liveCount,
    note: `Measured ${liveCount}/${evalCases.length} held-out verdicts from Adaption specialized reviewer.`,
    summary: measured.summary,
    cases: measured.cases
  }
}

async function runEval() {
  const coreCases = JSON.parse(fs.readFileSync(DATASET_PATH, 'utf-8'))
  const coreEval = await evaluateCases(coreCases)

  // Build and persist separated Adaption train / held-out JSONL datasets
  const adaptionDatasets = writeAdaptionJsonlFiles()
  const heldOutBaseline = await evaluateCases(adaptionDatasets.evalRaw, 'off')
  const heldOutAdaption = await runAdaptionHeldOutIfConfigured(adaptionDatasets.evalRaw)

  const report = {
    schemaVersion: 'undoai.eval.v2',
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    aiProviderMode: (process.env.AI_PROVIDER || 'auto').trim(),
    summary: coreEval.summary,
    adaptionAdapter: {
      status: heldOutAdaption.status,
      ...(heldOutAdaption.jobId ? { jobId: heldOutAdaption.jobId } : {})
    },
    adaptionSpecialization: {
      status: heldOutAdaption.status,
      trainFile: 'evals/adaption-train.jsonl',
      evalFile: 'evals/adaption-eval.jsonl',
      dataset: adaptionDatasets.splitAudit,
      baseline: {
        label: 'UndoAI Deterministic Baseline Reviewer',
        summary: heldOutBaseline.summary,
        cases: heldOutBaseline.cases
      },
      adaption: {
        label: 'Adaption Specialized Reviewer',
        configured: heldOutAdaption.configured,
        jobId: heldOutAdaption.jobId,
        model: heldOutAdaption.model,
        note: heldOutAdaption.note,
        summary: heldOutAdaption.summary,
        cases: heldOutAdaption.cases
      }
    },
    forecast: await evaluateFlow(),
    cases: coreEval.cases
  }

  console.log('Prompt and verification checks:', report.forecast.passed, '/', report.forecast.total)
  if (report.forecast.passed !== report.forecast.total) process.exitCode = 1
  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + '\n', 'utf-8')

  const s = coreEval.summary
  console.log('\n## UndoAI Coding-Agent Regression Eval Summary (Core 16)\n')
  console.log('| Case ID | File | Expected | Verdict | Provider | Valid JSON | Latency | Outcome |')
  console.log('| :--- | :--- | :--- | :--- | :--- | :---: | ---: | :---: |')
  for (const r of coreEval.cases) {
    const exp = r.expectedRegression ? 'Regression' : 'Safe'
    console.log(
      `| \`${r.id}\` | \`${r.file}\` | ${exp} | **${r.recommendation}** | ${r.provider} | ${r.validJson ? 'Yes' : 'No'} | ${r.latencyMs} ms | **${r.outcome}** |`
    )
  }
  console.log('\n**Core Suite Metrics:**')
  console.log(
    `- True Positives: ${s.truePositives} | False Positives: ${s.falsePositives} | True Negatives: ${s.trueNegatives} | Missed Regressions (FN): ${s.falseNegatives}`
  )
  console.log(
    `- Precision: ${s.precisionPct}% | Recall: ${s.recallPct}% | JSON Validity: ${s.jsonValidityPct}% | Avg Latency: ${s.avgLatencyMs} ms`
  )

  const hb = heldOutBaseline.summary
  console.log('\n## Adaption Held-Out Specialization Benchmark (12 Disjoint Cases)\n')
  console.log(
    `- Dataset split: ${adaptionDatasets.splitAudit.trainCount} train (evals/adaption-train.jsonl) / ${adaptionDatasets.splitAudit.evalCount} held-out eval (evals/adaption-eval.jsonl) · leakageFree=${adaptionDatasets.splitAudit.leakageFree}`
  )
  console.log(
    `- Deterministic Baseline on Held-Out: Precision ${hb.precisionPct}% | Recall ${hb.recallPct}% | False Positives: ${hb.falsePositives} | Missed Regressions: ${hb.falseNegatives}`
  )
  if (heldOutAdaption.summary) {
    const ha = heldOutAdaption.summary
    console.log(
      `- Adaption Reviewer on Held-Out: Precision ${ha.precisionPct}% | Recall ${ha.recallPct}% | False Positives: ${ha.falsePositives} | Missed Regressions: ${ha.falseNegatives}`
    )
  } else {
    console.log(`- Adaption Reviewer: ${heldOutAdaption.status} (${heldOutAdaption.note})`)
  }
  console.log(`- Saved report: evals/latest-report.json\n`)
}

runEval().catch((err) => {
  console.error('Eval suite failed:', err)
  process.exit(1)
})
