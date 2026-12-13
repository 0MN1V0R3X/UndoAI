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
    for (const file of ['robots.txt', 'sitemap.xml']) {
      const response = await fetch(origin + '/' + file)
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('set-cookie'), null)
      const body = await response.text()
      if (file === 'robots.txt') {
        assert.match(response.headers.get('content-type'), /text\/plain/)
        assert.ok(body.includes('Sitemap: https://undoai-x.ai.studio/sitemap.xml'))
      } else {
        assert.match(response.headers.get('content-type'), /xml/)
        assert.ok(body.includes('<loc>https://undoai-x.ai.studio/</loc>'))
      }
    }
    for (const route of ['/', '/index.html', '/workbench.html']) {
      await page.goto(origin + route)
      await page.waitForFunction(() => document.querySelector('#scenarioSelect')?.options.length >= 5)
      await page.waitForFunction(() => document.querySelector('#statEvalScore')?.textContent.includes('/16'))
      assert.equal(await page.locator('#statAiProvider').textContent(), 'On demand')
      assert.equal(await page.locator('#runAiReviewBtn').getAttribute('title'), 'Request a hosted review of the selected change')
      assert.equal(await page.locator('a[download][href="/UndoAI-Native.zip"]').count(), 1)
    }
    for (const width of [320, 390, 768, 801, 1280]) {
      await page.setViewportSize({width,height:800})
      for (const theme of ['light','matrix']) {
        const button = page.locator('[data-theme-value="' + theme + '"]')
        await button.click()
        assert.equal(await button.getAttribute('aria-pressed'), 'true')
        assert.equal(await page.locator('html').getAttribute('data-theme'), theme)
        assert.ok(await page.evaluate(() => {
          const brand = document.querySelector('.brand').getBoundingClientRect()
          const toggle = document.querySelector('.theme-switcher').getBoundingClientRect()
          const tabs = document.querySelector('.tabs')
          return brand.right <= toggle.left && toggle.right <= innerWidth &&
            tabs.scrollWidth <= tabs.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth
        }), 'Header overflow at ' + width)
        if (width === 390) {
          await page.reload()
          await page.waitForSelector('[data-theme-value="' + theme + '"][aria-pressed="true"]')
        }
      }
    }
    await page.locator('#idea').fill('Add Google login')
    await page.locator('.coach a').click()
    await page.waitForSelector('#view-about:not([hidden])')
    for (const width of [320, 1280]) {
      await page.setViewportSize({width,height:800})
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
    await page.locator('#view-about [data-open="understand"]').click()
    assert.equal(await page.locator('#idea').inputValue(), 'Add Google login')
    await page.locator('#explain').click()
    await page.locator('#forecast').waitFor()
    await page.waitForSelector('#stepList li:nth-child(2)[aria-current]', {state:'attached'})
    assert.match(await page.locator('#forecastBody').innerText(), /OpenID/)
    await page.locator('#clarify').fill('Keep password login')
    await page.locator('#clarify').press('Enter')
    await page.waitForFunction(() => document.querySelector('#brief').value.includes('Keep password login'))
    await page.locator('#brief').fill('Use Google and keep passwords')
    await page.locator('#toVerify').click()
    assert.equal(await page.locator('#stepCount').textContent(),'Step 4 of 5')
    await page.locator('#format').selectOption('pair')
    await page.locator('#filename').fill('login.ts')
    await page.locator('#beforeCode').fill('const previous = 1')
    await page.locator('#afterCode').fill('const google = 2')
    await page.locator('#compare').click()
    await page.locator('#report').waitFor()
    assert.equal(await page.locator('#stepCount').textContent(),'Step 5 of 5')
    assert.match(await page.locator('#report').innerText(), /Needs verification/)
    await page.locator('#backAsk').click()
    assert.equal(await page.locator('#brief').inputValue(),'Use Google and keep passwords')
    await page.locator('#projectToggle').click()
    await page.locator('#useProject').check()
    await page.getByText('Evidence from your project').waitFor()
    await page.setViewportSize({width:390,height:844})
    await page.locator('[data-tab="verify"]').click()
    page.once('dialog', dialog=>dialog.accept())
    await page.locator('#tryExample').click()
    await page.waitForFunction(()=>document.querySelector('#patch').value.includes('amount - amount'))
    await page.locator('#compare').click()
    await page.locator('#report').waitFor()
    assert.match(await page.locator('#report').innerText(), /At risk/)
    assert.match(await page.locator('#report').innerText(), /Partial evidence/)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await page.locator('[data-tab="timeline"]').click()
    await page.locator('.saved summary').click()
    await page.locator('#past button').first().waitFor()
    await page.locator('#clearPast').click()
    assert.equal(await page.locator('#past button').count(),0)
    await page.setViewportSize({width:1280,height:800})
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
    console.log('PASS prompt, clarify, desktop and mobile verification, history, workbench routes, blocked change, verified repair, benchmark, rollback UI, native ZIP and missing assets')
  } finally {
    await browser?.close()
    server.kill()
  }
}
run().catch(err => { console.error(err); process.exitCode = 1 })
