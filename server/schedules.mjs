import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'

const minute = 60_000
const text = v => typeof v === 'string' ? v.trim() : ''
const isRunning = s => s.history[0]?.status === 'running'

function wallTime(date, time) {
  const [y, m, d] = date
  const [hour, min] = time.split(':').map(Number)
  const at = new Date(y, m - 1, d, hour, min)
  // Reject normalized dates like Feb 30 and nonexistent local times during a DST jump.
  if (at.getFullYear() !== y || at.getMonth() !== m - 1 || at.getDate() !== d ||
      at.getHours() !== hour || at.getMinutes() !== min) return null
  return at.getTime()
}

function nextSlot(s, now) {
  if (s.frequency === 'interval') {
    const step = s.minutes * minute
    const base = s.nextAt ?? now
    return base + Math.max(0, Math.floor((now - base) / step) + 1) * step
  }
  if (s.frequency === 'once') {
    const at = wallTime(s.date.split('-').map(Number), s.time)
    if (!at || at <= now) throw Error('Choose a valid future date and local time.')
    return at
  }
  const day = new Date(now)
  day.setHours(12, 0, 0, 0)
  for (let i = 0; i < 15; i++) {
    if (s.frequency === 'daily' || day.getDay() === s.weekday) {
      const at = wallTime([day.getFullYear(), day.getMonth() + 1, day.getDate()], s.time)
      if (at > now) return at
    }
    day.setDate(day.getDate() + 1)
  }
  throw Error('Choose a valid local time.')
}

function settings(body) {
  const message = text(body.message)
  const project = text(body.project)
  if (!message || message.length > 30_000) throw Error('Enter a prompt of up to 30,000 characters.')
  if (project && (!isAbsolute(project) || project.includes('\0'))) throw Error('Enter an absolute Git project path or leave it blank.')
  const title = (text(body.title) || message.replace(/\s+/g, ' ')).slice(0, 60)
  const { lead, frequency, time, date, weekday, minutes } = body
  const config = { title, message, project, lead, frequency, auto: body.auto === true, writable: body.writable === true }
  if (frequency === 'interval') {
    if (!Number.isSafeInteger(minutes) || minutes < 5 || !Number.isFinite(new Date(Date.now() + minutes * minute).getTime())) {
      throw Error('Enter a valid whole number of minutes, at least 5.')
    }
    return { ...config, minutes }
  }
  if (!['once', 'daily', 'weekly'].includes(frequency)) throw Error('Choose how often the task should run.')
  if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw Error('Choose a local time.')
  config.time = time
  if (frequency === 'once') {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error('Choose a run date.')
    config.date = date
  }
  if (frequency === 'weekly') {
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) throw Error('Choose a day of the week.')
    config.weekday = weekday
  }
  return config
}

export function createScheduler({ db, save, run, now = Date.now }) {
  db.schedules ??= []
  const schedules = db.schedules

  function finish(item, error, status = 'failed') {
    item.endedAt = now()
    item.status = error ? status : 'completed'
    if (error) item.error = text(error.message).slice(0, 500) || 'The task could not run.'
    save()
  }
  for (const s of schedules) {
    if (isRunning(s)) finish(s.history[0], Error('Relay restarted during this run. Check the chat before running it again.'), 'interrupted')
  }

  function advance(s, timestamp) {
    if (s.frequency === 'once') s.enabled = false
    s.nextAt = s.enabled ? nextSlot(s, timestamp) : null
  }
  function add(s, status, manual) {
    const item = { status, startedAt: now(), manual }
    s.history.unshift(item)
    s.history.length = Math.min(s.history.length, 10)
    return item
  }
  async function launch(s, manual) {
    if (isRunning(s)) throw Error('This task is already running.')
    const timestamp = now()
    // Claim the slot before awaiting the new chat. A second tick cannot claim it again.
    if (!manual || s.frequency === 'once' || (s.enabled && s.nextAt <= timestamp)) advance(s, timestamp)
    const item = add(s, 'running', manual)
    save()
    try {
      if (!db.agents.some(a => a.id === s.lead)) throw Error('The selected model was removed. Edit the schedule to choose another.')
      const { room, done } = await run(s)
      item.room = room
      Promise.resolve(done).then(() => finish(item), error => finish(item, error || Error('Task failed.')))
      save()
      return { room }
    } catch (error) {
      finish(item, error || Error('Task failed.'))
      return { error: item.error }
    }
  }

  function tick() {
    const timestamp = now()
    const starts = []
    for (const s of schedules) {
      if (!s.enabled || s.nextAt == null || s.nextAt > timestamp) continue
      const due = s.nextAt
      if (isRunning(s) || timestamp - due > minute) {
        advance(s, timestamp)
        if (!isRunning(s)) {
          const item = add(s, 'missed', false)
          Object.assign(item, { startedAt: due, endedAt: timestamp, error: 'Relay was unavailable at the scheduled time. No request was sent.' })
        }
        save()
      } else starts.push(launch(s, false))
    }
    return Promise.all(starts)
  }

  async function handle(action, body = {}) {
    const s = schedules.find(entry => entry.id === body.id)
    if (!s && (action !== 'schedule-save' || body.id)) throw Error('Schedule not found.')
    if (action === 'schedule-run') return launch(s, true)
    if (s && isRunning(s) && action !== 'schedule-pause') throw Error('Wait for the active run to finish.')
    if (action === 'schedule-save') {
      const config = settings(body)
      if (!db.agents.some(a => a.id === config.lead)) throw Error('Choose a configured model.')
      const nextAt = nextSlot(config, now())
      const enabled = body.enabled !== false
      const updated = { ...config, id: s?.id || randomUUID(), enabled, nextAt: enabled ? nextAt : null, history: s?.history || [] }
      if (s) schedules[schedules.indexOf(s)] = updated
      else schedules.unshift(updated)
      save()
      return { id: updated.id }
    }
    if (action === 'schedule-delete') schedules.splice(schedules.indexOf(s), 1)
    else if (action === 'schedule-pause') { s.enabled = false; s.nextAt = null }
    else if (action === 'schedule-resume') { s.nextAt = nextSlot(s, now()); s.enabled = true }
    else throw Error('Unknown schedule action.')
    save()
    return {}
  }

  return { tick, handle }
}
