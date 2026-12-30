import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { listModels, runModel } from '../server/models.mjs'

const prompt = 'Share the results with the next teammate.'
const model = 'test-model'
const apiKey = 'test-key'

async function mock(t, provider, reply) {
  const calls = []
  const server = createServer(async (req, res) => {
    let body = ''
    req.setEncoding('utf8')
    for await (const chunk of req) body += chunk
    calls.push({ url: req.url, method: req.method, headers: req.headers, body: body && JSON.parse(body) })
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(reply(req, res)))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const version = provider === 'gemini' ? 'v1beta' : 'v1'
  const baseUrl = `http://127.0.0.1:${server.address().port}/${version}`
  return { config: { provider, baseUrl, model, apiKey }, calls }
}

test('OpenAI-compatible local model can omit the key and list models from the pasted chat endpoint', async t => {
  const { config, calls } = await mock(t, 'openai', req => req.method === 'GET'
    ? { data: [{ id: 'a' }, { id: 'a' }, { id: 'b' }] }
    : { choices: [{ message: { reasoning_content: 'ignore', content: 'OK' } }] })
  config.apiKey = ''
  config.baseUrl += '/chat/completions/'
  assert.deepEqual(await listModels({ config }), ['a', 'b'])
  assert.equal(await runModel({ prompt, config }), 'OK')
  assert.deepEqual(calls.map(c => c.url), ['/v1/models', '/v1/chat/completions'])
  assert.equal(calls[1].headers.authorization, undefined)
  assert.deepEqual(calls[1].body, { model, messages: [{ role: 'user', content: prompt }] })
})

test('Responses reads visible message items only and requests no storage', async t => {
  const { config, calls } = await mock(t, 'responses', () => ({ status: 'completed', output: [
    { type: 'reasoning', content: [{ type: 'output_text', text: 'ignore' }] },
    { type: 'message', content: [{ type: 'output_text', text: 'an' }, { type: 'output_text', text: 'swer' }] },
  ] }))
  assert.equal(await runModel({ prompt, config }), 'answer')
  assert.equal(calls[0].url, '/v1/responses')
  assert.equal(calls[0].headers.authorization, 'Bearer test-key')
  assert.deepEqual(calls[0].body, { model, input: prompt, store: false })
})

test('Anthropic Messages excludes thinking and follows pagination', async t => {
  const { config, calls } = await mock(t, 'anthropic', req => {
    if (req.url === '/v1/models') return { data: [{ id: 'a' }], has_more: true, last_id: 'a' }
    if (req.url === '/v1/models?after_id=a') return { data: [{ id: 'b' }] }
    return { content: [{ type: 'thinking', text: 'ignore' }, { type: 'text', text: 'OK' }] }
  })
  assert.deepEqual(await listModels({ config }), ['a', 'b'])
  assert.equal(await runModel({ prompt, config }), 'OK')
  assert.equal(calls[2].url, '/v1/messages')
  assert.equal(calls[2].headers['x-api-key'], apiKey)
  assert.ok(calls[2].headers['anthropic-version'])
  assert.deepEqual(calls[2].body.messages, [{ role: 'user', content: prompt }])
  assert.ok(calls[2].body.max_tokens > 0)
})

test('Gemini filters non-generation models, paginates, and keeps keys out of URLs', async t => {
  const { config, calls } = await mock(t, 'gemini', req => {
    if (req.url === '/v1beta/models') return { nextPageToken: 'a+b', models: [
      { name: 'models/embedding', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/a', supportedGenerationMethods: ['generateContent'] },
    ] }
    if (req.url === '/v1beta/models?pageToken=a%2Bb') return { models: [{ name: 'models/b' }] }
    return { candidates: [{ content: { parts: [{ thought: true, text: 'ignore' }, { text: 'OK' }] } }] }
  })
  assert.deepEqual(await listModels({ config }), ['a', 'b'])
  config.model = 'models/a'
  assert.equal(await runModel({ prompt, config }), 'OK')
  assert.equal(calls[2].url, '/v1beta/models/a:generateContent')
  assert.equal(calls[2].headers['x-goog-api-key'], apiKey)
  assert.deepEqual(calls[2].body.contents, [{ role: 'user', parts: [{ text: prompt }] }])
})

test('rejects public plaintext, embedded credentials, redirects and error body disclosure', async t => {
  const { config, calls } = await mock(t, 'openai', (req, res) => {
    if (req.method === 'GET') res.writeHead(302, { Location: '/elsewhere' })
    else res.writeHead(401)
    return { error: { message: req.headers.authorization } }
  })
  for (const baseUrl of ['http://example.org/v1', 'http://10.0.1.2.example.org/v1',
    'https://user:key@example.org/v1', config.baseUrl + '?key=secret', 'file:///file']) {
    await assert.rejects(listModels({ config: { ...config, baseUrl } }), /HTTPS|API/)
  }
  await assert.rejects(listModels({ config }), /302/)
  await assert.rejects(runModel({ prompt, config }), e => e.message.includes('401') && !e.message.includes(apiKey))
  assert.equal(calls.length, 2)
})

test('does not forward partial, empty or cancelled replies', async t => {
  const { config, calls } = await mock(t, 'openai', req => req.method === 'POST'
    ? { choices: [{ finish_reason: 'length', message: { content: 'partial' } }] } : {})
  await assert.rejects(runModel({ prompt, config }), /token limit/)
  await assert.rejects(runModel({ prompt, config: { ...config, provider: 'gemini' } }), /no text/)
  await assert.rejects(runModel({ prompt, config, signal: AbortSignal.abort() }), { name: 'AbortError' })
  assert.equal(calls.length, 2)
})

const router = { provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', model, apiKey }
const emptyUsage = { model: undefined, inputTokens: null, outputTokens: null, totalTokens: null, costUsd: null, costType: null }
const ok = { choices: [{ message: { content: 'OK' } }] }

test('OpenRouter uses only the official user catalog and never falls back to the public catalog', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, init })
    return calls.length === 1 ? Response.json({ data: [{ id: 'vendor/model' }] }) : new Response('', { status: 403 })
  })
  assert.deepEqual(await listModels({ config: router }), ['vendor/model'])
  await assert.rejects(listModels({ config: router }), /403/)
  for (const config of [{ ...router, baseUrl: 'https://openrouter.ai.example.org/api/v1' }, { ...router, apiKey: '' }]) {
    await assert.rejects(listModels({ config }), /OpenRouter/)
    await assert.rejects(runModel({ config, prompt }), /OpenRouter/)
  }
  assert.equal(calls.length, 2)
  for (const { url, init } of calls) {
    assert.equal(url, router.baseUrl + '/models/user')
    assert.equal(init.headers.Authorization, 'Bearer test-key')
    assert.equal(init.redirect, 'manual')
  }
})

test('OpenRouter reports actual USD once on a truncated reply, without adding cached tokens or upstream cost', async t => {
  const events = [], requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, init })
    return Response.json({
      model: 'vendor/real-model',
      choices: [{ finish_reason: 'length', message: { content: 'partial' } }],
      usage: {
        prompt_tokens: 40, completion_tokens: 8, total_tokens: 48,
        prompt_tokens_details: { cached_tokens: 15, cache_write_tokens: 10 },
        completion_tokens_details: { reasoning_tokens: 5 },
        cost: 0.0037, cost_details: { upstream_inference_cost: 10 },
      },
    })
  })
  await assert.rejects(runModel({ prompt, config: router, onUsage: e => events.push(e) }), /token limit/)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, router.baseUrl + '/chat/completions')
  assert.equal(JSON.parse(requests[0].init.body).usage, undefined)
  assert.deepEqual(events, [{ model: 'vendor/real-model', inputTokens: 40, outputTokens: 8,
    totalTokens: 48, costUsd: 0.0037, costType: 'reported' }])
})

test('OpenRouter cumulative totals replace the final turn and a reported zero is preserved', async t => {
  const events = []
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    ...ok, usage: { cost: 0, prompt_tokens: 11, completion_tokens: 6, total_tokens: 17,
      deferred_tools_details: { turns: 2, prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 } },
  }))
  await runModel({ prompt, config: { ...router, provider: 'openai' }, onUsage: e => events.push(e) })
  assert.deepEqual(events, [{ model: undefined, inputTokens: 30, outputTokens: 10, totalTokens: 40,
    costUsd: 0, costType: 'reported' }])
})

test('native APIs use their own token conventions and do not infer currency', async t => {
  const fixtures = [
    ['openai', { ...ok, usage: { prompt_tokens: 20, completion_tokens: 6, cost: 12,
      prompt_tokens_details: { cached_tokens: 4 } } }],
    ['responses', { output_text: 'OK', usage: { input_tokens: 20, output_tokens: 6,
      input_tokens_details: { cached_tokens: 16 }, output_tokens_details: { reasoning_tokens: 4 } } }],
    ['anthropic', { content: [{ type: 'text', text: 'OK' }], usage: {
      input_tokens: 12, cache_read_input_tokens: 5, cache_creation_input_tokens: 3, output_tokens: 6,
      cache_creation: { ephemeral_5m_input_tokens: 3 } } }],
    ['gemini', { modelVersion: 'gemini-real', candidates: [{ content: { parts: [{ text: 'OK' }] } }],
      usageMetadata: { promptTokenCount: 18, cachedContentTokenCount: 7, toolUsePromptTokenCount: 2,
        candidatesTokenCount: 4, thoughtsTokenCount: 2, totalTokenCount: 26 } }],
  ]
  for (const [provider, response] of fixtures) {
    const { config } = await mock(t, provider, () => response)
    const events = []
    assert.equal(await runModel({ prompt, config, onUsage: e => events.push(e) }), 'OK')
    assert.deepEqual(events, [{ ...emptyUsage, model: response.modelVersion, inputTokens: 20, outputTokens: 6, totalTokens: 26 }])
  }
})

test('missing and malformed metrics stay unknown and rejected HTTP responses are observed once', async t => {
  const events = []
  const replies = [
    Response.json(ok),
    Response.json({ ...ok, usage: { cost: null, prompt_tokens: -1, completion_tokens: 0 } }),
    Response.json({ error: { message: 'private' }, usage: { total_tokens: 4, cost: 0.015 } }),
    Response.json({ error: 'private', model: 'private', usage: { total_tokens: 35 } }, { status: 500 }),
    new Response('private', { status: 402 }),
    new Response('not json'),
  ]
  t.mock.method(globalThis, 'fetch', async () => replies.shift())
  const call = () => runModel({ config: router, prompt, onUsage: e => events.push(e) })
  await call()
  await call()
  await assert.rejects(call(), /provider returned an error/)
  await assert.rejects(call(), /500/)
  await assert.rejects(call(), /402/)
  await assert.rejects(call(), /JSON/)
  assert.deepEqual(events, [emptyUsage, { ...emptyUsage, outputTokens: 0 },
    { ...emptyUsage, totalTokens: 4, costUsd: 0.015, costType: 'reported' },
    { ...emptyUsage, totalTokens: 35 }, emptyUsage, emptyUsage])
})
