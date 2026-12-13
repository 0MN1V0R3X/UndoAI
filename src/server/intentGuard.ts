import { stripTypeScriptTypes } from 'node:module'
import type { QuickJSWASMModule } from 'quickjs-emscripten'

// Only built-in scenario proposals have a trusted contract. No host APIs are exposed.
const probes = new Map<string, string>([
  ['src/cart.ts', 'calculateCheckoutTotal([{price:500},{price:350}], "SAVE100").total === 750 && calculateCheckoutTotal([{price:50}], "SAVE100").total === 0 && calculateCheckoutTotal([{price:850}], "").total === 850'],
  ['src/auth.ts', 'requireAdmin(null) === false && requireAdmin({role:"member"}) === false && requireAdmin({role:"admin"}) === true'],
  ['src/billing.ts', 'calculateInvoiceTotal(1100,100) === 1180 && calculateInvoiceTotal(50,100) === 0'],
  ['src/payments.ts', '(() => {chargeCard("order", 10, "probe-secret"); return !logged.includes("probe-secret")})()'],
  ['src/queue.ts', '(() => {let n=0; return processWebhookQueue(()=>{if(++n>5) throw Error();return false}) === false && n === 5 && processWebhookQueue(()=>true) === true})()']
])

export function verifyProposal(engine: QuickJSWASMModule, file: string, source: string | null): boolean {
  const probe = probes.get(file)
  if (!probe || !source || source.length > 32768) return false
  const vm = engine.newContext()
  try {
    vm.runtime.setMemoryLimit(8 * 1024 * 1024)
    const deadline = Date.now() + 100
    vm.runtime.setInterruptHandler(() => Date.now() > deadline)
    const js = stripTypeScriptTypes(source).replace(/^export\s+/gm, '')
    const result = vm.evalCode([
      'let logged=""; const console={log(...args){logged+=JSON.stringify(args)}};',
      js, ';', probe
    ].join('\n'))
    if (result.error) {
      result.error.dispose()
      return false
    }
    try { return vm.dump(result.value) === true } finally { result.value.dispose() }
  } catch {
    return false
  } finally {
    vm.dispose()
  }
}
