const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { chromium } = require('playwright-core')
const net = require('node:net')

async function run() {
  const socket = net.createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  socket.close()
  await once(socket, 'close')
  const origin = 'http://127.0.0.1:' + port
  const server = spawn(process.execPath, ['server.ts'], {
    env: { ...process.env, NODE_ENV:'production', PORT:String(port), HOST:'127.0.0.1', AI_PROVIDER:'off' },
    stdio: ['ignore', 'pipe', 'inherit']
  })
  let browser
  try {
    await once(server.stdout, 'data', { signal: AbortSignal.timeout(15000) })
    browser = await chromium.launch({ channel: process.env.UNDOAI_BROWSER || 'chrome' })
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.setDefaultTimeout(8000)
    for (const route of ['/', '/index.html', '/workbench.html']) {
      await page.goto(origin + route)
      await page.waitForFunction(() => document.querySelector('#scenarioSelect')?.options.length >= 5)
      await page.waitForFunction(() => document.querySelector('#statEvalScore')?.textContent.includes('/16'))
      assert.equal(await page.locator('a[download][href="/UndoAI-Native.zip"]').count(), 1)
    }
    const response = page.waitForResponse(r => r.url().endsWith('/simulate-mistake'))
    await page.locator('#topSimulateBtn').click()
    const change = await (await response).json()
    const proposal = change.createdIds.at(-1)
    await page.locator('[data-entry-id="' + proposal + '"]:visible').first().click()
    async function decide(button, action, status) {
      const reply = page.waitForResponse(r => r.url().endsWith('/' + action))
      await page.locator(button).click()
      const result = await reply
      assert.equal(result.status(), status)
      return result.json()
    }
    await decide('#approveProposalBtn', 'approve', 409)
    await decide('#repairProposalBtn', 'repair', 200)
    await page.locator('#repairProposalBtn').waitFor({ state: 'hidden' })
    const applied = await decide('#approveProposalBtn', 'approve', 200)
    assert.match(applied.state.files['src/cart.ts'], /subtotal - discount/)
    assert.match(applied.state.files['src/theme.css'], /#14B8A6/)

    await page.goto(origin + '/UndoAI-Demo.html')
    await page.waitForSelector('#list button')
    const zip = await fetch(origin + '/UndoAI-Native.zip')
    assert.match(zip.headers.get('content-type'), /zip/)
    assert.equal(Buffer.from(await zip.arrayBuffer()).readUInt32LE(0), 0x04034b50)
    assert.equal((await fetch(origin + '/missing.js')).status, 404)
    assert.deepEqual(errors, [])
    console.log('PASS workbench routes, blocked change, verified repair, benchmark, rollback UI, native ZIP and missing assets')
  } finally {
    await browser?.close()
    server.kill()
  }
}
run().catch(err => { console.error(err); process.exitCode = 1 })
