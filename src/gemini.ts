import type { TimelineEntry } from './scenarios'
import { computeRiskFlags, parseDeterministicCheck, type IntentCheck } from './sim'

export type SupportedModel = 'gemini-3.5-flash-lite' | 'gemini-4-hydrogen'

export interface ReviewResult {
  change: string
  impact: string
  recommendation: string
  reason: string
  test: string
  source: string
}

export interface DraftResult {
  code: string
  source: string
}

export interface SynthesizedCheckResult {
  check: IntentCheck
  source: string
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  const payload = (await response.json().catch(() => ({}))) as { error?: string } & T
  if (!response.ok) {
    throw new Error(payload.error || `Request failed (${response.status}).`)
  }
  return payload
}

export async function reviewSnapshot(entry: TimelineEntry, model: SupportedModel): Promise<ReviewResult> {
  const flags = computeRiskFlags(entry)
  return postJson<ReviewResult>('/api/gemini/review', {
    entry,
    allowHosted: true,
    localFlags: flags,
    model
  })
}

export async function draftPlaywrightCheck(
  exampleFile: string,
  exampleCode: string,
  instruction: string,
  model: SupportedModel
): Promise<DraftResult> {
  if (!instruction.trim()) {
    throw new Error('Describe what a customer should still be able to do.')
  }
  return postJson<DraftResult>('/api/gemini/draft-check', {
    allowHosted: true,
    exampleFile,
    exampleCode,
    instruction,
    model
  })
}

export async function synthesizeIntentCheck(
  instruction: string,
  model: SupportedModel
): Promise<SynthesizedCheckResult> {
  const clean = instruction.trim()
  if (!clean) {
    throw new Error('Enter an acceptance rule or plain-English expectation.')
  }

  const parsed = parseDeterministicCheck(clean)
  if (parsed) {
    return { check: parsed, source: 'Offline rule parser' }
  }

  return postJson<SynthesizedCheckResult>('/api/gemini/synthesize-check', {
    allowHosted: true,
    instruction: clean,
    model
  })
}
