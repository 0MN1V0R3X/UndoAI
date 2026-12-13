import { detectCodeRiskSignals } from './aiReviewer.ts'
import { input, invalid } from './forecast.ts'

type Change = { file: string; before: string | null; after: string | null }
function pathName(path: string) {
  if (!path || path.length > 240 || /[\\:\x00-\x1f]/.test(path) || path.split('/').some(s => !s || s === '..' || s === '.')) invalid('Use a relative project filename.')
  return path
}
function validate(change: Change) {
  if (change.before === change.after) invalid('The two versions are identical.')
  for (const text of [change.before, change.after]) {
    if (text && text.split('\n').length > 500) invalid('Review up to 500 lines per version at a time.')
  }
  return change
}

// Parse text only. Never apply a patch or resolve its paths on disk.
export function parsePatch(raw: string): Change[] {
  input(raw, 40000)
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  const changes: Change[] = []
  let i = 0
  const bad = () => invalid('Paste a complete unified text diff, including --- and +++ headers and @@ ranges. Binary and rename-only changes need separate review.')
  while (i < lines.length) {
    if (!lines[i]) { i++; continue }
    if (lines[i].startsWith('diff --git ')) i++
    while (/^(index |new file mode |deleted file mode |old mode |new mode )/.test(lines[i] ?? '')) i++
    if (!lines[i]?.startsWith('--- ') || !lines[i+1]?.startsWith('+++ ')) bad()
    const name = () => lines[i++].slice(4).split('\t')[0].replace(/^[ab]\//, '')
    const from = name(), to = name()
    if (from !== '/dev/null' && to !== '/dev/null' && from !== to) bad()
    const file = pathName(to === '/dev/null' ? from : to)
    if (changes.length >= 12 || changes.some(c => c.file === file)) invalid('Submit up to 12 distinct files per review.')
    const before: string[] = [], after: string[] = []
    if (!lines[i]?.startsWith('@@ ')) bad()
    while (lines[i]?.startsWith('@@ ')) {
      const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(lines[i++])
      if (!header) return bad()
      let left = Number(header[1] ?? 1), right = Number(header[2] ?? 1)
      if (left + right > 1000 || left + right === 0) bad()
      while (left || right) {
        const line = lines[i++]
        if (line === '\\ No newline at end of file') continue
        if (!line || !' +-'.includes(line[0])) bad()
        if (line[0] !== '+') { before.push(line.slice(1)); left-- }
        if (line[0] !== '-') { after.push(line.slice(1)); right-- }
        if (left < 0 || right < 0) bad()
      }
      if (lines[i] === '\\ No newline at end of file') i++
    }
    if ((from === '/dev/null' && before.length) || (to === '/dev/null' && after.length)) bad()
    changes.push(validate({ file, before: from === '/dev/null' ? null : before.join('\n'), after: to === '/dev/null' ? null : after.join('\n') }))
  }
  if (!changes.length) bad()
  return changes
}

export function verify(body: Record<string, unknown>) {
  const prompt = [input(body.prompt), body.answer ? input(body.answer, 1000) : ''].filter(Boolean).join('\n')
  if (!Array.isArray(body.checks) || !body.checks.length || body.checks.length > 8) invalid('Explain your prompt first.')
  const checks = body.checks.map(c => input(c, 360))
  const changes = typeof body.diff === 'string' ? parsePatch(body.diff) : (() => {
    if (typeof body.before !== 'string' || typeof body.after !== 'string' || body.before.length + body.after.length > 40000) invalid('Provide both versions, up to 40,000 characters total.')
    return [validate({ file: pathName(input(body.file, 240)), before: body.before, after: body.after })]
  })()
  const findings = changes.map(change => {
    const flags = detectCodeRiskSignals({ file: change.file, kind:'Modified', oldContent: change.before, newContent: change.after })
    if (typeof body.diff === 'string') {
      const index = flags.indexOf('More than half the text removed')
      if (index >= 0) flags.splice(index, 1)
    }
    const visual = /\b(teal|color|colour|style|appearance|theme)\b/i.test(prompt)
    const prices = (text: string | null) => (text ?? '').split('\n')
      .filter(line => /\b(discount|subtotal|amount|total|tax)\b/i.test(line))
      .map(line => line.trim()).join('\n')
    if (visual && prices(change.before) !== prices(change.after)) {
      flags.push('Pricing changed alongside a visual request')
    }
    return { ...change, flags }
  })
  const criteria = checks.map(check => {
    const relevant = findings.filter(f => f.flags.some(flag =>
      (/discount|amount|receipt|total|price|pay/i.test(check) && /total|pricing|tax/i.test(flag)) ||
      (/sign|private|account/i.test(check) && /auth/i.test(flag)) || flag === 'File deletion'))
    const teal = /\bteal\b/i.test(prompt) && /appearance|checkout change|teal/i.test(check)
      ? findings.filter(f => /(?:background(?:-color)?|color)\s*:\s*(?:teal\b|#14b8a6\b)/i.test(f.after ?? '') &&
        !/(?:background(?:-color)?|color)\s*:\s*(?:teal\b|#14b8a6\b)/i.test(f.before ?? '')) : []
    const markers = check.toLowerCase().match(/[a-z]{5,}/g)?.filter(w =>
      !['should','after','before','existing','requested','check','still','change','works','behavior'].includes(w)) ?? []
    const matches = findings.filter(f => markers.some(word =>
      (f.after ?? '').toLowerCase().includes(word) && !(f.before ?? '').toLowerCase().includes(word)))
    const evidence = relevant.length ? relevant : teal.length ? teal : matches
    return { check, status: relevant.length ? 'At risk' : evidence.length ? 'Partial evidence' : 'Needs verification',
      files: evidence.map(f => f.file), detail: relevant.length ? 'A warning may affect this requirement.' : teal.length ? 'A teal style appears in the changes. Check which control it affects.' : matches.length ? 'A related word appears in new code. Confirm the behavior.' : 'Run this check in the app.' }
  })
  const issues = findings.flatMap(f => f.flags.map(flag => f.file + ' - ' + flag))
  return { findings, criteria, correction: [prompt, ...issues.map(i => 'Investigate: ' + i),
    'Keep unrelated edits intact. Demonstrate these checks and report anything untested:', ...checks.map(c => '- ' + c)].join('\n') }
}
