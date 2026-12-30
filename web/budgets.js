import {$,esc,icon,modal,hideMenu,notify} from './base.js'
import {money} from './usage.js'

const number = n => Number.isFinite(n) ? n.toLocaleString('en-US') : '—'
const currency = (n, unit) => unit === 'USD' ? money(n) :
  n.toLocaleString('en-US',{style:'currency',currency:unit,currencyDisplay:'code',maximumFractionDigits:8})
const period = {daily:'Today, UTC',weekly:'This week, Mon–Sun UTC',monthly:'This month, UTC',lifetime:'All time'}
function percent(n) {
  if (n > 0 && n < 0.1) return '<0.1%'
  if (n > 99.9 && n < 100) return '>99.9%'
  return n.toLocaleString('en-US',{maximumFractionDigits:1}) + '%'
}

function meter(title, data, format = money, {partial = false, estimate = false, showPeriod = false} = {}) {
  const { used, limit, remaining, reset, percent:p } = data
  const amount = (estimate && used != null ? '≈ ' : '') + format(used)
  const value = used == null ? (limit != null ? 'Target ' + format(limit) : '') :
    amount + (limit != null ? ' of ' + format(limit) : '')
  const details = []
  if (showPeriod && period[reset]) details.push(period[reset])
  if (partial && used != null) details.push('Partial total')
  else if (remaining != null) details.push(format(Math.abs(remaining)) + (remaining < 0 ? ' over' : ' left'))
  const tracked = Number.isFinite(p)
  const shown = tracked ? (estimate ? '≈ ' : '') + percent(p) : used === null ? 'Unavailable' : ''
  return `<div class="budget-meter${p >= 100 ? ' over' : ''}">
    <div class="budget-line"><b>${esc(title)}</b><span class="space"></span>
      <span>${esc(value)}</span>${shown ? '<strong>'+esc(shown)+'</strong>' : ''}</div>
    ${tracked ? '<progress aria-label="'+esc(title)+'" aria-valuetext="'+esc(shown)+'" max="100" value="'+Math.max(0,Math.min(p,100))+'"></progress>' : ''}
    ${details.length ? '<small>'+esc(details.join(' · '))+'</small>' : ''}
  </div>`
}

function providerResult(data) {
  if (data.balances) return data.balances.map(b =>
    `<div class="budget-line"><b>Available balance</b><span class="space"></span><strong>${esc(currency(b.amount,b.currency))}</strong></div>`
  ).join('')+'<p>The provider reports the balance only. A spending percentage needs a total or a limit.</p>'
  const lines = []
  if (data.key) {
    const {key, extra, free} = data
    if (key.limit !== null) {
      lines.push(meter('Key limit', key, money, {showPeriod:true}))
      if (key.byok) lines.push('<p>This limit includes usage on your own provider keys.</p>')
    } else {
      lines.push(`<div class="budget-line"><b>Key spend</b><span class="space"></span>
        <span>${esc(money(data.month))} this month · ${esc(money(data.lifetime))} all time</span></div>
        <p>${key.uncapped?'This key has no spending cap.':'No key limit was reported.'}</p>`)
    }
    if (extra) lines.push(meter(extra.workspace?'Workspace limit':'Policy limit', extra, money, {showPeriod:true}))
    if (free) lines.push(meter('Free requests', free, number, {showPeriod:true}))
  } else if (data.keyError) lines.push('<p>'+esc(data.keyError)+'</p>')
  if (data.account) lines.push(meter('Account credits used',data.account,money,{showPeriod:true}))
  else if (data.accountError) lines.push('<p>'+esc(data.accountError)+'</p>')
  return lines.join('')
}

function localSection(a, month) {
  const local = a.local
  if (!local) return '<p>Add an OpenRouter model to set a local target for it.</p>'
  const label = new Date(month + '-01T00:00Z').toLocaleDateString('en-US',{month:'long',year:'numeric',timeZone:'UTC'})
  const {cost,tokens,calls,missingCost,missingTokens,estimated} = local
  const custom = cost.limit != null || tokens.limit != null
  const notes = []
  if (missingCost || missingTokens) notes.push('Totals exclude unreported values.')
  if (estimated) notes.push('≈ Includes estimated costs.')
  return `<section class="budget-section">
    <div class="budget-line"><h3>Recorded in Relay</h3><span class="space"></span><small>${esc(label)} UTC · ${number(calls)} ${calls===1?'call':'calls'}</small></div>
    ${meter('Spend',cost,money,{partial:!!missingCost,estimate:estimated})}
    ${meter('Tokens',tokens,number,{partial:!!missingTokens})}
    ${notes.length?'<p>'+notes.join(' ')+'</p>':''}
    <details id="budget-edit" ${!custom && !a.connected?'open':''}>
      <summary>${custom?'Edit':'Set'} monthly targets</summary>
      <form class="stack" id="budget-form">
        <div class="split">
          <label>Spend (USD)<input type="number" inputmode="decimal" name="usd" min="0" step="any" value="${esc(cost.limit)}" placeholder="No target"></label>
          <label>Tokens<input type="number" inputmode="numeric" name="tokens" min="1" step="1" value="${esc(tokens.limit)}" placeholder="No target"></label>
        </div>
        <p>Targets track ${a.id==='@all'?'all agents':'this agent'} across chats, starting fresh each month in UTC. They do not change your plan or stop requests. Leave a field blank to clear it.</p>
        <div id="budget-error" role="alert"></div>
        <div class="end"><button class="primary">Save targets</button></div>
      </form>
    </details>
  </section>`
}

export async function budgetPanel({db, post, sync, room, models}) {
  hideMenu()
  const d = modal('Usage & budgets',`<div class="pad" id="budget-body">
    <div class="budget-line"><select id="budget-select" aria-label="Agent" disabled><option>Loading agents…</option></select>
      <button class="iconbtn" title="Refresh usage and balance" aria-label="Refresh usage and balance" id="budget-refresh">${icon('refresh-cw')}</button></div>
    <div id="budget-provider" aria-live="polite"></div>
    <div id="budget-local"></div>
    <div class="budget-foot"><button class="textbtn" id="budget-models">Manage models</button><span class="space"></span>
      <button class="soft" data-do="close">Done</button></div></div>`,'budget-dialog')
  const body = $('#budget-body'), select = $('#budget-select'), refresh = $('#budget-refresh')
  const provider = $('#budget-provider'), local = $('#budget-local')
  const active = () => body.isConnected && d.open
  let view, generation = 0
  $('#budget-models').onclick = () => models()

  function renderLocal(agent) {
    local.innerHTML = localSection(agent, view.month)
    const form = local.querySelector('form')
    if (!form) return
    form.onsubmit = async e => {
      e.preventDefault()
      const field = name => form.elements[name].value ? form.elements[name].valueAsNumber : null
      const submit = form.querySelector('button')
      submit.disabled = true
      try {
        const saved = await post('budget-save',{id:agent.id,usd:field('usd'),tokens:field('tokens')})
        if (!active()) return
        view = saved
        if (form.isConnected) renderLocal(view.agents.find(a => a.id === agent.id))
        notify('Monthly targets saved')
        await sync()
      } catch (e) {
        if (form.isConnected) form.querySelector('#budget-error').textContent = e.message
      } finally { submit.disabled = false }
    }
  }

  async function show() {
    const item = view.agents.find(a => a.id === select.value)
    const turn = ++generation
    renderLocal(item)
    refresh.disabled = false
    if (!item.provider) {
      provider.innerHTML = item.id === '@all' ? '' :
        '<p>Relay has no plan data for this connection. Set a local target to track a percentage.</p>'
      return
    }
    provider.innerHTML = `<section class="budget-section"><h3>${esc(item.provider)}</h3>
      <div id="budget-live"><p>${item.connected?'Checking usage…':'Reconnect your API key in Models to view the provider balance.'}</p></div></section>`
    if (!item.connected) return
    const live = $('#budget-live')
    refresh.disabled = true
    try {
      const data = await post('budget-provider',{id:item.id})
      if (active() && generation === turn) live.innerHTML = providerResult(data)
    } catch (e) {
      if (active() && generation === turn) live.innerHTML = '<p>'+esc(e.message)+'</p>'
    } finally {
      if (active() && generation === turn) refresh.disabled = false
    }
  }

  async function load() {
    refresh.disabled = select.disabled = true
    try {
      const result = await post('budget-view')
      if (!active()) return
      view = result
      const selected = view.agents.find(a => a.id === select.value)
        || view.agents.find(a => a.id === room?.lead && a.connected)
        || view.agents.find(a => a.connected && a.provider === 'OpenRouter')
        || view.agents.find(a => a.connected)
        || view.agents.find(a => a.id === room?.lead) || view.agents[0]
      select.innerHTML = view.agents.map(a => {
        const agent = db.agents.find(x => x.id === a.id)
        const title = [a.name, a.provider || agent?.model].filter((s,i) => s && (!i || s !== a.name)).join(' · ')
        return '<option value="'+esc(a.id)+'">'+esc(title)+'</option>'
      }).join('')
      select.value = selected.id
      select.disabled = false
      await show()
    } catch (e) {
      if (!active()) return
      refresh.disabled = false
      select.disabled = !view
      if (!view) select.innerHTML = '<option>Usage unavailable</option>'
      notify(e.message)
    }
  }
  refresh.onclick = load
  select.onchange = show
  await load()
}
