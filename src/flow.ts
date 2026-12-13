import './flow.css'
import { computeSideBySideDiff } from './diffAndContext'
import type { forecast } from './server/forecast'
import type { verify } from './server/verify'

type Forecast = Awaited<ReturnType<typeof forecast>>
type Report = ReturnType<typeof verify>
type Workspace = { workspaceId: string; projectLabel?: string; files?: Record<string,string> }
type Tab = 'understand'|'verify'|'timeline'|'check'|'shadow'|'architecture'|'guide'
const el = (id:string) => document.getElementById(id)!
const field = (id:string) => el(id) as HTMLInputElement
const value = (id:string) => field(id).value
function add(parent:HTMLElement, tag:string, text='', cls='') {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = cls
  parent.append(node)
  return node
}
const examples: Record<string,string> = {
  login:'Add Google login to my application.',
  checkout:'Make the checkout button teal without changing the discount or total.',
  speed:'Make the homepage load faster on mobile.'
}
const sample = [
  'diff --git a/theme.css b/theme.css','--- a/theme.css','+++ b/theme.css','@@ -1 +1 @@',
  '-button { background: blue; }','+button { background: teal; }',
  'diff --git a/cart.ts b/cart.ts','--- a/cart.ts','+++ b/cart.ts','@@ -1 +1 @@',
  '-return amount - discount;','+return amount - amount;'
].join('\n')

let workspaceId = '', contextKey = '', active: Forecast | undefined
let generation = 0, verifying = 0
let saved: {prompt:string;answer:string;brief:string;checks:string[]}[] = []
const storageKey = 'undoai-prompts-v1'
function invalidate() {
  generation++
  verifying++
  active = undefined
  for (const id of ['forecast','verifyPanel','report']) el(id).hidden = true
  el('verifyHint').textContent = 'Start with a prompt or try the checkout example.'
  el('askStatus').textContent = ''
}
export function setWorkspace(state: Workspace) {
  const next = JSON.stringify([state.workspaceId,state.projectLabel,state.files])
  if (contextKey && next !== contextKey && field('useProject').checked) {
    invalidate()
    el('askStatus').textContent = 'Your workspace changed. Explain again to refresh the file matches.'
    field('allowForecastHost').checked = false
  }
  contextKey = next
  workspaceId = state.workspaceId
  el('projectLabel').textContent = (state.projectLabel ?? '') + ' · ' + Object.keys(state.files ?? {}).length + ' files'
}
async function post<T>(route:string, body:object):Promise<T> {
  const response = await fetch('/api/' + route, {
    method:'POST', headers:{'Content-Type':'application/json', ...(workspaceId ? {'X-UndoAI-Workspace':workspaceId} : {})},
    body:JSON.stringify(body)
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw Error(data?.error || 'Unable to reach UndoAI. Try again.')
  return data
}
function panel(parent:HTMLElement, title:string) {
  const box = add(parent,'article','','flow-box')
  add(box,'h3',title)
  return box
}
function pair(box:HTMLElement, parts:[string,string]) {
  add(box,'p',parts[0],'plain')
  add(box,'p','Technical · ' + parts[1],'technical')
}
function formatProviderName(name: string): string {
  if (name === 'rules') return 'Built-in guide'
  if (name === 'prune') return 'Prune gateway'
  if (name === 'featherless') return 'Featherless'
  if (name === 'ollama') return 'Ollama local'
  if (name === 'gemini') return 'Gemini'
  return name
}

function showForecast(f:Forecast) {
  const root = el('forecastBody')
  root.replaceChildren()
  const telemetry = f.telemetry
  const metaParts = [formatProviderName(f.provider)]
  if (telemetry?.model) metaParts.push(telemetry.model)
  if (telemetry) {
    metaParts.push(`${telemetry.latencyMs} ms`)
    metaParts.push(telemetry.completionStatus === 'completed' ? 'completed' : 'offline fallback')
    if (telemetry.usage?.totalTokens) {
      metaParts.push(`${telemetry.usage.totalTokens} tokens`)
    }
  }
  add(root,'small','02   UNDERSTAND  /  ' + metaParts.join(' · '))
  add(root,'h2','What your request means')
  if (f.topic === 'general' && f.provider === 'rules') {
    add(root,'p','This is general guidance. A model or a more specific example is needed for a tailored interpretation.','notice')
  }
  pair(root,f.meaning)
  if (f.answer) add(root,'p','Your clarification · ' + f.answer)
  const changes = panel(root,'What your agent may change')
  for (const point of f.changes) pair(changes,point)
  const grid = add(root,'div','','flow-grid')
  pair(panel(grid,'What you gain'),f.benefit)
  pair(panel(grid,'What could go wrong'),f.risk)
  if (f.context.label) {
    const box = panel(root,'Evidence from your project')
    const hasGraphify = f.context.evidence.some((m) => m.source === 'graphify')
    const evidenceBadge = hasGraphify
      ? 'Dependency source: Graphify (graphify-out/graph.json)'
      : 'Dependency source: Static import scan (static-fallback)'
    add(box,'p',f.context.label + ' · ' + f.context.count + ' available files inspected. ' + evidenceBadge + '. Keyword matches suggest where to look; they do not predict exact edits.')
    if (!f.context.evidence.length) add(box,'p','No matching files in the imported sample.')
    for (const match of f.context.evidence) {
      const srcLabel = match.source === 'graphify' ? 'Graphify graph' : 'static-fallback'
      add(box,'strong',`${match.file} (${srcLabel})`)
      add(box,'p',match.dependents.length ? 'What else could break · ' + match.dependents.join(', ') : 'No dependent files found in this sample.')
    }
  } else add(root,'p','Forecast only · No repository inspected. Connect a project to see file matches.','technical')
  const list = add(panel(root,'How to know it works'),'ol')
  for (const check of f.checks) add(list,'li',check)
  el('question').textContent = f.question
  field('brief').value = f.refined
  el('copyStatus').textContent = ''
  el('forecast').hidden = false
  el('verifyHint').textContent = ''
  el('verifyPanel').hidden = false
  el('original').textContent = [f.prompt,f.answer].filter(Boolean).join(' · ')
  el('checkList').replaceChildren()
  f.checks.forEach(c => add(el('checkList'),'li',c))
}

const warnings:Record<string,string> = {
  'Zeroed total calculation':'A shopper could be charged zero. Check the price calculation before shipping.',
  'Pricing changed alongside a visual request':'Your design request also touched the amount customers pay.',
  'Inverted auth check':'Someone without the right account could get access.',
  'Dropped tax calculation':'The invoice might leave out tax.',
  'Sensitive credential logged':'Private information could appear in logs.',
  'Loop termination guard removed':'A failed task could keep retrying forever.',
  'File deletion':'A file was removed. Check whether another part still needs it.',
  'Empty result':'A file now appears empty.',
  'Verification bypass detected':'An important check may have been skipped.'
}
function showReport(report:Report) {
  const root = el('evidence')
  root.replaceChildren()
  const risks = report.findings.filter(f => f.flags.length)
  add(root,'h2',risks.length ? 'Review these changes before shipping' : 'No known warning signs found')
  add(root,'p','Static review only · No code was run. Partial evidence still needs a real test.')
  const box = panel(root,'Your acceptance checks')
  for (const c of report.criteria) {
    add(box,'strong',c.status + (c.files.length ? ' · ' + c.files.join(', ') : ''),c.status === 'At risk' ? 'notice' : '')
    add(box,'p',c.check)
    add(box,'p',c.detail,'technical')
  }
  for (const change of report.findings) {
    const file = panel(root,change.file)
    for (const flag of change.flags) pair(file,[warnings[flag] || 'Check whether this edit was intended.',flag])
    const details = add(file,'details')
    add(details,'summary','Inspect code changes')
    const grid = add(details,'div','','flow-grid')
    const old = add(grid,'pre','Before\n'), next = add(grid,'pre','After\n')
    const { rows } = computeSideBySideDiff(change.before,change.after)
    for (const row of rows) {
      add(old,'span',row.leftText + '\n',row.leftKind)
      add(next,'span',row.rightText + '\n',row.rightKind)
    }
  }
  field('correction').value = report.correction
  el('fixStatus').textContent = ''
  el('report').hidden = false
  root.scrollIntoView({block:'start'})
}

function initCoach() {
  const steps = document.querySelectorAll('#stepList li')
  const details = document.querySelector<HTMLDetailsElement>('#steps')!
  details.open = matchMedia('(min-width: 1050px)').matches
  function update() {
    const verify = !el('view-verify').hidden
    const current = verify
      ? el('verifyPanel').hidden ? 0 : el('report').hidden ? 3 : 4
      : el('forecast').hidden ? 0 : el('brief').matches(':focus') || el('copyStatus').textContent ? 2 : 1
    el('stepCount').textContent = 'Step ' + (current + 1) + ' of ' + steps.length
    steps.forEach((step,i) => {
      if (i === current) step.setAttribute('aria-current','step')
      else step.removeAttribute('aria-current')
    })
  }
  const observer = new MutationObserver(update)
  for (const id of ['view-verify','forecast','verifyPanel','report','copyStatus']) {
    observer.observe(el(id), {attributeFilter:['hidden'],childList:true})
  }
  el('brief').addEventListener('focus',update)
  el('brief').addEventListener('blur',update)
  update()
}

export function initFlow(open:(tab:Tab)=>void, apply:(state:Workspace)=>void) {
  invalidate()
  initCoach()
  const bind = (id:string, fn:()=>void) => { el(id).onclick = fn }
  const error = (e:unknown) => e instanceof Error ? e.message : 'Something went wrong. Please retry.'
  function history() {
    el('past').replaceChildren()
    if (!saved.length) add(el('past'),'p','No prompts saved in this tab.')
    for (const item of saved) {
      add(el('past'),'button',item.prompt).onclick = () => {
        invalidate()
        field('idea').value = item.prompt
        field('clarify').value = item.answer
        field('useProject').checked = false
        field('allowForecastHost').checked = false
        open('understand')
        void explain(false, item)
      }
    }
    try { sessionStorage.setItem(storageKey,JSON.stringify(saved)) } catch { /* Memory only. */ }
  }
  try { saved = JSON.parse(sessionStorage.getItem(storageKey) || '[]') } catch { saved = [] }
  history()
  function remember() {
    if (!active) return
    const { prompt,answer,checks } = active
    saved = [{prompt,answer,checks,brief:value('brief')},...saved.filter(x=>x.prompt!==prompt)].slice(0,10)
    history()
  }
  bind('clearPast',()=>{
    saved = []
    history()
    invalidate()
    for (const id of ['idea','clarify','brief','patch','beforeCode','afterCode','correction']) field(id).value = ''
  })
  async function explain(sampleMode=false, previous?:typeof saved[number]) {
    const prompt = value('idea').trim()
    if (!prompt) { el('askStatus').textContent='Describe what you want the agent to do first.'; field('idea').focus(); return }
    const answer = value('clarify').trim()
    const project = field('useProject').checked
    if (project && !workspaceId) { el('askStatus').textContent='Workspace unavailable. Reload or turn off project context.'; return }
    invalidate()
    const run = generation
    el('askStatus').scrollIntoView({block:'nearest'})
    el('askStatus').textContent = 'Reading your request…'
    field('explain').disabled = true
    if (sampleMode) el('verifyHint').textContent='Preparing the example...'
    const allowHosted = field('allowForecastHost').checked
    field('allowForecastHost').checked = false
    try {
      const f = await post<Forecast>(answer?'forecast/refine':'forecast',{prompt,answer,project,allowHosted,sampleMode})
      if (run !== generation) return
      if (previous) { f.refined=previous.brief; f.checks=previous.checks }
      if (el('original').textContent !== [f.prompt,f.answer].filter(Boolean).join(' \u00b7 ')) {
        for (const id of ['patch','filename','beforeCode','afterCode']) field(id).value=''
      }
      active = f
      el('askStatus').textContent = ''
      showForecast(f)
      remember()
      if (sampleMode) {
        field('format').value='diff'
        format()
        field('patch').value=sample
        el('verifyHint').textContent='Sample · The button changed color. Check the second file for an unintended price change.'
        open('verify')
      } else el('forecast').scrollIntoView({block:'start'})
    } catch(e) {
      if (run === generation) {
        el('askStatus').textContent = error(e)
        if (sampleMode) el('verifyHint').textContent=error(e)
      }
    } finally { field('explain').disabled = false }
  }

  el('askForm').onsubmit = e => { e.preventDefault(); void explain() }
  el('idea').onkeydown = e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void explain() }
  }
  bind('refine',()=>void explain())
  el('clarify').onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void explain() }
  }
  el('brief').onchange=remember
  el('idea').oninput=()=>{invalidate(); field('clarify').value=''}
  el('useProject').onchange=()=>{invalidate(); if(value('idea').trim()) void explain()}
  bind('projectToggle',()=>{
    const box=el('projectBox')
    box.hidden=!box.hidden
    el('projectToggle').setAttribute('aria-expanded',String(!box.hidden))
    if (!box.hidden) field('projectUrl').focus()
  })
  bind('connect',async()=>{
    if (!value('projectUrl').trim()) { el('askStatus').textContent='Enter a public GitHub repository.'; return }
    field('connect').disabled=true
    el('askStatus').textContent='Importing public source files…'
    try {
      const data=await post<{state:Workspace;importedCount:number;totalRepoFiles:number}>('sandbox/import-github',{repoUrl:value('projectUrl')})
      apply(data.state)
      field('useProject').checked=true
      el('projectLabel').textContent += ' of ' + data.totalRepoFiles + ' repository files'
      await explain()
    } catch(e) { el('askStatus').textContent=error(e) }
    finally { field('connect').disabled=false }
  })
  function example(key:string, guided=false) {
    field('idea').value=examples[key]
    field('clarify').value=''
    field('allowForecastHost').checked=false
    field('useProject').checked=false
    void explain(guided)
  }
  document.querySelectorAll<HTMLElement>('[data-example]').forEach(btn=>btn.onclick=()=>example(btn.dataset.example!))
  document.querySelectorAll<HTMLElement>('[data-open]').forEach(btn=>btn.onclick=()=>open(btn.dataset.open as Tab))
  bind('backAsk',()=>open('understand'))
  bind('toVerify',()=>{remember();open('verify')})
  bind('tryExample',()=>{
    if (['patch','beforeCode','afterCode'].some(id=>value(id)) && !window.confirm('Replace your pasted code with the example?')) return
    example('checkout',true)
  })
  function format() {
    el('patchBox').hidden=value('format')!=='diff'
    el('pairBox').hidden=!el('patchBox').hidden
    clearReport()
  }
  function clearReport() {
    verifying++
    el('report').hidden=true
    el('verifyStatus').textContent=''
    el('verifyHint').textContent=''
  }
  el('format').onchange=format
  for (const id of ['patch','filename','beforeCode','afterCode']) el(id).oninput=clearReport
  bind('compare',async()=>{
    if (!active) return
    const run=++verifying
    field('compare').disabled=true
    el('verifyStatus').textContent='Comparing submitted changes…'
    try {
      const change = value('format')==='diff' ? {diff:value('patch')} :
        {file:value('filename'),before:value('beforeCode'),after:value('afterCode')}
      const report=await post<Report>('forecast/verify',{prompt:active.prompt,answer:active.answer,checks:active.checks,...change})
      if (run!==verifying) return
      el('verifyStatus').textContent=''
      showReport(report)
    } catch(e) { if(run===verifying) el('verifyStatus').textContent=error(e) }
    finally {field('compare').disabled=false}
  })
  for (const [button,id,status] of [['copyBrief','brief','copyStatus'],['copyFix','correction','fixStatus']]) {
    bind(button,async()=>{
      try { await navigator.clipboard.writeText(value(id)); el(status).textContent='Copied. Paste into your coding agent.' }
      catch { field(id).select(); el(status).textContent='Text selected. Use your device’s Copy command.' }
    })
  }
}
