import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const posix = process.platform !== 'win32'

function cli(provider) {
  if (provider !== 'codex' && provider !== 'claude') throw new Error('Unsupported CLI provider.')
  const codex = provider === 'codex'
  const paths = (process.env.PATH || '').split(delimiter).filter(isAbsolute)
  paths.push(join(homedir(), '.local/bin'))
  if (posix) paths.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin')
  else if (process.env.APPDATA) paths.push(join(process.env.APPDATA, 'npm'))
  if (codex && process.platform === 'darwin') {
    for (const app of ['ChatGPT', 'Codex']) {
      const base = '/Applications/' + app + '.app/Contents/Resources'
      paths.push(base + '/codex-cli/CodexCLI.app/Contents/MacOS', base + '/codex-cli/bin', base)
    }
  }
  // Never pass Relay credentials, other providers' tokens or a parent agent's IPC to a worker.
  const env = { PATH: [...new Set(paths)].join(delimiter) }
  const keys = [
    'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'LC_CTYPE',
    'USERPROFILE', 'SYSTEMROOT', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
    'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE',
    ...(codex ? ['CODEX_HOME', 'OPENAI_API_KEY'] :
      ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL'])
  ]
  for (const key of keys) if (process.env[key]) env[key] = process.env[key]
  let command = provider, prefix = []
  if (!posix) {
    // Resolve the executable outside the worktree. npm's .cmd wrappers require a shell.
    const find = file => paths.map(dir => join(dir, file)).find(path => existsSync(path))
    command = find(provider + '.exe')
    if (!command) {
      const entry = find(codex ? 'node_modules/@openai/codex/bin/codex.js' : 'node_modules/@anthropic-ai/claude-code/cli.js')
      if (entry) {
        command = find('node.exe')
        prefix = [entry]
      }
    }
  }
  return {
    env, command, prefix,
    name: codex ? 'Codex' : 'Claude Code',
    statusArgs: codex ? ['login', 'status'] : ['auth', 'status', '--json'],
    login: codex ? 'codex login' : 'claude auth login'
  }
}

export async function cliStatus(provider) {
  const { name, env, command, prefix, statusArgs, login } = cli(provider)
  if (!command) return { ready: false, detail: name + ' CLI not found.' }
  try {
    const { stdout } = await exec(command, [...prefix, ...statusArgs], { env, timeout: 8000, maxBuffer: 65536, windowsHide:true })
    if (provider === 'claude' && !JSON.parse(stdout).loggedIn) {
      return { ready: false, detail: 'Run ' + login + ' in Terminal.' }
    }
    // This local check cannot tell if the provider has revoked the saved token.
    return { ready: true, detail: 'Signed in locally' }
  } catch (err) {
    if (err.code === 'ENOENT') return { ready: false, detail: name + ' CLI not found.' }
    if (err.code === 1) return { ready: false, detail: 'Run ' + login + ' in Terminal.' }
    return { ready: false, detail: 'Could not check sign-in. Run ' + provider + ' ' + statusArgs.join(' ') + ' in Terminal.' }
  }
}

function errorHint(text, { name, login }) {
  if (/not logged in|please (?:log in|run \/login)|sign in again|unauthorized|authentication[_ -](?:failed|error)|invalid api key|\b401\b|token (?:is |has )?(?:expired|invalid|revoked|could not be refreshed)|invalid (?:bearer |oauth )?token/i.test(text)) {
    const error = new Error(name + ' could not sign in. Run ' + login + ' in Terminal and try again.')
    error.code = 'AUTH_FAILED'
    return error
  }
  if (/rate.?limit|usage.?limit|quota|credit balance|\b429\b/i.test(text)) return new Error(name + ' reached a usage or rate limit.')
  if (/model.*(not found|not supported|does not exist|unavailable|invalid)/i.test(text)) return new Error('Model unavailable. Check its name or use the default model.')
  if (/unknown option|unexpected argument|unrecognized option/i.test(text)) return new Error('Update the ' + name + ' CLI and try again.')
  if (/network|connect|timed out|fetch failed/i.test(text)) return new Error('Could not connect to ' + name + '. Check your network and try again.')
}

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null
const dollars = value => Number.isFinite(value) && value >= 0 ? value : null
const add = (a, b) => a === null || b === null ? null : count(a + b)
const modelId = value => typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : undefined

function usageRow(codex, model, usage = {}, fallbackCost) {
  let inputTokens = count(usage.inputTokens ?? usage.input_tokens)
  const outputTokens = count(usage.outputTokens ?? usage.output_tokens)
  // Codex includes cached input in input_tokens. Claude lists three disjoint buckets.
  // Both providers already include reasoning tokens in output.
  if (!codex) {
    inputTokens = add(inputTokens, count(usage.cacheReadInputTokens ?? usage.cache_read_input_tokens ?? 0))
    inputTokens = add(inputTokens, count(usage.cacheCreationInputTokens ?? usage.cache_creation_input_tokens ?? 0))
  }
  const totalTokens = count(usage.total_tokens) ?? add(inputTokens, outputTokens)
  const costUsd = usage.costBasis === 'unknown' ? null : dollars(usage.costUSD ?? usage.cost_usd ?? fallbackCost)
  const costType = costUsd === null ? null : codex ? 'reported' : 'estimate'
  return { model, inputTokens, outputTokens, totalTokens, costUsd, costType }
}

function usageTracker(codex, requestedModel) {
  let model = modelId(requestedModel)
  const turns = new Map()
  const breakdown = new Map()
  function observe(event) {
    if (codex && ['thread.started', 'turn.started', 'turn.completed'].includes(event.type)) {
      model = modelId(event.model) || modelId(event.usage?.model) || model
    } else if (!codex && event.type === 'system' && event.subtype === 'init') {
      model = modelId(event.model) || model
    } else if (!codex && event.type === 'assistant' && !event.parent_tool_use_id && !event.error) {
      model = modelId(event.message?.model) || model
    }
    if (event.type !== (codex ? 'turn.completed' : 'result')) return
    model = modelId(event.model) || model
    // Claude's per-model results are cumulative snapshots. Never add them to
    // each other or to the result's top-level usage.
    if (!codex && event.modelUsage && typeof event.modelUsage === 'object') {
      const entries = Object.entries(event.modelUsage).filter(([id, u]) => modelId(id) && u && typeof u === 'object')
      for (const [key, usage] of entries) {
        const id = modelId(key)
        const row = usageRow(false, id, usage, entries.length === 1 ? event.total_cost_usd : null)
        if (event.is_error && !row.totalTokens && !row.costUsd && !row.inputTokens && !row.outputTokens) continue
        breakdown.set(id, row)
      }
    }
    if (breakdown.size) return
    const row = usageRow(codex, model, event.usage ?? {}, event.total_cost_usd)
    if (event.is_error && !row.totalTokens && !row.costUsd && !row.inputTokens && !row.outputTokens) return
    const previous = turns.get(model)
    if (previous) {
      for (const key of ['inputTokens', 'outputTokens', 'totalTokens']) row[key] = add(previous[key], row[key])
      // Claude's total_cost_usd is also cumulative.
      if (codex) {
        row.costUsd = previous.costUsd === null || row.costUsd === null ? null : previous.costUsd + row.costUsd
        if (row.costUsd === null) row.costType = null
      }
    }
    turns.set(model, row)
  }
  function report(callback) {
    const rows = breakdown.size ? breakdown : turns
    for (const row of rows.values()) {
      if (!codex && !breakdown.size && rows.size > 1) {
        // An aggregate USD figure cannot be split reliably between models.
        row.costUsd = row.costType = null
      }
      callback(row)
    }
  }
  return { observe, report }
}

// Only static activity labels reach the UI. Tool inputs, output, reasoning and stderr stay private.
function activity(event) {
  if (event.type === 'turn.started' || (event.type === 'system' && event.subtype === 'init')) return 'Working'
  if (event.type === 'item.started' && event.item?.type === 'command_execution') return 'Running a command'
  if (event.item?.type === 'file_change') return 'Editing files'
  if (event.type === 'assistant' && Array.isArray(event.message?.content)) {
    const tool = event.message.content.find(part => part?.type === 'tool_use')
    if (tool) return ['Edit', 'Write'].includes(tool.name) ? 'Editing files' : 'Reading files'
  }
}

export async function runCLI({ provider, prompt, model, cwd, signal, writable = false, onActivity, onUsage }) {
  signal?.throwIfAborted()
  if (!cwd || !isAbsolute(cwd)) throw new Error('Choose a project folder.')
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Enter a task.')
  if (model && (typeof model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,199}(?:\[1m\])?$/.test(model))) {
    throw new Error('Invalid model name.')
  }
  const spec = cli(provider)
  if (!spec.command) throw Error(spec.name + ' CLI not found.')
  const codex = provider === 'codex'
  const usage = onUsage && usageTracker(codex, model)
  const args = codex
    ? ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config',
      '--no-subagents', '--no-read-memories', '--web-search', 'disabled',
      '--sandbox', writable ? 'workspace-write' : 'read-only']
    : ['-p', '--verbose', '--output-format', 'stream-json', '--no-session-persistence',
      '--strict-mcp-config', '--setting-sources', 'user', '--disable-slash-commands',
      '--permission-mode', writable ? 'acceptEdits' : 'dontAsk',
      '--tools', writable ? 'Read,Glob,Grep,Edit,Write' : 'Read,Glob,Grep']
  if (model) args.push('--model', model)
  if (codex) args.push('-')

  return new Promise((resolve, reject) => {
    const child = spawn(spec.command, [...spec.prefix, ...args], { cwd, env: spec.env, detached: posix, windowsHide: true })
    let buffer = '', answer = '', lastActivity = ''
    let complete = false, failure, hint, killTimer

    function kill(kind) {
      if (!child.pid) return
      try { posix ? process.kill(-child.pid, kind) : child.kill(kind) } catch { /* already closed */ }
    }
    function stop(reason) {
      if (failure) return
      failure = reason
      kill('SIGTERM')
      killTimer = setTimeout(() => kill('SIGKILL'), 1500).unref()
    }
    function cancel() { stop(signal.reason || new DOMException('Stopped', 'AbortError')) }
    signal?.addEventListener('abort', cancel, { once: true })

    function noteError(text) {
      if (hint?.code !== 'AUTH_FAILED') hint = errorHint(text, spec) || hint
    }

    function consume(line) {
      if (!line || failure) return
      let event
      try { event = JSON.parse(line) } catch { return }
      if (!event || typeof event !== 'object') return
      usage?.observe(event)
      const label = activity(event)
      if (label && label !== lastActivity) {
        lastActivity = label
        try { onActivity?.(label) } catch (err) { stop(err) }
      }
      if (codex) {
        if (event.type === 'item.completed' && event.item?.type === 'agent_message' && event.item.phase !== 'commentary') {
          answer = event.item.text
        }
        if (event.type === 'turn.completed') complete = true
        if (event.type === 'turn.failed' || event.type === 'error') {
          complete = false
          noteError(event.error?.message || event.message || '')
        }
      } else if (event.type === 'assistant' && event.error) {
        noteError(event.error)
      } else if (event.type === 'result') {
        complete = event.subtype === 'success' && !event.is_error
        if (complete) answer = event.result
        else noteError(event.result || event.errors || '')
      }
    }

    child.stdout.setEncoding('utf8').on('data', chunk => {
      if (failure) return
      buffer += chunk
      let index
      while ((index = buffer.indexOf('\n')) !== -1) {
        consume(buffer.slice(0, index))
        buffer = buffer.slice(index + 1)
      }
      if (buffer.length > 8 * 1024 * 1024) stop(new Error('Tool output is too large. Try a smaller task.'))
    })
    child.stderr.setEncoding('utf8').on('data', noteError)
    child.once('error', () => stop(new Error('Could not start ' + spec.name + '. Check the installation and project folder.')))
    child.stdin.on('error', err => { if (err.code !== 'EPIPE') stop(new Error('Could not send the task.')) })
    child.once('close', code => {
      signal?.removeEventListener('abort', cancel)
      consume(buffer)
      clearTimeout(killTimer)
      try { usage?.report(onUsage) } catch (error) { return reject(error) }
      if (failure) return reject(failure)
      if (code !== 0 || !complete) return reject(hint || new Error(spec.name + ' failed. Check your login, model, and project folder.'))
      if (typeof answer !== 'string' || !answer.trim()) return reject(new Error(spec.name + ' returned no text.'))
      resolve(answer.trim())
    })
    child.stdin.end(prompt)
  })
}
