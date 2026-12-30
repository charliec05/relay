import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { cliStatus, runCLI } from '../server/cli.mjs'

const stub = `#!/usr/bin/env node
const args = process.argv.slice(2)
const send = data => console.log(JSON.stringify(data))
const codex = process.argv[1].endsWith('/codex')
if (args[0] === 'auth' || args[0] === 'login') {
  const loggedIn = !process.env.HOME.endsWith('logged-out')
  send({ loggedIn, secret: 'private' })
  process.exitCode = loggedIn ? 0 : 1
} else {
  let prompt = ''
  process.stdin.setEncoding('utf8').on('data', s => { prompt += s }).on('end', () => {
    const answer = JSON.stringify({ args, prompt, leak: process.env.RELAY_TEST_PRIVATE })
    console.error('private')
    if (prompt.startsWith('[')) {
      for (const event of JSON.parse(prompt)) send(event)
      return
    }
    if (prompt === 'error') {
      if (codex) send({ type:'turn.failed', error: { message:'quota private' } })
      else send({ type:'result', is_error:true, subtype:'success', result:'token is invalid private' })
      return
    }
    if (codex) {
      send({ type:'turn.started' })
      if (prompt === 'cancel') return setTimeout(() => {}, 20000)
      send({ type:'item.completed', item:{ type:'reasoning', text:'private' } })
      send({ type:'item.started', item:{ type:'command_execution', command:'private' } })
      if (prompt === 'commentary only') {
        send({ type:'item.completed', item:{ type:'agent_message', phase:'commentary', text:'not final' } })
        return send({ type:'turn.completed' })
      }
      send({ type:'item.completed', item:{ type:'agent_message', text:'intermediate' } })
      if (prompt === 'incomplete') return
      send({ type:'item.completed', item:{ type:'agent_message', text:answer } })
      process.stdout.write(JSON.stringify({ type:'turn.completed' }))
    } else {
      send({ type:'system', subtype:'init' })
      send({ type:'assistant', message:{content:[{type:'tool_use',name:'Read',input:'private'}]} })
      send({ type:'result', is_error:false, subtype:'success', result:answer })
    }
  })
}
`

test('CLI adapters run only local stand-ins', { skip: process.platform === 'win32' }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'relay cli-'))
  const original = process.env
  t.after(async () => {
    process.env = original
    await rm(cwd, { recursive: true, force: true })
  })
  for (const tool of ['codex', 'claude']) {
    await writeFile(join(cwd, tool), stub, { mode: 0o755 })
  }
  process.env = { PATH: [cwd, dirname(process.execPath)].join(delimiter), HOME: cwd, RELAY_TEST_PRIVATE: 'private' }
  const answer = { type: 'item.completed', item: { type: 'agent_message', text: 'OK' } }
  const result = { type: 'result', subtype: 'success', is_error: false, result: 'OK' }
  async function metered(provider, events, model) {
    const rows = []
    const text = await runCLI({ provider, model, cwd, prompt: JSON.stringify(events), onUsage: row => rows.push(row) })
    assert.equal(text, 'OK')
    return rows
  }

  for (const provider of ['codex', 'claude']) {
    await t.test(provider + ' reports login without leaking account data', async () => {
      assert.deepEqual(await cliStatus(provider), { ready: true, detail: 'Signed in locally' })
      process.env.HOME = join(cwd, 'logged-out')
      const status = await cliStatus(provider)
      process.env.HOME = cwd
      assert.equal(status.ready, false)
      assert.match(status.detail, /login/)
      assert.doesNotMatch(status.detail, /private/)
    })
    for (const writable of [false, true]) {
      await t.test(provider + (writable ? ' edit' : ' read') + ' permissions, stdin, events and final text', async () => {
        const updates = []
        const prompt = '--version\nsend café notes $(echo "test") # 👋'
        const result = JSON.parse(await runCLI({
          provider, prompt, model: 'my.model-2', cwd, writable,
          onActivity: line => updates.push(line)
        }))
        const { args } = result
        assert.equal(result.prompt, prompt)
        assert.equal(result.leak, undefined)
        assert.ok(!args.includes(prompt))
        assert.equal(args[args.indexOf('--model') + 1], 'my.model-2')
        assert.doesNotMatch(args.join(' '), /dangerous|bypass|full-access/)
        if (provider === 'codex') {
          assert.deepEqual(updates, ['Working', 'Running a command'])
          assert.equal(args.at(-1), '-')
          assert.equal(args[args.indexOf('--sandbox') + 1], writable ? 'workspace-write' : 'read-only')
          assert.ok(args.includes('--ignore-user-config'))
        } else {
          assert.deepEqual(updates, ['Working', 'Reading files'])
          assert.equal(args[args.indexOf('--permission-mode') + 1], writable ? 'acceptEdits' : 'dontAsk')
          assert.equal(args[args.indexOf('--tools') + 1], writable ? 'Read,Glob,Grep,Edit,Write' : 'Read,Glob,Grep')
          assert.ok(args.includes('--strict-mcp-config'))
        }
      })
    }
    await t.test(provider + ' reports redacted errors and rejects flags as model names', async () => {
      await assert.rejects(runCLI({ provider, prompt: 'error', cwd }), err =>
        !err.message.includes('private') && /login|usage/.test(err.message))
      await assert.rejects(runCLI({ provider, prompt: 'hello', cwd, model: '--version' }), /model/)
    })
    await t.test(provider + ' flags stale credentials without counting an empty failure', async () => {
      const rows = []
      const events = provider === 'codex'
        ? [{ type: 'turn.failed', error: { message: 'Unexpected status 401 Unauthorized' } }]
        : [{ type: 'assistant', error: 'authentication_failed' }, {
          ...result, is_error: true, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 }
        }]
      await assert.rejects(runCLI({
        provider, cwd, prompt: JSON.stringify(events), onUsage: row => rows.push(row)
      }), { code: 'AUTH_FAILED', message: /login/ })
      assert.deepEqual(rows, [])
    })
  }
  await t.test('Codex includes cached input and reasoning in existing totals', async () => {
    const rows = await metered('codex', [
      { type: 'thread.started', model: 'provider-model' },
      answer,
      { type: 'turn.completed', usage: {
        input_tokens: 100, cached_input_tokens: 65, cache_write_input_tokens: 15,
        output_tokens: 30, reasoning_output_tokens: 20
      } }
    ], 'alias')
    assert.deepEqual(rows, [{
      model: 'provider-model', inputTokens: 100, outputTokens: 30, totalTokens: 130, costUsd: null, costType: null
    }])
  })
  await t.test('Codex totals separate turns for a model and leaves missing fields unknown', async () => {
    const rows = await metered('codex', [
      answer, { type: 'turn.completed', usage: { input_tokens: 12, output_tokens: 20 } },
      { type: 'turn.completed', usage: { input_tokens: 0, output_tokens: 2 } },
      { type: 'turn.completed', model: 'other', usage: { output_tokens: 4, cost_usd: 0.25 } }
    ], 'requested')
    assert.deepEqual(rows, [
      { model: 'requested', inputTokens: 12, outputTokens: 22, totalTokens: 34, costUsd: null, costType: null },
      { model: 'other', inputTokens: null, outputTokens: 4, totalTokens: null, costUsd: 0.25, costType: 'reported' }
    ])
    assert.deepEqual(await metered('codex', [answer, { type: 'turn.completed' }]), [{
      model: undefined, inputTokens: null, outputTokens: null, totalTokens: null, costUsd: null, costType: null
    }])
  })
  await t.test('Claude uses the last cumulative breakdown and counts cache buckets once', async () => {
    const rows = await metered('claude', [
      { type: 'system', subtype: 'init', model: 'alias' },
      { ...result, modelUsage: { opus: { inputTokens: 9, outputTokens: 10, costUSD: 0.01 } } },
      { ...result, total_cost_usd: 0.3, usage: { input_tokens: 300, output_tokens: 100 }, modelUsage: {
        opus: {
          inputTokens: 30, cacheReadInputTokens: 250, cacheCreationInputTokens: 20,
          cacheCreationEphemeral5mInputTokens: 20, outputTokens: 100, thinkingTokens: 60, costUSD: 0.2
        },
        haiku: { inputTokens: 40, outputTokens: 30, costUSD: 0.1 }
      } }
    ], 'requested')
    assert.deepEqual(rows, [
      { model: 'opus', inputTokens: 300, outputTokens: 100, totalTokens: 400, costUsd: 0.2, costType: 'estimate' },
      { model: 'haiku', inputTokens: 40, outputTokens: 30, totalTokens: 70, costUsd: 0.1, costType: 'estimate' }
    ])
  })
  await t.test('Claude falls back to aggregate usage and ignores assistant placeholders', async () => {
    const rows = await metered('claude', [
      { type: 'system', subtype: 'init', model: 'alias' },
      { type: 'assistant', message: { model: 'actual-model', usage: { input_tokens: 50, output_tokens: 1 } } },
      { ...result, total_cost_usd: 0.08, usage: {
        input_tokens: 4, output_tokens: 13, cache_creation_input_tokens: 30, cache_read_input_tokens: 9
      } }
    ])
    assert.deepEqual(rows, [{
      model: 'actual-model', inputTokens: 43, outputTokens: 13, totalTokens: 56, costUsd: 0.08, costType: 'estimate'
    }])
  })
  await t.test('Claude retains usage on failure without assigning an unknown price', async () => {
    const rows = []
    const prompt = JSON.stringify([{
      type: 'result', is_error: true, subtype: 'error_max_turns', total_cost_usd: 0,
      modelUsage: { alias: { inputTokens: 20, outputTokens: 4, costUSD: 0, costBasis: 'unknown' } }
    }])
    await assert.rejects(runCLI({ provider: 'claude', cwd, prompt, onUsage: row => rows.push(row) }), /failed/)
    assert.deepEqual(rows, [{
      model: 'alias', inputTokens: 20, outputTokens: 4, totalTokens: 24, costUsd: null, costType: null
    }])
  })
  await t.test('partial results never reach another agent', async () => {
    await assert.rejects(runCLI({ provider:'codex', prompt:'incomplete', cwd }), /failed/)
    await assert.rejects(runCLI({ provider:'codex', prompt:'commentary only', cwd }), /returned no text/)
  })
  await t.test('cancels running and queued tasks', { timeout: 5000 }, async () => {
    const controller = new AbortController()
    const run = () => runCLI({
      provider:'codex', prompt:'cancel', signal:controller.signal, cwd,
      onActivity: () => controller.abort()
    })
    await assert.rejects(run(), { name: 'AbortError' })
    await assert.rejects(run(), { name: 'AbortError' })
  })
})
