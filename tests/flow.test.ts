import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createUndoAiApp } from '../server.ts'
import { SandboxWorkspace } from '../src/server/sandbox.ts'
import { forecast } from '../src/server/forecast.ts'
import { parsePatch, verify } from '../src/server/verify.ts'

test('plain and technical guide, clarification and bounded repository evidence', async () => {
  const ws = new SandboxWorkspace()
  try {
    const plain = await forecast({prompt:'Add Google login', sampleMode:true},ws)
    assert.match(plain.meaning[1],/OpenID/)
    assert.equal(plain.context.count,0)
    const project = await forecast({prompt:'Change checkout discount',answer:'Keep the receipt',project:true,sampleMode:true},ws)
    assert.ok(project.context.evidence.some(x=>x.file==='src/cart.ts' && x.dependents.includes('src/checkout.ts')))
    assert.match(project.refined,/Keep the receipt/)
    assert.equal(project.context.count,Object.keys(ws.listFiles()).length)
    assert.equal((await forecast({prompt:'Do something',sampleMode:true})).topic,'general')
  } finally { ws.dispose() }
})

test('hosted excerpts require explicit consent and invalid output falls back', async () => {
  const ws = new SandboxWorkspace()
  const old = process.env.AI_PROVIDER
  try {
    process.env.AI_PROVIDER='auto'
    const request={prompt:'checkout discount',project:true}
    let calls=0, sent=''
    const mock={
      ollama:async()=>{throw Error('offline')},
      featherless:async(data:string)=>{calls++;sent=data;return '{"meaning":false}'}
    }
    assert.equal((await forecast(request,ws,mock)).provider,'rules')
    assert.equal(calls,0)
    assert.equal((await forecast({...request,allowHosted:true},ws,mock)).provider,'rules')
    assert.equal(calls,1)
    assert.match(sent,/calculateCheckoutTotal/)
    const guide=await forecast({prompt:'add login',sampleMode:true})
    const local=await forecast(request,ws,{ollama:async()=>JSON.stringify(guide)})
    assert.equal(local.provider,'ollama')
    assert.equal(local.telemetry.completionStatus,'completed')
    assert.equal(local.context.count,Object.keys(ws.listFiles()).length)

    // Prune gateway also enforces explicit allowHosted consent and reports usage telemetry
    let pruneCalls = 0
    const pruneMock = {
      ollama: async () => { throw Error('offline') },
      prune: async () => {
        pruneCalls += 1
        return {
          text: JSON.stringify(guide),
          model: 'openai/gpt-4o-mini',
          usage: { promptTokens: 90, completionTokens: 45, totalTokens: 135 }
        }
      }
    }
    const deniedPrune = await forecast(request, ws, pruneMock)
    assert.equal(deniedPrune.provider, 'rules')
    assert.equal(deniedPrune.telemetry.completionStatus, 'fallback')
    assert.equal(pruneCalls, 0)

    const allowedPrune = await forecast({ ...request, allowHosted: true }, ws, pruneMock)
    assert.equal(allowedPrune.provider, 'prune')
    assert.equal(allowedPrune.telemetry.completionStatus, 'completed')
    assert.equal(allowedPrune.telemetry.model, 'openai/gpt-4o-mini')
    assert.equal(allowedPrune.telemetry.usage?.totalTokens, 135)
    assert.equal(pruneCalls, 1)
  } finally {
    ws.dispose()
    if(old===undefined) delete process.env.AI_PROVIDER
    else process.env.AI_PROVIDER=old
  }
})

test('unified patch handles multiple hunks, created and deleted files and incomplete input',()=>{
  const diff=['--- a/x.ts','+++ b/x.ts','@@ -1 +1 @@','-old','+new','@@ -5 +5 @@','-one','+two',
    '--- /dev/null','+++ b/new.ts','@@ -0,0 +1 @@','+created','--- a/gone.ts','+++ /dev/null','@@ -1 +0,0 @@','-gone'].join('\n')
  const files=parsePatch(diff)
  assert.equal(files.length,3)
  assert.equal(files[0].after,'new\ntwo')
  assert.equal(files[1].before,null)
  assert.equal(files[2].after,null)
  for (const invalid of ['garbage',diff.slice(0,-5),diff.replaceAll('x.ts','../x.ts'),diff.replace('+new','')]) {
    assert.throws(()=>parsePatch(invalid))
  }
  assert.throws(()=>parsePatch('x'.repeat(40001)))
})

test('verification warns about side effects and never claims execution',()=>{
  const r=verify({prompt:'Change checkout color to teal',checks:['Keep discount','Check mobile UI'],file:'cart.ts',
    before:'return amount - discount',after:'return amount - discount + tax'})
  assert.deepEqual(r.criteria.map(x=>x.status),['At risk','Needs verification'])
  assert.match(r.correction,/cart.ts/)
})

test('forecast endpoints reject invalid requests and leave sandbox unchanged',async()=>{
  const { app,sandbox }=createUndoAiApp()
  const server=app.listen(0,'127.0.0.1')
  try {
    await once(server,'listening')
    const url='http://127.0.0.1:'+(server.address() as {port:number}).port+'/api/'
    const initial=await fetch(url+'sandbox/state')
    const cookie=initial.headers.get('set-cookie')!.split(';')[0]
    const post=(path:string,data:object)=>fetch(url+'forecast'+path,{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify(data)})
    assert.equal((await post('',{prompt:' '})).status,400)
    const guide=await (await post('/refine',{prompt:'Make checkout teal',answer:'Style only',sampleMode:true,project:true})).json()
    assert.ok(guide.context.count>0)
    assert.match(guide.refined,/Style only/)
    assert.equal((await post('/verify',{...guide,diff:'oops'})).status,400)
    assert.equal((await post('/verify',{...guide,file:'x.css',before:'color:blue',after:'color:teal'})).status,200)
    assert.deepEqual(await (await fetch(url+'sandbox/state',{headers:{cookie}})).json(),await initial.json())
  } finally {server.close();sandbox.dispose()}
})
