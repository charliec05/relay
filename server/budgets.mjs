import { routerBase } from './openrouter.mjs'

const amount = n => {
  if (typeof n === 'string' && /^-?\d+(?:\.\d+)?$/.test(n)) n = Number(n)
  return Number.isFinite(n) ? n : null
}
function positive(n) {
  const value = amount(n)
  return value !== null && value >= 0 ? value : null
}
const ratio = (n, limit) => n !== null && limit > 0 ? amount(n / limit * 100) : null
const diff = (a, b) => a !== null && b !== null ? a - b : null
const interval = s => ['daily','weekly','monthly'].includes(s) ? s : s === null ? 'lifetime' : null
const shared = '@openrouter'
const all = '@all'

function meter(used, limit, remaining, reset) {
  used ??= diff(limit, remaining)
  remaining ??= diff(limit, used)
  return { used, limit, remaining, reset, percent: ratio(used, limit) }
}

function keyLimits(info) {
  const effective = info.effective_budget
  const direct = effective?.scope === 'key_limit' ? effective :
    Array.isArray(info.budgets) && info.budgets.find(b => b?.scope === 'key_limit')
  const reset = interval(direct?.reset_interval !== undefined ? direct.reset_interval : info.limit_reset)
  const cap = positive(direct?.limit_usd) ?? positive(info.limit)
  const left = amount(direct?.remaining_usd) ?? positive(info.limit_remaining)
  const byok = (direct?.include_byok ?? info.include_byok_in_limit) === true
  // limit_remaining already reflects the key's current window and BYOK policy.
  // Use a matching window only if the provider omits its counted spend and remaining amount.
  let used = positive(direct?.spend_usd) ?? diff(cap, left)
  if (used === null && reset && cap !== null) {
    const field = reset === 'lifetime' ? 'usage' : 'usage_' + reset
    const credit = positive(info[field])
    const external = byok ? positive(info['byok_' + field]) : 0
    if (credit !== null && external !== null) used = credit + external
  }
  const extra = effective && effective.scope !== 'key_limit' && positive(effective.limit_usd) !== null
    ? { ...meter(positive(effective.spend_usd), positive(effective.limit_usd), amount(effective.remaining_usd),
        interval(effective.reset_interval)), workspace: effective.scope === 'workspace' }
    : null
  const free = info.free_model_daily_requests
  return {
    key: { ...meter(used, cap, left, reset), byok, uncapped: info.limit === null && cap === null },
    month: positive(info.usage_monthly), lifetime: positive(info.usage), extra,
    free: positive(free?.limit) !== null ? meter(positive(free.used), positive(free.limit), positive(free.remaining), 'daily') : null
  }
}

async function openRouter(loadKey, loadCredits) {
  const [key, credits] = await Promise.allSettled([loadKey(), loadCredits()])
  const info = key.status === 'fulfilled' && key.value
  const totals = credits.status === 'fulfilled' && credits.value
  const purchased = positive(totals?.total_credits), spent = positive(totals?.total_usage)
  const account = spent !== null && purchased !== null ? meter(spent, purchased, null, 'lifetime') : null
  return {
    ...(info && typeof info === 'object' ? keyLimits(info) : { keyError: unavailable(key.reason) }),
    account,
    accountError: account ? null : credits.reason?.status === 403
      ? 'This key cannot read account credits.' : 'Account credits are unavailable.'
  }
}

function unavailable(error) {
  if (error?.status === 401) return 'The provider rejected this key. Reconnect it in Models.'
  if (error?.status === 403) return 'This key does not have permission to view the balance.'
  if (error?.status === 429) return 'The provider is rate limiting requests. Try again later.'
  return 'Could not read the provider balance. Try refreshing.'
}

// Only these documented account endpoints ever receive a stored key.
const sources = new Map([
  [routerBase, { provider:'OpenRouter', base:routerBase }],
  ['https://api.deepseek.com', { provider:'DeepSeek', url:'https://api.deepseek.com/user/balance' }],
  ['https://api.deepseek.com/v1', { provider:'DeepSeek', url:'https://api.deepseek.com/user/balance' }],
  ['https://api.moonshot.ai/v1', { provider:'Kimi', url:'https://api.moonshot.ai/v1/users/me/balance', currency:'USD' }],
  ['https://api.moonshot.cn/v1', { provider:'Kimi', url:'https://api.moonshot.cn/v1/users/me/balance', currency:'CNY' }]
])
function source(agent) {
  if (agent.provider === 'openrouter') return { provider:'OpenRouter', shared:true }
  if (agent.provider === 'codex' || agent.provider === 'claude') return null
  return sources.get(agent.baseUrl?.replace(/\/+$/, '').replace(/\/(chat\/completions|responses|messages)$/, ''))
}

async function fetchBalance(url, key) {
  const res = await fetch(url, { headers:{Authorization:'Bearer ' + key, Accept:'application/json'},
    signal:AbortSignal.timeout(10000), redirect:'error', cache:'no-store' })
  if (!res.ok) {
    await res.body?.cancel()
    throw Object.assign(Error(), { status:res.status })
  }
  const chunks = []
  let size = 0
  for await (const chunk of res.body) {
    size += chunk.length
    if (size > 256 * 1024) throw Error()
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

async function query(agent, getKey, router) {
  const src = source(agent)
  if (!src) return {}
  if (src.shared && router.catalog()) return openRouter(() => router.metadata(), () => router.balance())
  const key = !src.shared && getKey(agent)
  if (!key) throw Error('Reconnect the API key in Models to check the balance.')
  if (src.provider === 'OpenRouter') {
    const load = async path => (await fetchBalance(src.base + path, key)).data
    return openRouter(() => load('/key'), () => load('/credits'))
  }
  try {
    const data = await fetchBalance(src.url, key)
    const balances = src.currency
      ? [{ currency:src.currency, amount:amount(data.data?.available_balance) }]
      : data.balance_infos.map(b => ({ currency:b.currency, amount:amount(b.total_balance) }))
    const valid = balances.filter(b => ['USD','CNY'].includes(b.currency) && b.amount !== null)
    if (!valid.length) throw Error()
    return { balances:valid }
  } catch (e) { throw Error(unavailable(e)) }
}

function localUsage(db, id, day) {
  let calls = 0, usd = null, tokens = null, missingCost = 0, missingTokens = 0, estimated = false
  for (const [date, rows] of Object.entries(db.usageDaily || {})) {
    if (date.slice(0,7) !== day.slice(0,7) || date > day) continue
    for (const [agent, row] of Object.entries(rows)) {
      if (id !== all && id !== agent) continue
      calls += row.calls
      if (Number.isFinite(row.costUsd)) usd = (usd ?? 0) + row.costUsd
      if (Number.isFinite(row.totalTokens)) tokens = (tokens ?? 0) + row.totalTokens
      missingCost += row.missingCost || 0
      missingTokens += row.missingTokens || 0
      estimated ||= !!row.estimated
    }
  }
  const target = db.budgets?.[id]
  return {
    calls, missingCost, missingTokens, estimated,
    cost:meter(calls ? usd : 0, target?.usd ?? null, null, 'monthly'),
    tokens:meter(calls ? tokens : 0, target?.tokens ?? null, null, 'monthly')
  }
}

function target(n, whole) {
  if (n == null || n === '') return null
  if (!Number.isFinite(n) || n <= 0 || n > Number.MAX_SAFE_INTEGER || (whole && !Number.isSafeInteger(n))) {
    throw Error(whole ? 'Enter a positive whole number of tokens.' : 'Enter a positive dollar amount.')
  }
  return n
}

export function createBudgets({db, save, getKey, router}) {
  function entries() {
    const rows = [...db.agents]
    if (router.catalog() && !rows.some(a => a.provider === 'openrouter')) {
      rows.unshift({id:shared, provider:'openrouter', name:'OpenRouter'})
    }
    return [...rows, {id:all, name:'All agents'}]
  }
  function view() {
    const today = new Date().toISOString().slice(0,10)
    const agents = entries().map(a => {
      const src = source(a)
      return { id:a.id, name:a.name, provider:src?.provider ?? null,
        connected:!!src && (src.shared ? !!router.catalog() : !!getKey(a)),
        local:a.id === shared ? null : localUsage(db, a.id, today) }
    })
    return { month:today.slice(0,7), agents }
  }
  return {
    async handle(action, body = {}) {
      if (action === 'budget-view') return view()
      const agent = entries().find(a => a.id === body.id)
      if (!agent) throw Error('Choose a configured agent.')
      if (action === 'budget-provider') return query(agent, getKey, router)
      if (action !== 'budget-save' || agent.id === shared) throw Error('Unknown budget action.')
      const usd = target(body.usd, false), tokens = target(body.tokens, true)
      db.budgets ??= {}
      if (usd === null && tokens === null) delete db.budgets[agent.id]
      else db.budgets[agent.id] = { usd, tokens }
      save()
      return view()
    }
  }
}
