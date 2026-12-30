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

async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}

async function launch(data, baseUrl) {
  const probe = createServer()
  const port = await listen(probe)
  await new Promise(resolve => probe.close(resolve))
  const origin = 'http://127.0.0.1:' + port
  // Avoid the developer's installed CLI accounts and the automatic Ollama probe.
  const preload = `
    const request = globalThis.fetch
    globalThis.fetch = (url, options) => {
      if (url === 'http://127.0.0.1:11434/v1/models') return Promise.resolve(Response.json({data: []}))
      if (url !== ${JSON.stringify(baseUrl + '/chat/completions')}) throw Error('Unexpected model request')
      return request(url, options)
    }
  `
  const script = fileURLToPath(new URL('../server/main.mjs', import.meta.url))
  const child = spawn(process.execPath, ['--import=data:text/javascript,' + encodeURIComponent(preload), script], {
    cwd: data, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: data + delimiter + process.env.PATH, HOME: data, RELAY_DATA_DIR: data, RELAY_PORT: String(port) }
  })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk })
  const exit = once(child, 'exit')
  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null) return
    child.kill('SIGTERM')
    const timer = setTimeout(() => child.kill('SIGKILL'), 2000)
    try { await exit } finally { clearTimeout(timer) }
  }
  try {
    const ready = await Promise.race([
      once(child.stdout, 'data', { signal: AbortSignal.timeout(10_000) }).then(([chunk]) => chunk.toString()),
      exit.then(() => { throw new Error('Relay exited during startup: ' + stderr) })
    ])
    assert.ok(ready.includes(origin), ready)
  } catch (error) {
    await stop()
    throw error
  }

  const url = origin + '/api/'
  async function api(action, body) {
    const res = await fetch(url + action, {
      method: body ? 'POST' : 'GET',
      headers: { origin, 'x-relay': '1', 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(5000)
    })
    const json = await res.json()
    assert.equal(res.status, 200, JSON.stringify(json))
    return json
  }
  return { api, url, stop }
}

test('local HTTP server routes peer reviews, writes and persists files, and forgets keys on restart',
  { timeout: 30_000, skip: process.platform === 'win32' }, async t => {
    const data = await realpath(await mkdtemp(join(tmpdir(), 'relay-http-')))
    const calls = []
    const script = [
      { text: '开始协作。', send: [{ to: 'B', message: 'create first draft' }] },
      { text: '初稿已写。', files: [{ path: 'report.txt', content: 'draft one\n' }],
        send: [{ to: 'C', message: 'check draft privately' }] },
      { text: '已检查初稿。', send: [{ to: 'B', message: 'revise draft privately' }] },
      { text: '已修订。', files: [{ path: 'report.txt', content: 'final report\n' }],
        send: [{ to: 'Lead', message: 'revision finished' }] },
      { text: '报告已经复核，可以查看。' }
    ]
    const model = createServer(async (req, res) => {
      let raw = ''
      req.setEncoding('utf8')
      for await (const chunk of req) raw += chunk
      const { model, messages } = JSON.parse(raw)
      const content = JSON.stringify(script[calls.length] || { text: 'unexpected turn' })
      calls.push({ url: req.url, method: req.method, auth: req.headers.authorization, model, prompt: messages[0].content })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }))
    })
    let app
    t.after(async () => {
      await app?.stop()
      model.closeAllConnections()
      await new Promise(resolve => model.close(resolve))
      await rm(data, { recursive: true, force: true })
    })
    for (const name of ['codex', 'claude']) await writeFile(join(data, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const baseUrl = 'http://127.0.0.1:' + await listen(model) + '/v1'
    app = await launch(data, baseUrl)
    const { api, url } = app
    assert.equal((await fetch(url + 'state')).status, 403)
    assert.equal((await fetch(url + 'state', { headers: { 'x-relay': '0' } })).status, 403)
    assert.equal((await fetch(url + 'state', { headers: { 'x-relay': '1', origin: 'https://invalid.example' } })).status, 403)
    const room = (await api('state')).rooms[0].id
    const ids = {}
    for (const name of ['Lead', 'B', 'C']) {
      const result = await api('agent', { room, name, provider: 'openai', baseUrl, files: true,
        apiKey: 'test-only-key-' + name, model: 'local-' + name })
      ids[name] = result.id
    }
    await api('room', { room, lead: ids.Lead, writable: true, auto: true, limit: 5 })
    await api('send', { room, message: '完成并复核报告。' })
    let state, task
    const deadline = Date.now() + 8000
    do {
      assert.ok(Date.now() < deadline, 'Relay did not finish the round')
      await sleep(25)
      state = await api('state?room=' + room)
      task = state.rooms.find(r => r.id === room)
    } while (task.progress || task.running)
    assert.deepEqual(task.messages.filter(m => m.kind === 'error'), [])
    assert.equal(task.lead, ids.Lead)
    assert.deepEqual(calls.map(c => c.model), ['local-Lead', 'local-B', 'local-C', 'local-B', 'local-Lead'])
    for (const call of calls) {
      assert.equal(call.url, '/v1/chat/completions')
      assert.equal(call.method, 'POST')
      assert.equal(call.auth, 'Bearer test-only-key-' + call.model.slice(6))
      assert.doesNotMatch(call.prompt, /test-only-key-/)
    }
    assert.match(calls[1].prompt, /create first draft/)
    assert.match(calls[2].prompt, /check draft privately/)
    assert.match(calls[2].prompt, /draft one/)
    assert.match(calls[3].prompt, /revise draft privately/)
    assert.match(calls[4].prompt, /revision finished/)
    assert.match(calls[4].prompt, /final report/)
    assert.doesNotMatch(calls[4].prompt, /draft privately/)
    assert.deepEqual(task.messages.filter(m => m.kind === 'direct').map(m => [m.from, m.to]), [
      [ids.Lead, ids.B], [ids.B, ids.C], [ids.C, ids.B], [ids.B, ids.Lead]
    ])
    assert.equal(task.messages.at(-1).from, ids.Lead)
    assert.equal(task.messages.at(-1).text, script.at(-1).text)
    const review = await api('inspect', { room })
    assert.deepEqual(review.files, [{ path: 'report.txt', status: 'A', additions: 1, deletions: 0 }])
    assert.match(review.diff, /\+final report/)
    assert.equal(await readFile(join(task.workspace.cwd, 'report.txt'), 'utf8'), 'final report\n')
    assert.doesNotMatch(JSON.stringify(state), /test-only-key-/)
    assert.doesNotMatch(await readFile(join(data, 'state.json'), 'utf8'), /test-only-key-/)

    await app.stop()
    app = await launch(data, baseUrl)
    const restored = await app.api('state?room=' + room)
    assert.deepEqual(restored.rooms.find(r => r.id === room).messages, task.messages)
    assert.deepEqual(await app.api('inspect', { room }), review)
    for (const id of Object.values(ids)) {
      const agent = restored.agents.find(a => a.id === id)
      assert.equal(agent.hasKey, false)
      assert.equal(agent.ready, false)
    }
    assert.equal(calls.length, 5)
  })
