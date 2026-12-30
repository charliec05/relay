import { $, avatar, esc, icon, label, modal, notify } from './base.js'

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const states = { running: 'Running', completed: 'Completed', failed: 'Failed', interrupted: 'Interrupted', missed: 'Missed' }
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll('_', ' ')
const dateTime = at => new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const pad = n => String(n).padStart(2, '0')
const date = d => [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-')
const option = (value, title, selected) => `<option value="${esc(value)}" ${value === selected ? 'selected' : ''}>${esc(title)}</option>`
const button = (action, title, cls = '', glyph = '', disabled = false) =>
  `<button type="button" data-schedule="${action}" class="${cls}" ${disabled ? 'disabled' : ''}>${glyph ? icon(glyph, 14) : ''}${title}</button>`

function cadence(s) {
  if (s.frequency === 'interval') return 'Every ' + s.minutes + ' minutes'
  if (s.frequency === 'once') return s.date + ' at ' + s.time
  return (s.frequency === 'daily' ? 'Daily' : 'Every ' + weekdays[s.weekday]) + ' at ' + s.time
}

function historyRow(item, db) {
  const archived = item.room && db.rooms.find(r => r.id === item.room)?.archived
  const text = states[item.status] + ' · ' + dateTime(item.startedAt) + (archived ? ' · Restore chat' : '')
  return `<div class="schedule-run ${esc(item.status)}">
    ${item.room ? `<button data-chat="${esc(item.room)}" title="Open chat">${esc(text)} ${icon('arrow-up-right', 14)}</button>` : `<span>${esc(text)}</span>`}
    ${item.error ? `<p>${esc(item.error)}</p>` : ''}
  </div>`
}

export function schedulePanel(ctx) {
  const { db, post, sync, refresh, go } = ctx
  const list = db.schedules || []
  const find = id => db.agents.find(a => a.id === id)
  function entry(s) {
    const lead = find(s.lead), last = s.history[0], active = last?.status === 'running'
    const finished = s.frequency === 'once' && !s.enabled && last
    const next = s.enabled ? 'Next ' + dateTime(s.nextAt) : finished ? 'One time' : 'Paused'
    return `<div class="schedule-entry" data-id="${esc(s.id)}">
      <div class="schedule-line">${avatar(lead, 19)}<strong>${esc(s.title)}</strong><span class="space"></span><small>${esc(next)}</small></div>
      <p>${esc(lead?.name || 'Model removed')}${lead && !lead.ready ? ' (unavailable)' : ''} · ${esc(cadence(s))} · ${s.auto ? 'Auto' : 'Solo'} · ${s.writable ? 'Can edit' : 'Read only'}</p>
      ${last ? historyRow(last, db) : ''}
      <div class="schedule-actions">
        ${button('run', 'Run now', 'soft', 'play', active || !lead?.ready)}
        ${finished ? '' : button(s.enabled ? 'pause' : 'resume', s.enabled ? 'Pause' : 'Resume', '', '', active && !s.enabled)}
        ${button('edit', 'Edit', '', '', active)}
        ${last ? button('history', 'History') : ''}
        <span class="space"></span>${button('delete', 'Delete', 'danger', '', active)}
      </div>
    </div>`
  }
  const d = modal('Schedules', `<div class="pad" id="schedules-list">
    <div class="schedule-line"><p>Local time · ${esc(zone)}</p><span class="space"></span>
      <button class="iconbtn" data-schedule="refresh" aria-label="Refresh schedules" title="Refresh">${icon('refresh-cw', 16)}</button>
      ${button('new', 'New schedule', 'primary', 'plus')}</div>
    ${list.length ? list.map(entry).join('') : `<div class="schedule-empty">${icon('clock', 30)}<strong>Schedule a prompt</strong><p>Choose a model and a time. Each run opens a fresh chat.</p></div>`}
    <p class="schedule-foot">Keep Relay running and this computer awake. Runs more than a minute late are skipped. Reconnect API keys after restarting Relay.</p>
  </div>`, 'schedules')
  const root = $('#schedules-list')
  const active = () => d.open && root.isConnected
  const update = async () => {
    await sync()
    if (active()) {
      const scroll = d.scrollTop
      refresh()
      d.scrollTop = scroll
    }
  }
  root.onclick = async e => {
    const b = e.target.closest('button')
    if (!b || b.disabled) return
    const action = b.dataset.schedule
    const s = list.find(t => t.id === b.closest('[data-id]')?.dataset.id)
    b.disabled = true
    try {
      if (b.dataset.chat) return await openChat(ctx, b.dataset.chat)
      if (action === 'refresh') return await update()
      if (action === 'new' || action === 'edit') return edit(ctx, s)
      if (action === 'history') return history(ctx, s)
      if (action === 'delete') return remove(ctx, s)
      const result = await post('schedule-' + action, { id: s.id })
      if (result.room && active()) return await go(result.room)
      await update()
      if (result.error) notify(result.error)
    } catch (err) { notify(err.message) }
    finally { b.disabled = false }
  }
  const next = Math.min(...list.map(s => s.history[0]?.status === 'running' ? 2500 : s.nextAt ? Math.max(5000, s.nextAt - Date.now() + 2000) : Infinity))
  if (Number.isFinite(next)) setTimeout(() => {
    if (active() && !root.querySelector('button:disabled[data-schedule="refresh"]')) update().catch(e => notify(e.message))
  }, Math.min(60_000, next))
}

async function openChat({ db, go, post }, id) {
  if (db.rooms.find(r => r.id === id)?.archived) await post('room', { room: id, archived: false })
  await go(id)
}

function history(ctx, s) {
  const d = modal('Run history', `<div class="pad stack schedule-history">
    <strong>${esc(s.title)}</strong>
    ${s.history.map(item => historyRow(item, ctx.db)).join('')}
    <div class="end">${button('back', 'Back to schedules', 'soft')}</div>
  </div>`, 'schedules')
  d.querySelector('[data-schedule]').onclick = () => ctx.refresh()
  for (const b of d.querySelectorAll('[data-chat]')) b.onclick = () => openChat(ctx, b.dataset.chat).catch(e => notify(e.message))
}

function remove(ctx, s) {
  const d = modal('Delete schedule?', `<div class="pad stack"><p>Stop future runs of “${esc(s.title)}” and remove its schedule. Existing chats and files will stay on this computer.</p>
    <div class="end">${button('back', 'Cancel', 'soft')}${button('confirm', 'Delete schedule', 'danger')}</div></div>`)
  d.querySelector('[data-schedule="back"]').onclick = () => ctx.refresh()
  const confirm = d.querySelector('[data-schedule="confirm"]')
  confirm.onclick = async () => {
    confirm.disabled = true
    try {
      await ctx.post('schedule-delete', { id: s.id })
      await ctx.sync()
      if (confirm.isConnected && d.open) ctx.refresh()
    } catch (err) { notify(err.message) }
    finally { confirm.disabled = false }
  }
}

function edit({ db, room, post, sync, refresh }, s) {
  const now = new Date(Date.now() + 10 * 60_000)
  const lead = s?.lead || db.agents.find(a => a.ready && a.id === room?.lead)?.id || db.agents.find(a => a.ready)?.id
  const repeat = s?.frequency || 'daily'
  const enable = !s || s.enabled || (s.frequency === 'once' && s.history.length)
  const d = modal(s ? 'Edit schedule' : 'New schedule', `
    <form class="stack pad" id="schedule-form">
      <div class="schedule-fields">
        <label>Name<input name="title" maxlength="60" placeholder="Use prompt as name" value="${esc(s?.title)}"></label>
        <label>Lead model<select name="lead" required>
          ${db.agents.some(a => a.id === lead) ? '' : option('', 'Choose a model', '')}
          ${db.agents.map(a => option(a.id, a.name + ' · ' + (a.model || label(a)) + (a.ready ? '' : ' (unavailable)'), lead)).join('')}
        </select></label>
      </div>
      <label>Prompt<textarea autofocus required name="message" rows="4" maxlength="30000" placeholder="Review the latest commit and flag missing tests.">${esc(s?.message)}</textarea></label>
      <div class="schedule-fields timing">
        <label>Repeat<select name="frequency">${[['once', 'Once'], ['daily', 'Daily'], ['weekly', 'Weekly'], ['interval', 'Every N minutes']].map(([k, v]) => option(k, v, repeat)).join('')}</select></label>
        <label data-frequency="once">Date<input type="date" name="date" value="${esc(s?.date || date(now))}" required></label>
        <label data-frequency="weekly">Day<select name="weekday">${weekdays.map((v, i) => option(i, v, s?.weekday ?? now.getDay())).join('')}</select></label>
        <label data-frequency="once daily weekly">Time<input type="time" name="time" value="${esc(s?.time || (repeat === 'once' ? pad(now.getHours()) + ':' + pad(now.getMinutes()) : '09:00'))}" required></label>
        <label data-frequency="interval">Minutes<input type="number" name="minutes" value="${esc(s?.minutes ?? 60)}" min="5" step="1" required></label>
      </div>
      <p id="schedule-zone">Local time · ${esc(zone)}</p>
      <label>Git project (optional)<div class="fieldrow">
        <input name="project" placeholder="Leave blank for an empty workspace" value="${esc(s?.project)}">
        ${(window.relayDesktop || db.platform === 'darwin') ? button('browse', 'Browse', 'soft') : ''}
      </div></label>
      <div class="schedule-access">
        <label class="inline"><input name="auto" type="checkbox" ${s?.auto ? 'checked' : ''}>Allow the lead to invite other agents and share chat context</label>
        <label class="inline"><input name="writable" type="checkbox" ${s?.writable ? 'checked' : ''}>Allow edits in the new workspace</label>
        <p id="schedule-warning"></p>
        ${!enable ? '<label class="inline"><input name="enabled" type="checkbox">Resume this paused schedule when saved</label>' : ''}
      </div>
      <div id="validation" role="alert"></div>
      <div class="end">${button('back', 'Cancel', 'soft')}<button class="primary">${s ? 'Save changes' : 'Create schedule'}</button></div>
    </form>`, 'schedules')
  const form = $('#schedule-form'), fields = form.elements, error = $('#validation')
  const save = form.querySelector('.primary')
  function timing() {
    if (fields.frequency.value === 'once' && s?.frequency !== 'once' && !fields.time.dataset.edited) {
      fields.time.value = pad(now.getHours()) + ':' + pad(now.getMinutes())
    }
    for (const label of form.querySelectorAll('[data-frequency]')) {
      label.hidden = !label.dataset.frequency.split(' ').includes(fields.frequency.value)
      label.querySelector('input,select').disabled = label.hidden
    }
    $('#schedule-zone').textContent = fields.frequency.value === 'interval'
      ? 'The first run starts after one interval. Minimum 5 minutes.'
      : 'Local time · ' + zone
  }
  function warn() {
    const agent = db.agents.find(a => a.id === fields.lead.value)
    $('#schedule-warning').textContent = !agent?.ready ? 'Connect this model before the next run.' :
      fields.project.value && agent.files === false ? 'This lead has no file access. Enable it in Models to read project files.' :
      'Each run starts a fresh chat and uses your model allowance. Project runs start from the latest Git commit.'
  }
  fields.frequency.onchange = timing
  fields.time.oninput = () => { fields.time.dataset.edited = 'yes' }
  fields.lead.onchange = fields.project.oninput = warn
  timing()
  warn()
  const browse = form.querySelector('[data-schedule="browse"]')
  if (browse) browse.onclick = async () => {
    try {
      const { path } = await post('pick')
      if (path && form.isConnected) { fields.project.value = path; warn() }
    } catch (err) { error.textContent = err.message }
  }
  form.querySelector('[data-schedule="back"]').onclick = () => refresh()
  form.onsubmit = async e => {
    e.preventDefault()
    if (save.disabled) return
    error.textContent = ''
    save.disabled = true
    try {
      await post('schedule-save', {
        id: s?.id, ...Object.fromEntries(new FormData(form)),
        minutes: Number(fields.minutes.value), weekday: Number(fields.weekday.value),
        enabled: fields.enabled?.checked ?? true, auto: fields.auto.checked, writable: fields.writable.checked
      })
      await sync()
      if (d.open && form.isConnected) refresh()
    } catch (err) { error.textContent = err.message }
    finally { save.disabled = false }
  }
}
