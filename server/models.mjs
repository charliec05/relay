import { isIPv4 } from 'node:net'

const providers = ['openai', 'responses', 'anthropic', 'gemini', 'openrouter']
const openRouterBase = 'https://openrouter.ai/api/v1'

function localHost(host) {
  if (host === 'localhost' || host === '[::1]' || /^\[f[cd][\da-f]{2}:/.test(host)) return true
  if (!isIPv4(host)) return false
  const [a, b] = host.split('.').map(Number)
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}

function connection({ provider, baseUrl, apiKey }) {
  if (!providers.includes(provider)) throw new Error('Choose a supported API format.')
  if (provider === 'openrouter' && baseUrl !== openRouterBase) {
    throw new Error('OpenRouter requires the official API URL.')
  }
  const url = URL.canParse(baseUrl) && new URL(baseUrl)
  if (!url || url.username || url.password || url.href.includes('?') || url.href.includes('#')) {
    throw new Error('Enter the full API URL without credentials, a query string, or a fragment.')
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && localHost(url.hostname))) {
    throw new Error('Use HTTPS. HTTP is allowed only for localhost and private IP addresses.')
  }
  // Accept both the base URL and a pasted URL for a specific API operation.
  const base = url.origin + url.pathname.replace(/\/+$/, '')
    .replace(/\/(?:chat\/completions|responses|messages|models(?:\/[^/]+:generateContent)?)$/, '')
  const headers = { Accept: 'application/json' }
  const key = apiKey?.trim()
  if (provider === 'anthropic') headers['anthropic-version'] = '2023-06-01'
  if (key) {
    if (provider === 'anthropic') headers['x-api-key'] = key
    else if (provider === 'gemini') headers['x-goog-api-key'] = key
    else headers.Authorization = `Bearer ${key}`
  }
  return { base, headers }
}

async function request({ base, headers }, path, signal, body, observe) {
  let response
  try {
    response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
      body: body && JSON.stringify(body),
      redirect: 'manual',
      signal,
    })
  } catch {
    signal.throwIfAborted()
    throw new Error('Could not reach the model provider. Check the API URL and your network.')
  }
  let data
  try {
    if (response.ok || (response.status >= 400 && response.headers.get('content-type')?.includes('json'))) {
      data = await readResponse(response)
    } else {
      await response.body?.cancel()
    }
  } catch (error) {
    signal.throwIfAborted()
    if (response.ok) throw error
  } finally {
    // Error payloads can echo credentials. Keep only numeric usage fields from them.
    observe?.(response.ok && !data?.error ? data : { usage: data?.usage, usageMetadata: data?.usageMetadata })
  }
  if (!response.ok) {
    const { status } = response
    const hint = status < 400 ? 'Relay blocked a redirect. Enter the final API URL.'
      : [401, 403].includes(status) ? 'Check your API key and access to this model.'
      : status === 402 ? 'Check your credit balance and spending limits.'
      : status === 429 ? 'The provider rate limit or quota has been reached.'
      : status >= 500 ? 'The model provider is temporarily unavailable.' : 'Check the API URL, model name, and request format.'
    throw new Error(`HTTP ${status}. ${hint}`)
  }
  if (!data || data.error) throw new Error('The provider returned an error. Check the API URL and model settings.')
  return data
}

async function readResponse(response) {
  const chunks = []
  let size = 0
  for await (const chunk of response.body ?? []) {
    size += chunk.length
    if (size > 8 * 1024 * 1024) throw new Error('The response exceeds the 8 MB limit.')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    throw new Error('The provider did not return JSON. Check the API URL.')
  }
}

const tokens = n => Number.isSafeInteger(n) && n >= 0 ? n : null

function tokenSum(count, ...extras) {
  if (tokens(count) === null) return null
  for (const n of extras) {
    if (n == null) continue
    if (tokens(n) === null) return null
    count += n
  }
  return tokens(count)
}

function usageFor(data, provider, base) {
  const usage = data?.usage ?? {}
  const openRouter = base === openRouterBase
  // OpenRouter's deferred-tools totals already include the final turn.
  const cumulative = openRouter && usage.deferred_tools_details
  let inputTokens, outputTokens, totalTokens
  if (provider === 'gemini') {
    const meta = data?.usageMetadata ?? {}
    inputTokens = tokenSum(meta.promptTokenCount, meta.toolUsePromptTokenCount)
    outputTokens = tokenSum(meta.candidatesTokenCount, meta.thoughtsTokenCount)
    totalTokens = tokens(meta.totalTokenCount)
  } else {
    const counts = cumulative || usage
    // Only Anthropic Messages excludes cached reads and writes from input_tokens.
    inputTokens = provider === 'anthropic' && !cumulative
      ? tokenSum(usage.input_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens)
      : tokens(counts.prompt_tokens ?? counts.input_tokens)
    outputTokens = tokens(counts.completion_tokens ?? counts.output_tokens)
    totalTokens = tokens(counts.total_tokens)
  }
  if (totalTokens === null && outputTokens !== null) totalTokens = tokenSum(inputTokens, outputTokens)
  // Other compatible gateways need not denominate usage.cost in USD.
  const costUsd = openRouter && Number.isFinite(usage.cost) && usage.cost >= 0 ? usage.cost : null
  const model = data?.model ?? data?.modelVersion
  return {
    model: typeof model === 'string' && model.trim() ? model.trim().slice(0, 200) : undefined,
    inputTokens, outputTokens, totalTokens, costUsd, costType: costUsd === null ? null : 'reported',
  }
}

function visibleText(parts, type) {
  if (!Array.isArray(parts)) return ''
  return parts.filter(p => p && !p.thought && (!type || p.type === type) && typeof p.text === 'string')
    .map(p => p.text).join('')
}

function answer(provider, data) {
  let text
  if (provider === 'responses') {
    if (data.status && data.status !== 'completed') throw new Error('The model stopped before completing its reply.')
    const output = Array.isArray(data.output) ? data.output : []
    text = data.output_text ?? output.filter(item => item?.type === 'message')
      .map(item => visibleText(item.content, 'output_text')).join('\n')
  } else if (provider === 'anthropic') {
    if (data.stop_reason === 'max_tokens') throw new Error('The reply reached the token limit. Try a smaller task.')
    if (data.stop_reason && !['end_turn', 'stop_sequence'].includes(data.stop_reason)) throw new Error('Claude stopped before completing its reply.')
    text = visibleText(data.content, 'text')
  } else if (provider === 'gemini') {
    const candidate = data.candidates?.[0]
    if (candidate?.finishReason && candidate.finishReason !== 'STOP') throw new Error('Gemini stopped before completing its reply.')
    text = visibleText(candidate?.content?.parts)
  } else {
    const choice = data.choices?.[0]
    if (choice?.finish_reason === 'length') throw new Error('The reply reached the token limit. Try a smaller task.')
    if (choice?.finish_reason && choice.finish_reason !== 'stop') throw new Error('The model stopped before completing its reply.')
    const content = choice?.message?.content
    text = typeof content === 'string' ? content : visibleText(content, 'text')
  }
  if (typeof text !== 'string' || !text.trim()) throw new Error('The model returned no text.')
  return text.trim()
}

function deadline(signal, ms) {
  const timeout = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

export async function runModel({ prompt, config, signal, onUsage }) {
  const conn = connection(config)
  if (config.provider === 'openrouter' && !conn.headers.Authorization) throw new Error('Enter your OpenRouter API key.')
  const model = config.model?.trim()
  if (!model) throw new Error('Enter a model name.')
  const { provider } = config
  const messages = [{ role: 'user', content: prompt }]
  let path = '/chat/completions'
  let body = { model, messages }
  if (provider === 'responses') {
    path = '/responses'
    body = { model, input: prompt, store: false }
  } else if (provider === 'anthropic') {
    path = '/messages'
    body.max_tokens = 4096
  } else if (provider === 'gemini') {
    const name = model.replace(/^models\//, '')
    if (!name || name.includes('/')) throw new Error('Check the Gemini model name.')
    path = `/models/${encodeURIComponent(name)}:generateContent`
    body = { contents: [{ role: 'user', parts: [{ text: prompt }] }] }
  }
  const data = await request(conn, path, deadline(signal, 300_000), body,
    response => onUsage?.(usageFor(response, provider, conn.base)))
  return answer(provider, data)
}

export async function listModels({ config, signal }) {
  const conn = connection(config)
  const timeout = deadline(signal, 20_000)
  const names = new Set()
  const scoped = config.provider === 'openrouter'
  if (scoped && !conn.headers.Authorization) throw new Error('Enter your OpenRouter API key.')
  let path = scoped ? '/models/user' : '/models'
  for (let page = 0; page < 20; page++) {
    const data = await request(conn, path, timeout)
    const gemini = config.provider === 'gemini'
    const models = gemini ? data.models : data.data
    if (!Array.isArray(models)) throw new Error(scoped
      ? 'OpenRouter did not return a model list for this key.'
      : 'This provider did not return a model list. Enter the model name manually.')
    for (const item of models) {
      if (gemini && item?.supportedGenerationMethods && !item.supportedGenerationMethods.includes('generateContent')) continue
      const id = gemini ? item?.name : item?.id
      if (typeof id === 'string' && id.trim()) names.add(gemini ? id.replace(/^models\//, '') : id)
    }
    if (gemini && data.nextPageToken) path = '/models?pageToken=' + encodeURIComponent(data.nextPageToken)
    else if (config.provider === 'anthropic' && data.has_more && data.last_id) path = '/models?after_id=' + encodeURIComponent(data.last_id)
    else break
  }
  return [...names]
}

export function validateConnection(config) { connection(config) }
