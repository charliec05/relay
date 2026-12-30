import test from 'node:test'
import assert from 'node:assert/strict'
import { makePrompt, parseTurn, runRound } from '../server/round.mjs'

const agents = [
  { id: 'a', name: 'Claude', provider: 'claude' },
  { id: 'b', name: 'Codex', provider: 'codex' },
  { id: 'c', name: 'Qwen', provider: 'openai', files: true },
]
const send = (to, message) => ({ send: [{ to, message }] })

async function round(reply, options = {}) {
  const history = [], calls = [], reads = [], writes = [], progress = []
  await runRound({
    agents, targets: ['a'], message: 'Start', history, limit: 8, writable: false,
    signal: new AbortController().signal,
    record: m => history.push(m),
    progress: state => progress.push(state),
    read: async paths => { reads.push(paths); return 'fixture contents' },
    apply: async files => { writes.push(files); return files.map(f => f.path) },
    execute: async input => {
      calls.push(input)
      const response = await reply(input, calls.length)
      return typeof response === 'string' ? response : JSON.stringify(response)
    },
    ...options,
  })
  const messages = kind => history.filter(m => m.kind === kind)
  return { calls, reads, writes, progress, messages, ids: calls.map(c => c.agent.id) }
}

test('peers can hand off A → B → C → B without routing back to A', async () => {
  const replies = [send('@codex', 'implement'), send('Qwen', 'review'), send('Codex', 'fix'), { text: 'done' }]
  const { calls, messages, progress } = await round((input, n) => replies[n - 1])
  assert.deepEqual(calls.map(({ agent, job }) => [agent.id, job.sender, job.message]), [
    ['a', 'User', 'Start'], ['b', 'Claude', 'implement'], ['c', 'Codex', 'review'], ['b', 'Qwen', 'fix'],
  ])
  assert.deepEqual(messages('direct').map(m => [m.from, m.to]), [['a','b'], ['b','c'], ['c','b']])
  assert.deepEqual(messages('answer').map(m => m.text), ['done'])
  assert.deepEqual(messages('error'), [])
  assert.equal(progress.at(-1).calls, 4)
  assert.deepEqual(progress.at(-1).active, {})
  assert.deepEqual(progress.at(-1).waiting, [])
  assert.doesNotMatch(makePrompt(calls[2]), /implement/)
  assert.match(makePrompt(calls[2]), /review/)
  assert.match(makePrompt(calls[3]), /fix/)
})

test('a user can target any subset, and duplicate selections only wake a peer once', async () => {
  const result = await round(() => 'OK', { targets: ['c', 'c', 'b'] })
  assert.deepEqual(result.ids, ['c', 'b'])
  assert.ok(result.calls.every(({ job }) => job.sender === 'User' && job.message === 'Start'))
})

test('mixed-model prompts identify the lead, active agent and peers without exposing connection details', async () => {
  const team = [
    { ...agents[0], model: 'test-lead' },
    { ...agents[1], model: 'test-coder' },
    { ...agents[2], model: 'local-reviewer', baseUrl: 'https://private.invalid', apiKey: 'test-key' }
  ]
  const replies = [send('Codex', 'first pass'), send('Qwen', 'review draft'), { text: 'reviewed' }, { text: 'done' }]
  const { calls } = await round((_, n) => replies[n - 1], { agents: team, lead: 'a' })
  const prompts = calls.map(makePrompt)
  assert.match(prompts[0], /You are the lead agent/)
  assert.match(prompts[2], /You are Qwen/)
  assert.match(prompts[2], /Your lead agent is Claude/)
  assert.match(prompts[3], /Team feedback\n[\s\S]*reviewed/)
  for (const prompt of prompts) {
    for (const a of team) {
      assert.ok(prompt.includes(a.name))
      assert.ok(prompt.includes(a.model))
    }
    assert.match(prompt, /reply in the user.s language/)
    assert.doesNotMatch(prompt, /private\.invalid|test-key/)
  }
})

test('mentions, quoted examples and malformed envelopes cannot schedule work or write files', async () => {
  const object = { ...send('Codex', 'run'), files: [{ path: 'x', content: 'x' }] }
  const json = JSON.stringify(object)
  for (const value of ['@Codex run', 'Example:\n' + json, 'example\n```json\n' + json + '\n```',
    JSON.stringify(json), JSON.stringify([object]), json.slice(0, -1)]) {
    assert.deepEqual(parseTurn(value), { text: value, read: [], send: [], files: [] })
  }
  const malformed = await round(() => ({ text: '@Codex', send: [null, {}, { to:'Codex', message:42 }], files: {} }))
  assert.deepEqual(malformed.ids, ['a'])
  assert.deepEqual(malformed.writes, [])
  assert.deepEqual(malformed.messages('direct'), [])
})

test('unavailable recipients and self-messages are rejected without blocking a valid peer', async () => {
  const { ids, messages } = await round(({ agent }) => agent.id === 'a'
    ? { send: ['Claude', 'Unknown', 'Qwen'].map(to => ({ to, message: 'ping' })) } : 'pong')
  assert.deepEqual(ids, ['a', 'c'])
  assert.equal(messages('error').length, 2)
  assert.deepEqual(messages('direct').map(m => m.to), ['c'])
})

test('identical messages stop a ping-pong cycle, distinct messages still obey the total budget', async () => {
  const peer = agent => agent.id === 'a' ? 'Codex' : 'Claude'
  const repeated = await round(({ agent }) => send(peer(agent), 'repeat'))
  assert.deepEqual(repeated.ids, ['a', 'b', 'a'])
  assert.equal(repeated.messages('direct').length, 2)
  assert.match(repeated.messages('event').at(-1).text, /duplicate/i)
  const changing = await round(({ agent }, n) => send(peer(agent), 'step ' + n), { limit: 4 })
  assert.deepEqual(changing.ids, ['a', 'b', 'a', 'b'])
  assert.equal(changing.messages('direct').length, 3)
  assert.match(changing.messages('event').at(-1).text, /call limit/i)
})

test('fan-out reserves the quota for already queued user targets', async () => {
  const result = await round(({ agent }) => agent.id === 'a' ? send('Qwen', 'extra') : 'done',
    { targets: ['a', 'b'], writable: true, limit: 2 })
  assert.deepEqual(result.ids, ['a', 'b'])
  assert.deepEqual(result.messages('direct'), [])
})

test('read-only peers overlap, writes are serialized, and a single peer never overlaps itself', async () => {
  for (const writable of [false, true]) {
    const running = new Set()
    let peak = 0, overlap = false
    const result = await round(async ({ agent }) => {
      if (running.has(agent.id)) overlap = true
      running.add(agent.id)
      peak = Math.max(peak, running.size)
      await new Promise(resolve => setImmediate(resolve))
      running.delete(agent.id)
      return agent.id === 'c' ? 'OK' : send('Qwen', 'review ' + agent.id)
    }, { targets: ['a', 'b'], writable })
    assert.deepEqual(result.ids, ['a', 'b', 'c', 'c'])
    assert.equal(peak, writable ? 1 : 2)
    assert.equal(overlap, false)
  }
})

test('stop aborts in-flight work, ignores late output and clears pending work', async () => {
  const ctl = new AbortController()
  const result = await round(() => {
    ctl.abort()
    return { text: 'too late', ...send('Qwen', 'run') }
  }, { targets: ['a', 'b'], signal: ctl.signal, writable: true })
  assert.deepEqual(result.ids, ['a'])
  assert.ok(result.calls[0].signal.aborted)
  for (const kind of ['direct', 'answer', 'error']) assert.deepEqual(result.messages(kind), [])
  assert.match(result.messages('event').at(-1).text, /stopped/i)
})

test('a model failure or empty response is local to that peer', async () => {
  const { messages } = await round(({ agent }) => {
    if (agent.id === 'a') throw Error('offline')
    return agent.id === 'b' ? '' : 'done'
  }, { targets: ['a', 'b', 'c'] })
  assert.deepEqual(messages('error').map(m => m.from).sort(), ['a', 'b'])
  assert.ok(messages('error').some(m => m.text === 'offline'))
  assert.deepEqual(messages('answer').map(m => m.from), ['c'])
})

const files = [{ path: 'note.md', content: 'reviewed' }]
test('read-only mode, denied API file access and CLI JSON writes cannot invoke the file writer', async () => {
  const denied = [{ ...agents[2], files: false }]
  for (const [output, options] of [
    [{ files }, { targets: ['c'] }],
    [{ files }, { targets: ['c'], agents: denied, writable: true }],
    [{ read: ['note.md'] }, { targets: ['c'], agents: denied, writable: true }],
    [{ files }, { targets: ['a'], writable: true }],
  ]) {
    const result = await round(() => output, options)
    assert.deepEqual(result.writes, [])
    assert.deepEqual(result.reads, [])
    assert.equal(result.messages('error').length, 1)
  }
})

test('permitted file reads resume the same API peer and count toward quota', async () => {
  const task = ({ job }) => job.files ? { files, text: 'saved' } : { read: ['note.md'] }
  const result = await round(task, { targets: ['c'], writable: true })
  assert.deepEqual(result.ids, ['c', 'c'])
  assert.deepEqual(result.reads, [['note.md']])
  assert.equal(result.calls[1].job.files, 'fixture contents')
  assert.match(makePrompt(result.calls[1]), /fixture contents/)
  assert.deepEqual(result.writes, [files])
  const limited = await round(task, { targets: ['c'], writable: true, limit: 1 })
  assert.deepEqual(limited.ids, ['c'])
  assert.deepEqual(limited.writes, [])
  assert.match(limited.messages('event').at(-1).text, /call limit/i)
  const loop = await round(() => ({ read: ['note.md'] }), { targets: ['c'] })
  assert.equal(loop.reads.length, 3)
  assert.equal(loop.messages('error').length, 1)
})

test('a rejected file change cannot be reported or handed off as successful', async () => {
  const result = await round(() => ({ text: 'saved', files, ...send('Claude', 'check the new file') }), {
    targets: ['c'], writable: true,
    apply: async () => { throw Error('blocked path') },
  })
  assert.deepEqual(result.ids, ['c'])
  assert.deepEqual(result.messages('answer'), [])
  assert.deepEqual(result.messages('direct'), [])
  assert.equal(result.messages('error')[0].text, 'blocked path')
})
