import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const key = 'sk-or-v1-fake-secret-only-for-integration-tests'
const models = ['provider/Lead', 'provider/Peer']

// This function runs in the child before any Relay module loads. No outbound
// request is passed through, including the automatic check for local models.
function fakeRouter(key, models) {
  const root = 'https://openrouter.ai/api/v1'
  let turn = 0, catalogs = 0
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input)
    const method = options.method || 'GET'
    const headers = new Headers(options.headers)
    const bearer = headers.get('authorization')
    const body = options.body || ''
    const model = body ? JSON.parse(body).model : undefined
    const authorized = bearer === 'Bearer ' + key
    const misplaced = url.includes(key) || body.includes(key) || [...headers].some(([name, value]) =>
      value.includes(key) && (name !== 'authorization' || !url.startsWith(root + '/')))
    process.send({ url: url.replaceAll(key, '[redacted]'), method, authorized, misplaced, model })
    if (url === 'http://127.0.0.1:11434/v1/models') return Response.json({ data: [] })
    if (url === 'https://other.invalid/v1/models') return Response.json({ data: [] })
    if (!url.startsWith(root + '/') || !authorized) return Response.json({}, { status: 401 })
    if (url === root + '/key' && method === 'GET') {
      return Response.json({ data: { limit: 10, usage: 1.25, limit_remaining: 8.75 } })
    }
    if (url === root + '/credits' && method === 'GET') {
      return Response.json({data:{total_credits:100,total_usage:37}})
    }
    if (url === root + '/models/user' && method === 'GET') {
      if (++catalogs > 1) return Response.json({}, { status: 403 })
      return Response.json({ data: models.map(id => ({ id, name: id, pricing: { prompt: '0.000001', completion: '0.000002' } })) })
    }
    if (url !== root + '/chat/completions' || method !== 'POST') return Response.json({}, { status: 404 })
    const replies = [
      { text: 'I asked for a review.', send: [{ to: 'Peer', message: 'Please check the plan.' }] },
      { text: 'Reviewed.', send: [{ to: 'Lead', message: 'The plan checks out.' }] },
      { text: 'The review is complete.' }
    ]
    const content = JSON.stringify(replies[turn] || { text: 'Unexpected turn.' })
    const n = ++turn
    const usage = { prompt_tokens: n * 10, completion_tokens: n, total_tokens: n * 11, cost: n / 1024 }
    return Response.json({ model, usage, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] })
  }
}

test('OpenRouter uses the scoped catalog, shares a session key and attributes reported costs by model',
  { timeout: 25_000, skip: process.platform === 'win32' }, async t => {
    const data = await realpath(await mkdtemp(join(tmpdir(), 'relay-router-')))
    const portProbe = createServer()
    portProbe.listen(0, '127.0.0.1')
    await once(portProbe, 'listening')
    const port = portProbe.address().port
    await new Promise(resolve => portProbe.close(resolve))
    const origin = 'http://127.0.0.1:' + port
    for (const name of ['codex', 'claude']) await writeFile(join(data, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const preload = '(' + fakeRouter + ')(' + JSON.stringify(key) + ',' + JSON.stringify(models) + ')'
    const main = fileURLToPath(new URL('../server/main.mjs', import.meta.url))
    const child = spawn(process.execPath, ['--import=data:text/javascript,' + encodeURIComponent(preload), main], {
      cwd: data, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { PATH: data + delimiter + process.env.PATH, HOME: data, RELAY_DATA_DIR: data, RELAY_PORT: String(port) }
    })
    const requests = []
    let stderr = ''
    child.on('message', event => requests.push(event))
    child.stderr.on('data', chunk => { stderr += chunk })
    const exit = once(child, 'exit')
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM')
        const timer = setTimeout(() => child.kill('SIGKILL'), 2000)
        try { await exit } finally { clearTimeout(timer) }
      }
      await rm(data, { recursive: true, force: true })
    })
    await Promise.race([
      once(child.stdout, 'data', { signal: AbortSignal.timeout(10_000) }).then(([chunk]) => assert.ok(chunk.toString().includes(origin))),
      exit.then(() => { throw Error('Relay exited before startup: ' + stderr) })
    ])
    const api = async (action, body, expected = 200) => {
      const response = await fetch(origin + '/api/' + action, {
        method: body ? 'POST' : 'GET',
        headers: { origin, 'x-relay': '1', 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(5000)
      })
      const json = await response.json()
      assert.ok(!JSON.stringify(json).includes(key), 'The HTTP response exposed the key')
      assert.equal(response.status, expected, action + ' returned ' + JSON.stringify(json))
      return json
    }
    const room = (await api('state')).rooms[0].id
    const connected = await api('router-connect', { apiKey: key })
    assert.equal(connected.account.remaining, 8.75)
    assert.deepEqual(connected.models.map(m => m.id).sort(), models)
    await api('router-add', { room, models: ['provider/Blocked'] }, 400)
    const { ids } = await api('router-add', { room, models, invite: true, files: false })
    assert.equal(new Set(ids).size, 2)
    const state = await api('state')
    const agents = ids.map(id => state.agents.find(a => a.id === id))
    const [lead, peer] = models.map(id => agents.find(a => a.model === id))
    assert.deepEqual([lead.name, peer.name], ['Lead', 'Peer'])
    assert.ok(agents.every(a => a.provider === 'openrouter' && a.ready && a.invite && !a.files))
    await api('models', { id: lead.id, provider: 'openai', baseUrl: 'https://other.invalid/v1' })
    await api('room', { room, lead: lead.id, auto: true, limit: 3 })
    await api('send', { room, message: 'Ask for a peer review and summarize it.' })
    const readChat = async () => (await api('state?room=' + room)).rooms.find(r => r.id === room)
    const deadline = Date.now() + 7000
    let chat
    do {
      assert.ok(Date.now() < deadline, 'The round did not finish')
      await sleep(25)
      chat = await readChat()
    } while (chat.running || chat.progress)
    assert.deepEqual(chat.messages.filter(m => m.kind === 'error'), [])
    assert.deepEqual(chat.messages.filter(m => m.kind === 'direct').map(m => [m.from, m.to]),
      [[lead.id, peer.id], [peer.id, lead.id]])
    assert.equal(chat.messages.at(-1).from, lead.id)
    assert.equal(chat.messages.at(-1).text, 'The review is complete.')
    assert.equal(chat.usage.length, 2)
    for (const [model, calls, n] of [[models[0], 2, 4], [models[1], 1, 2]]) {
      const usage = chat.usage.find(u => u.model === model)
      assert.equal(usage.provider, 'openrouter')
      assert.equal(usage.calls, calls)
      assert.equal(usage.inputTokens, n * 10)
      assert.equal(usage.outputTokens, n)
      assert.equal(usage.totalTokens, n * 11)
      assert.equal(usage.costUsd, n / 1024)
      assert.equal(usage.costType, 'reported')
    }
    const persisted = await readFile(join(data, 'state.json'), 'utf8')
    assert.ok(!persisted.includes(key), 'The persisted state exposed the key')
    assert.deepEqual(JSON.parse(persisted).rooms.find(r => r.id === room).usage, chat.usage)
    const balance = await api('budget-provider',{id:lead.id})
    assert.equal(balance.key.percent,12.5)
    assert.equal(balance.account.percent,37)
    const targets = await api('budget-save',{id:'@all',tokens:220,usd:1})
    const allAgents = view => view.agents.find(a=>a.id==='@all').local
    assert.equal(allAgents(targets).tokens.percent,30)
    assert.equal(allAgents(targets).cost.used,6/1024)
    const scheduled = await api('schedule-save',{frequency:'interval',minutes:10,lead:peer.id,
      message:'Check progress.',title:'Progress',enabled:false})
    const run = await api('schedule-run',scheduled)
    assert.ok(run.room && run.room!==room)
    const end=Date.now()+7000
    let status, scheduledRoom
    do {
      assert.ok(Date.now()<end,'The scheduled chat did not finish')
      await sleep(25)
      const current=await api('state?room='+run.room)
      status=current.schedules.find(s=>s.id===scheduled.id).history[0]
      scheduledRoom=current.rooms.find(r=>r.id===run.room)
    } while (status.status==='running')
    assert.equal(status.status,'completed')
    assert.equal(status.room,run.room)
    assert.equal(scheduledRoom.lead,peer.id)
    assert.equal(scheduledRoom.auto,false)
    assert.equal(scheduledRoom.writable,false)
    assert.equal(scheduledRoom.usage[0].totalTokens,44)
    const updated = allAgents(await api('budget-view',{}))
    assert.equal(updated.tokens.percent,50)
    assert.equal(updated.calls,4)
    assert.equal(updated.cost.used,10/1024)
    await api('schedule-delete',scheduled)
    await api('router-forget', {})
    const disconnected = await api('state')
    for (const id of ids) assert.equal(disconnected.agents.find(a => a.id === id).ready, false)
    await api('send', { room, message: 'This must not invoke the disconnected model.' }, 400)
    assert.deepEqual((await readChat()).usage, chat.usage)
    // The second attempt receives a forbidden scoped catalog. A public fallback
    // would expose models this key cannot use and appear in the recorded URLs.
    await api('router-connect', { apiKey: key }, 400)
    assert.equal((await api('state')).router.connected, false)
    const prefix = 'https://openrouter.ai/api/v1'
    const routed = requests.filter(req => req.url.startsWith(prefix + '/'))
    assert.ok(requests.every(req => !req.misplaced))
    assert.ok(requests.some(req => req.url === 'https://other.invalid/v1/models' && !req.authorized))
    assert.ok(routed.every(req => req.authorized))
    assert.deepEqual(routed.filter(req => req.method === 'GET').map(req => req.url).sort(),
      [prefix + '/credits', prefix + '/key', prefix + '/key', prefix + '/key', prefix + '/models/user', prefix + '/models/user'])
    assert.deepEqual(routed.filter(req => req.method === 'POST').map(req => [req.url, req.model]),
      [models[0], models[1], models[0],models[1]].map(model => [prefix + '/chat/completions', model]))
    assert.ok(!stderr.includes(key))
  })
