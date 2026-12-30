import test from 'node:test'
import assert from 'node:assert/strict'
import { createScheduler } from '../server/schedules.mjs'

const minute = 60_000
const local = (day, hour = 9, min = 0) => new Date(2031, 0, day, hour, min).getTime()
const base = { title: 'Review', message: 'Check the project', lead: 'cheap', frequency: 'interval', minutes: 5 }
const flush = () => new Promise(resolve => setImmediate(resolve))
function fixture(options = {}) {
  const db = options.db || { agents: [{ id: 'cheap' }, { id: 'other' }] }
  const saved = [], calls = []
  let now = local(4)
  const scheduler = createScheduler({
    db, save: () => saved.push(structuredClone(db)), now: () => now,
    run: async s => {
      calls.push(structuredClone(s))
      return options.run ? options.run(s) : { room: 'chat-' + calls.length, done: Promise.resolve() }
    }
  })
  return {
    db, calls, saved, tick: scheduler.tick,
    first: () => db.schedules[0],
    put: changes => scheduler.handle('schedule-save', { ...base, ...changes }),
    act: (action, id) => scheduler.handle('schedule-' + action, { id }),
    set: value => { now = value }
  }
}

test('an interval creates no immediate work, keeps its cadence and defaults to Solo and read-only', async () => {
  const f = fixture()
  const { id } = await f.put({ auto: 'true', writable: 'yes' })
  assert.equal(f.first().nextAt, local(4, 9, 5))
  assert.equal(f.saved.at(-1).schedules[0].id, id)
  f.set(local(4, 9, 5) - 1)
  await f.tick()
  assert.equal(f.calls.length, 0)
  f.set(local(4, 9, 5) + 15_000)
  await Promise.all([f.tick(), f.tick()])
  await flush()
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].auto, false)
  assert.equal(f.calls[0].writable, false)
  assert.equal(f.first().nextAt, local(4, 9, 10))
  assert.equal(f.first().history[0].status, 'completed')
  assert.equal(f.first().history[0].room, 'chat-1')
})

test('pause, resume, edit and delete preserve history and use the new selected model', async () => {
  const f = fixture()
  const { id } = await f.put()
  await f.act('pause', id)
  f.set(local(5))
  await f.tick()
  assert.equal(f.calls.length, 0)
  assert.equal((await f.act('run', id)).room, 'chat-1')
  await flush()
  assert.equal(f.first().enabled, false)
  await f.act('resume', id)
  assert.equal(f.first().nextAt, local(5, 9, 5))
  await f.put({ id, title: 'Edited', lead: 'other', project: '/example', auto: true, writable: true, minutes: 15 })
  assert.equal(f.db.schedules.length, 1)
  assert.equal(f.first().history.length, 1)
  f.set(local(5, 9, 15))
  await f.tick()
  await flush()
  const run = f.calls.at(-1)
  assert.equal(run.title, 'Edited')
  assert.equal(run.lead, 'other')
  assert.equal(run.project, '/example')
  assert.ok(run.writable && run.auto)
  await f.act('delete', id)
  assert.deepEqual(f.saved.at(-1).schedules, [])
  await assert.rejects(f.act('run', id))
})

test('a single run consumes its scheduled time and a manual run does not run it again later', async () => {
  for (const manual of [true, false]) {
    const f = fixture()
    const { id } = await f.put({ frequency: 'once', date: '2031-01-05', time: '10:30' })
    assert.equal(f.first().nextAt, local(5, 10, 30))
    if (manual) await f.act('run', id)
    f.set(local(5, 10, 30))
    await f.tick()
    await f.tick()
    assert.equal(f.calls.length, 1)
    assert.equal(f.first().enabled, false)
    assert.equal(f.first().nextAt, null)
    await assert.rejects(f.act('resume', id), /future/)
    await f.put({ id, frequency: 'once', date: '2031-01-06', time: '20:00' })
    assert.equal(f.first().nextAt, local(6, 20))
  }
})

test('daily and weekly slots use local wall time and roll forward without replaying the same minute', async () => {
  for (const frequency of ['daily', 'weekly']) {
    const f = fixture()
    const step = frequency === 'daily' ? 1 : 7
    await f.put({ frequency, weekday: new Date(local(4)).getDay(), time: '08:40' })
    assert.equal(f.first().nextAt, local(4 + step, 8, 40))
    f.set(f.first().nextAt)
    await f.tick()
    await f.tick()
    assert.equal(f.calls.length, 1)
    assert.equal(f.first().nextAt, local(4 + step * 2, 8, 40))
  }
})

test('the slot is saved before launch, concurrent starts are blocked and long runs skip overlapping slots', async () => {
  const launch = Promise.withResolvers(), work = Promise.withResolvers()
  const f = fixture({ run: () => launch.promise })
  const { id } = await f.put()
  f.set(local(4, 9, 5))
  const pending = f.tick()
  assert.equal(f.saved.at(-1).schedules[0].history[0].status, 'running')
  await f.tick()
  await assert.rejects(f.act('run', id), /running/)
  await assert.rejects(f.act('delete', id))
  await assert.rejects(f.put({ id }))
  launch.resolve({ room: 'async-chat', done: work.promise })
  await pending
  assert.equal(f.first().history[0].room, 'async-chat')
  f.set(local(4, 9, 10))
  await f.tick()
  assert.equal(f.first().nextAt, local(4, 9, 15))
  assert.equal(f.calls.length, 1)
  work.resolve()
  await flush()
  assert.equal(f.first().history[0].status, 'completed')
})

test('offline gaps record one missed slot and restarts mark unfinished work interrupted', async () => {
  const f = fixture()
  await f.put()
  f.set(local(20, 11, 3))
  await f.tick()
  await f.tick()
  assert.equal(f.calls.length, 0)
  assert.equal(f.first().history.length, 1)
  assert.equal(f.first().history[0].status, 'missed')
  assert.equal(f.first().nextAt, local(20, 11, 5))
  f.set(f.first().nextAt)
  await f.tick()
  const claimed = f.saved.find(snapshot => snapshot.schedules[0].history[0]?.status === 'running')
  const restarted = fixture({ db: claimed })
  assert.equal(restarted.first().history[0].status, 'interrupted')
  restarted.set(local(20, 11, 5))
  await restarted.tick()
  assert.equal(restarted.calls.length, 0)
})

test('offline models, removed agents and failing chats produce clear history entries capped at 10', async () => {
  let count = 0
  const f = fixture({ run: async () => {
    if (!count++) throw Error('Reconnect your model.')
    return { room: 'task-' + count, done: Promise.reject(Error('Model error.')) }
  } })
  const { id } = await f.put()
  assert.equal((await f.act('run', id)).error, 'Reconnect your model.')
  assert.equal(f.first().history[0].status, 'failed')
  for (let n = 0; n < 11; n++) {
    await f.act('run', id)
    await flush()
  }
  assert.equal(f.first().history.length, 10)
  assert.equal(f.first().history[0].room, 'task-12')
  assert.equal(f.first().history[0].error, 'Model error.')
  f.db.agents = []
  await f.act('run', id)
  assert.match(f.first().history[0].error, /removed/)
  assert.equal(f.calls.length, 12)
})

test('invalid input cannot create a schedule or call a model', async () => {
  const f = fixture()
  for (const bad of [
    { lead: 'missing' }, { message: ' ' }, { message: 'x'.repeat(30_001) }, { project: '../repo' },
    { minutes: 4 }, { minutes: 5.5 }, { minutes: '5' }, { frequency: 'never' },
    { frequency: 'once', date: '2031-02-30', time: '10:00' },
    { frequency: 'once', date: '2030-01-01', time: '10:00' },
    { frequency: 'daily', time: '24:01' }, { frequency: 'weekly', time: '12:20', weekday: 7 }
  ]) await assert.rejects(f.put(bad))
  assert.deepEqual(f.db.schedules, [])
  assert.equal(f.calls.length, 0)
})
