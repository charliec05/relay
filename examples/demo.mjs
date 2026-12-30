import assert from 'node:assert/strict'
import { runRound } from '../server/round.mjs'

const agents = [
  { id: 'codex', name: 'Codex', provider: 'codex' },
  { id: 'claude', name: 'Claude', provider: 'claude' },
  { id: 'qwen', name: 'Qwen', provider: 'openai', files: false }
]
const message = 'Review this policy. Retry 429 at most twice and never retry 401.\n' +
  'if (status === 429 && retries < 2) retry(retryAfterMs || backoffMs)'
const feedback = 'The retry limit looks right. Use ?? to preserve a zero delay.'
const answer = 'Retry only when status === 429 && retries < 2. Stop on 401.\n' +
  'Use retryAfterMs ?? backoffMs so Retry-After: 0 means retry immediately.'
const send = (to, message) => ({ send: [{ to, message }] })

// Only the model replies are scripted. Relay routes each message and collects the review.
const replies = {
  Codex: {
    User: send('Claude', 'Check the retry limit and ask Qwen about edge cases.'),
    Relay: { text: answer }
  },
  Claude: {
    Codex: send('Qwen', 'Does retryAfterMs || backoffMs handle every valid delay?'),
    Qwen: send('Codex', feedback)
  },
  Qwen: {
    Claude: send('Claude', 'No. Retry-After: 0 parses to zero, so || picks the fallback.')
  }
}

console.log('Relay · Scripted offline walkthrough · No CLI or model calls\n')
console.log('You → Codex\n' + message)
const history = []
await runRound({
  agents, lead: 'codex', targets: ['codex'], message, history,
  writable: false, limit: 5, signal: new AbortController().signal,
  progress() {},
  execute({ agent, job }) {
    if (job.sender === 'Relay') assert.ok(job.message.includes(feedback))
    return JSON.stringify(replies[agent.name][job.sender])
  },
  record(event) {
    history.push(event)
    console.log('\n' + event.name + ' → ' + (event.target || 'You') + '\n' + event.text)
  }
})

assert.deepEqual(history.filter(e => e.kind === 'direct').map(e => [e.from, e.to]), [
  ['codex', 'claude'], ['claude', 'qwen'], ['qwen', 'claude'], ['claude', 'codex']
])
const last = history.at(-1)
assert.deepEqual([last.kind, last.from, last.text], ['answer', 'codex', answer])
