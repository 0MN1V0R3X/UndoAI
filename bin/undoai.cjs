#!/usr/bin/env node
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')

const rootDir = path.resolve(__dirname, '..')
const { startHub, getDoctorReport, loadEnvIfPresent } = require(path.join(rootDir, 'hub.cjs'))
const launcher = require(path.join(rootDir, 'launcher.cjs'))
const generateChecks = require(path.join(rootDir, 'intent-generate.cjs'))

function printHelp() {
  console.log(`UndoAI — Time Machine, ShadowOS & IntentGuard

Usage:
  undoai [hub] [--browser | --no-open] [--port <n>]
      Open the All-in-One UndoAI desktop Hub window.

  undoai watch [folder=.] [label] [--browser | --no-open] [--port <n>]
      Start watching a project folder inside the UndoAI Hub.

  undoai demo [app|shadow|ai|judge] [--browser | --no-open] [--port <n>]
      Launch an isolated interactive demo (default: app).

  undoai propose <agent> <file> <replacement> [output.json]
      Package a replacement file as a review proposal JSON outside the project.

  undoai generate <folder> "<instruction>" [--write]
      Generate application acceptance checks for .undoai-intent.json.

  undoai check --base main --candidate HEAD --test tests/checkout.spec.ts [--project subfolder]
      Compare two committed revisions with the project Playwright runner.

  undoai generate <folder> --playwright <example.spec.ts> "<instruction>"
      Print a draft Playwright test for review.

  undoai eval
      Run the 8-case coding-agent regression evaluation suite.

  undoai web [--no-open]
      Start the full-stack ShadowOS / UndoAI Web Workbench on port 3000.

  undoai doctor
      Check Node.js, Chrome/Edge, Playwright, QuickJS, and Ollama readiness.

  undoai test [all|core|app|ui|intent|hub|web|branch]
      Run automated verification suites.`)
}

function parseFlags(argv) {
  const args = []
  const flags = { windowMode: 'app', port: 0, write: false, help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--help' || a === '-h') flags.help = true
    else if (a === '--browser') flags.windowMode = 'browser'
    else if (a === '--no-open' || a === '--headless') flags.windowMode = 'none'
    else if (a === '--write') flags.write = true
    else if (a === '--port' && argv[i + 1]) flags.port = Number(argv[++i])
    else if (a.startsWith('--port=')) flags.port = Number(a.slice(7))
    else args.push(a)
  }
  return { args, flags }
}

async function runHubSession(hubOptions, flags) {
  let win = null
  const hub = await startHub({
    ...hubOptions,
    port: flags.port,
    onClose() { win?.close?.() }
  })
  console.log('UndoAI Hub:', hub.url)
  if (flags.windowMode !== 'none') {
    win = launcher.openAppWindow(hub.url, {
      mode: flags.windowMode,
      onClose() { hub.close().catch(() => process.exit(0)) }
    })
    if (win.opened) console.log('Window mode:', win.mode + (win.browser ? ' (' + win.browser + ')' : ''))
  }
  const shutdown = () => { hub.close().then(() => process.exit(0), () => process.exit(1)) }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

async function cmdDoctor() {
  loadEnvIfPresent()
  const doc = await getDoctorReport()
  console.log('UndoAI Environment Check')
  console.log('  Node.js:          ', doc.node, doc.nodeOk ? '(OK)' : '(Requires >= 24)')
  console.log('  App Browser:      ', doc.browser ? doc.browser.kind + ' -> ' + doc.browser.path : 'Missing (install Chrome or Edge)')
  console.log('  playwright-core:  ', doc.playwrightReady ? 'Ready' : 'Missing (run npm ci --ignore-scripts)')
  console.log('  quickjs-emscripten:', doc.quickjsReady ? 'Ready' : 'Missing (run npm ci --ignore-scripts)')
  console.log('  Ollama (local):   ', doc.ollama.reachable ? (doc.ollama.modelReady ? 'Ready (' + doc.ollama.model + ')' : 'Running, missing ' + doc.ollama.model) : 'Not running (optional for AI review)')
  console.log('  Gemini fallback:  ', doc.geminiFallback ? 'Configured' : 'Disabled or missing key')
  console.log('  Featherless (.env):', doc.hosted ? 'Configured (Judge Lab hosted mode)' : 'Not configured (optional)')
  if (!doc.nodeOk || !doc.playwrightReady || !doc.quickjsReady) process.exitCode = 1
}

function cmdPropose(args) {
  const [agent, file, replacement, outArg] = args
  if (!replacement) {
    console.error('Usage: undoai propose <agent> <file> <replacement> [output.json]')
    process.exitCode = 1
    return
  }
  const out = outArg || path.join(os.tmpdir(), 'undoai-proposal-' + crypto.randomUUID().slice(0, 8) + '.json')
  const name = path.relative(process.cwd(), path.resolve(file))
  if (name.startsWith('..') || path.isAbsolute(name)) throw Error('Select a file inside the current working directory.')
  const read = p => new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(p))
  fs.writeFileSync(out, JSON.stringify({ agent, file: name, before: read(file), after: read(replacement) }), { flag: 'wx', mode: 0o600 })
  console.log('Proposal written:', out)
}

async function cmdGenerate(args, flags) {
  const [folder, ...words] = args
  if (!folder || !words.length) {
    console.error('Usage: undoai generate <folder> "<instruction>" [--write]')
    process.exitCode = 1
    return
  }
  if (words[0] === "--playwright") {
    if (flags.write || !words[1]) throw Error("Supply an example test. Playwright drafts print to stdout for review.")
    console.log(await require("../playwright-draft.cjs")(folder,words[1],words.slice(2).join(" ")))
    return
  }
  const target = path.resolve(folder)
  const spec = await generateChecks(target, words.join(' '))
  if (flags.write) {
    const contractPath = path.join(target, '.undoai-intent.json')
    const bakPath = contractPath + '.bak'
    if (fs.existsSync(contractPath) && !fs.existsSync(bakPath)) fs.copyFileSync(contractPath, bakPath)
    const tmp = contractPath + '.' + crypto.randomUUID()
    fs.writeFileSync(tmp, JSON.stringify(spec, null, 2))
    fs.renameSync(tmp, contractPath)
    console.log('Updated', contractPath)
  } else {
    console.log(JSON.stringify(spec, null, 2))
  }
}

function cmdTest(args) {
  const scope = (args[0] || 'all').toLowerCase()
  const suites = {
    branch: [['branch-check-test.cjs']],
    core: [['test.cjs'], ['shadow-test.cjs']],
    app: [['app-test.cjs'], ['app-ui-test.cjs']],
    ui: [['app-ui-test.cjs']],
    intent: [['intent-generate-test.cjs']],
    hub: [['hub-test.cjs']],
    web: [['--test', 'tests/undoai.test.ts']],
    all: [['test.cjs'], ['shadow-test.cjs'], ['app-test.cjs'], ['app-ui-test.cjs'], ['intent-generate-test.cjs'], ['hub-test.cjs'], ['--test', 'tests/undoai.test.ts'], ['branch-check-test.cjs']]
  }
  const list = suites[scope]
  if (!list) {
    console.error('Unknown test scope:', scope)
    process.exitCode = 1
    return
  }
  for (const parts of list) {
    const argv = parts.map((p, i) => (i === parts.length - 1 ? path.join(rootDir, p) : p))
    console.log('\n==> node', parts.join(' '))
    const res = spawnSync(process.execPath, argv, { cwd: rootDir, stdio: 'inherit' })
    if (res.status !== 0) {
      process.exitCode = res.status || 1
      return
    }
  }
}

async function main() {
  const { args, flags } = parseFlags(process.argv.slice(2))
  if (flags.help) { printHelp(); return }
  const cmd = args[0] || 'hub'
  const rest = args.slice(1)

  if (cmd === 'check') {
    process.exitCode = await require('../branch-check.cjs')(rest)
  } else if (cmd === 'hub') {
    await runHubSession({ initialTab: 'home' }, flags)
  } else if (cmd === 'watch') {
    const folder = path.resolve(rest[0] || '.')
    const label = rest[1] || path.basename(folder)
    await runHubSession({ initialTab: 'watch', initialWatch: { folder, label } }, flags)
  } else if (cmd === 'demo') {
    const kind = (rest[0] || 'app').toLowerCase()
    if (kind === 'judge') {
      await runHubSession({ initialTab: 'judge' }, flags)
    } else if (['app', 'shadow', 'ai'].includes(kind)) {
      await runHubSession({ initialTab: 'demo-' + kind, initialDemo: kind }, flags)
    } else {
      throw Error('Unknown demo type: ' + kind + ' (use app, shadow, ai, or judge)')
    }
  } else if (cmd === 'propose') {
    cmdPropose(rest)
  } else if (cmd === 'generate') {
    await cmdGenerate(rest, flags)
  } else if (cmd === 'doctor') {
    await cmdDoctor()
  } else if (cmd === 'eval') {
    const res = spawnSync(process.execPath, [path.join(rootDir, 'evals', 'run-eval.mjs')], { cwd: rootDir, stdio: 'inherit' })
    process.exitCode = res.status ?? 0
  } else if (cmd === 'web') {
    const res = spawnSync(process.execPath, [path.join(rootDir, 'server.ts')], { cwd: rootDir, stdio: 'inherit' })
    process.exitCode = res.status ?? 0
  } else if (cmd === 'test') {
    cmdTest(rest)
  } else if (fs.existsSync(cmd) && fs.statSync(cmd).isDirectory()) {
    await runHubSession({ initialTab: 'watch', initialWatch: { folder: path.resolve(cmd), label: rest[0] || path.basename(path.resolve(cmd)) } }, flags)
  } else {
    console.error('Unknown command:', cmd)
    printHelp()
    process.exitCode = 1
  }
}

main().catch(err => {
  console.error(err.message)
  process.exitCode = 1
})
