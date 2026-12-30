import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const MAX_BYTES = 128 * 1024
const MAX_DIFF = 128_000
const MAX_FILES = 100

class GitUnavailable extends Error {}

async function unconfiguredAppleGit(cwd) {
  if (process.platform !== 'darwin') return false
  // Calling Apple's Git stub on a fresh Mac would open the developer tools installer.
  for (const dir of (process.env.PATH ?? '/usr/bin:/bin').split(delimiter)) {
    const file = resolve(cwd, dir, 'git')
    if (file === '/usr/bin/git') {
      try {
        await run('/usr/bin/xcode-select', ['-p'], { timeout: 3000, env: { ...process.env, LC_ALL: 'C' } })
      } catch (error) {
        return /unable to get active developer directory|no active developer directory/i.test(error.stderr)
      }
      return false
    }
    if (await lstat(file).catch(() => null)) return false
  }
  return false
}

async function missingGit(cwd) {
  // ENOENT can also mean a missing cwd or an installed Git with a broken interpreter.
  if (!(await lstat(cwd).catch(missing))?.isDirectory()) return false
  const windows = process.platform === 'win32'
  const dirs = (process.env.PATH ?? '/usr/bin:/bin').split(delimiter)
  if (windows) dirs.unshift(cwd)
  for (const dir of dirs) {
    for (const name of windows ? ['git.exe', 'git.com', 'git'] : ['git']) {
      if (await lstat(resolve(cwd, dir, name)).catch(missing)) return false
    }
  }
  return true
}

async function git(cwd, args, partial = false) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  env.GIT_TERMINAL_PROMPT = '0'
  env.GIT_NO_LAZY_FETCH = '1'
  const flags = ['--no-optional-locks', '--no-pager', '-c', 'core.hooksPath=/dev/null',
    '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false']
  try {
    const { stdout } = await run('git', [...flags, ...args], {
      cwd, env, timeout: 60_000, maxBuffer: 2 * 1024 * 1024, encoding: 'buffer'
    })
    return { text: stdout.toString('utf8'), truncated: false }
  } catch (error) {
    if (partial && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      return { text: error.stdout.toString('utf8'), truncated: true }
    }
    if (error.code === 'ENOENT' && error.path === 'git' && await missingGit(cwd)) {
      throw new GitUnavailable('Install Git to use a project or review Git changes.')
    }
    if (error.code === 'ENOENT') throw new Error('Check that Git is installed and the workspace folder exists.')
    throw error
  }
}

async function canonicalParent(dir) {
  const parent = await realpath(dir).catch(missing)
  if (parent) return parent
  return join(await canonicalParent(dirname(dir)), basename(dir))
}

export async function createWorkspace({ dir, project = '' }) {
  if (!isAbsolute(dir) || (project && !isAbsolute(project))) throw new Error('Enter an absolute path.')
  dir = resolve(dir)
  const cwd = join(await canonicalParent(dirname(dir)), basename(dir))
  const existing = await lstat(cwd).catch(missing)
  if (existing && (!existing.isDirectory() || (await readdir(cwd)).length)) {
    throw new Error('Choose an empty workspace folder.')
  }
  if (project) {
    let base
    try {
      project = await realpath(project)
      const root = (await git(project, ['rev-parse', '--show-toplevel'])).text.trimEnd()
      if (await realpath(root) !== project) throw new Error()
      base = (await git(project, ['rev-parse', '--verify', 'HEAD^{commit}'])).text.trim()
    } catch (error) {
      if (error instanceof GitUnavailable) throw error
      throw new Error('Choose the root of a Git repository with at least one commit.')
    }
    if (cwd === project || cwd.startsWith(project + sep)) throw new Error('Choose a workspace folder outside the original project.')
    const branch = 'relay/' + randomUUID().slice(0, 12)
    await mkdir(dirname(cwd), { recursive: true, mode: 0o700 })
    await git(project, ['worktree', 'add', '--quiet', '-b', branch, cwd, base])
    return { cwd, project, branch, base }
  }
  if (!existing) await mkdir(cwd, { recursive: true, mode: 0o700 })
  try {
    if (await unconfiguredAppleGit(cwd)) throw new GitUnavailable('No active Apple developer tools.')
    await git(cwd, ['init', '--quiet', '-b', 'main'])
  } catch (error) {
    if (!(error instanceof GitUnavailable) || (await readdir(cwd)).length) throw error
    return { cwd, project: '', branch: 'Local folder (no Git)', base: null, plain: true }
  }
  await git(cwd, ['-c', 'user.name=Relay', '-c', 'user.email=relay@localhost', 'commit',
    '--no-gpg-sign', '--allow-empty', '-q', '-m', 'Start Relay workspace'])
  const base = (await git(cwd, ['rev-parse', '--verify', 'HEAD'])).text.trim()
  return { cwd, project: '', branch: 'main', base }
}

function missing(error) {
  if (error.code !== 'ENOENT') throw error
  return null
}

const privateName = /(^|[._-])(secrets?|credentials?|passwords?|passwd|api[_-]?keys?|private[_-]?keys?|access[_-]?tokens?|service[_-]?accounts?|id_(rsa|ed25519|dsa|ecdsa)|env)([._-]|$)|\.(pem|key|pfx|p12|jks|kdbx|sqlite3?|db)$/i
const privateText = /-----BEGIN [^-]*PRIVATE KEY-----|(?:api[_-]?key|access[_-]?token|secret|password|authorization)["']?\s*[:=]\s*["']?[^\s"']{8,}|\b(?:sk-|gh[pousr]_|AKIA)[a-zA-Z0-9_-]{16,}/i

function allowed(path) {
  if (typeof path !== 'string' || path.length > 512 || isAbsolute(path)) return false
  const parts = path.normalize('NFKC').split('/')
  return parts.length <= 30 && parts.every(part => part && part === part.trim()
    && !part.startsWith('.') && !part.endsWith('.') && !/[\\:\p{Cc}\p{Cf}\uFFFD]/u.test(part)
    && !/^(node_modules|vendor|con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)
    && !privateName.test(part))
}

async function rootOf({ cwd, project, base, plain }) {
  if (!isAbsolute(cwd) || await realpath(cwd) !== cwd || !(await lstat(cwd)).isDirectory()) {
    throw new Error('The workspace folder has changed.')
  }
  const dotGit = await lstat(join(cwd, '.git')).catch(missing)
  if (plain) {
    if (project !== '' || base !== null || dotGit) throw new Error('The local workspace has changed.')
    return cwd
  }
  if (!dotGit?.isFile() && !dotGit?.isDirectory()) throw new Error('The Git metadata for this workspace has changed.')
  return cwd
}

// Check every component. O_NOFOLLOW alone protects only the final filename.
async function target(cwd, path, create = false) {
  if (!allowed(path)) throw new Error('This path is unsafe or may contain private information.')
  const parts = path.split('/')
  let dir = cwd
  for (const part of parts.slice(0, -1)) {
    dir = join(dir, part)
    if (create) await mkdir(dir).catch(error => { if (error.code !== 'EEXIST') throw error })
    const stat = await lstat(dir).catch(missing)
    if (!stat) break
    if (!stat.isDirectory() || await lstat(join(dir, '.git')).catch(missing)) {
      throw new Error('Each parent folder must be a regular directory. Links and nested repositories are blocked.')
    }
  }
  const file = resolve(cwd, path)
  const stat = await lstat(file).catch(missing)
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Choose a regular file without links.')
  return { file, stat }
}

async function checkVisible({ cwd, plain }, path) {
  if (plain) {
    // Without Git we cannot evaluate ignore rules. Block the whole affected subtree.
    let dir = cwd
    for (const part of path.split('/')) {
      if (await lstat(join(dir, '.gitignore')).catch(missing)) throw new Error('Git is required to verify ignore rules.')
      dir = join(dir, part)
    }
    return
  }
  try {
    await git(cwd, ['check-ignore', '-q', '--', path])
  } catch (error) {
    if (error.code === 1) return
    throw new Error('Could not verify file access.')
  }
  throw new Error('Files ignored by Git are off limits.')
}

async function readText(file) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BYTES) throw new Error('Choose a regular file up to 128 KiB.')
    const buffer = Buffer.alloc(MAX_BYTES + 1)
    const { bytesRead } = await handle.read(buffer)
    if (bytesRead > MAX_BYTES || bytesRead !== stat.size) throw new Error('The file size changed while reading.')
    const text = buffer.toString('utf8', 0, bytesRead)
    if (/[\0\uFFFD]/.test(text) || privateText.test(text)) throw new Error('Binary files and files that may contain credentials are blocked.')
    return text
  } finally {
    await handle.close()
  }
}

export async function readFiles(workspace, paths) {
  if (!Array.isArray(paths) || paths.length > 10) throw new Error('Read up to 10 files at a time.')
  const cwd = await rootOf(workspace)
  let result = ''
  for (const path of paths) {
    try {
      const { file } = await target(cwd, path)
      await checkVisible(workspace, path)
      result += '\n--- ' + path + ' ---\n' + await readText(file) + '\n'
    } catch {
      result += '\n[Could not read ' + (allowed(path) ? path : 'restricted path') + ']\n'
    }
    if (result.length > 20_000) return result.slice(0, 19_980) + '\n[Truncated]\n'
  }
  return result
}

export async function applyFiles(workspace, files) {
  if (!Array.isArray(files) || files.length > 10) throw new Error('Write up to 10 files at a time.')
  const cwd = await rootOf(workspace)
  const names = new Set()
  let bytes = 0
  for (const entry of files) {
    const { path, content } = entry ?? {}
    if (typeof content !== 'string' || content.includes('\0') || privateText.test(content)) {
      throw new Error('Only text files without credentials are allowed.')
    }
    if ((bytes += Buffer.byteLength(content)) > MAX_BYTES) throw new Error('Keep each batch of changes within 128 KiB.')
    const { file, stat } = await target(cwd, path)
    const key = path.normalize('NFKC').toLowerCase()
    for (const other of names) {
      if (key === other || key.startsWith(other + '/') || other.startsWith(key + '/')) {
        throw new Error('Two file paths in this batch conflict.')
      }
    }
    names.add(key)
    await checkVisible(workspace, path)
    if (stat) await readText(file)
  }

  // Validate the whole batch before writing. Rename keeps each replacement atomic.
  for (const { path, content } of files) {
    const { file, stat } = await target(cwd, path, true)
    const tmp = join(dirname(file), '.relay-' + randomUUID())
    try {
      await writeFile(tmp, content, { flag: 'wx', mode: stat ? stat.mode & 0o777 : 0o644 })
      await rename(tmp, file)
    } finally {
      await rm(tmp, { force: true })
    }
  }
  return files.map(file => file.path)
}

// --raw, --numstat and --patch describe the same files in the same order.
// Keep rename detection off so a private previous filename cannot appear as a source.
function trackedChanges(text) {
  const boundary = text.indexOf('\0\0')
  if (boundary < 0) return []
  const records = text.slice(0, boundary).split('\0')
  // File type changes may produce multiple patches. Match their actual Git
  // headers instead of relying on positions when filtering private paths.
  const patches = new Map(text.slice(boundary + 2).split(/(?<=\n)(?=diff --git )/)
    .map(patch => [patch.slice(0, patch.indexOf('\n')), patch]))
  const entries = []
  let i = 0
  while (records[i]?.startsWith(':')) {
    const modes = records[i++]
    entries.push({ path: records[i++], modes })
  }
  return entries.map(({ path, modes }) => {
    const [added, removed, name] = (records[i++] || '').split('\t')
    if (name !== path || !allowed(path) || !/^:(000000|100[0-7]{3}) (000000|100[0-7]{3}) /.test(modes)) return null
    const status = modes.at(-1)
    return {
      file: { path, status, additions: Number(added) || 0, deletions: Number(removed) || 0 },
      patch: patches.get('diff --git a/' + path + ' b/' + path) ?? ''
    }
  })
}

function newPatch(path, text) {
  const lines = text ? text.replace(/\n$/, '').split('\n') : []
  const file = { path, status: 'A', additions: lines.length, deletions: 0 }
  let patch = 'diff --git a/' + path + ' b/' + path + '\nnew file mode 100644\n'
  if (lines.length) {
    patch += '--- /dev/null\n+++ b/' + path + '\n@@ -0,0 +1,' + lines.length + ' @@\n+' + lines.join('\n+') + '\n'
    if (!text.endsWith('\n')) patch += '\\ No newline at end of file\n'
  }
  return { file, patch }
}

export async function inspectWorkspace(workspace) {
  const cwd = await rootOf(workspace)
  if (workspace.plain) {
    return { files: [], diff: 'Git was unavailable when this chat started. Open the folder to review files.', truncated: false }
  }
  if (!/^(?:[\da-f]{40}|[\da-f]{64})$/i.test(workspace.base)) throw new Error('Invalid base commit.')
  const [changed, others] = await Promise.all([
    git(cwd, ['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color',
      '--src-prefix=a/', '--dst-prefix=b/', '--submodule=short', '--numstat', '--raw', '--patch',
      '-z', workspace.base, '--'], true),
    git(cwd, ['ls-files', '--others', '--exclude-standard', '-z'], true)
  ])
  const files = new Map()
  let diff = ''
  let truncated = changed.truncated || others.truncated
  function append({ file, patch }) {
    files.set(file.path, file)
    if (!patch || privateText.test(patch)) {
      truncated = true
      return
    }
    if (patch.length > MAX_DIFF - diff.length) truncated = true
    diff += patch.slice(0, MAX_DIFF - diff.length)
  }
  for (const entry of trackedChanges(changed.text)) {
    if (files.size >= MAX_FILES) { truncated = true; break }
    if (entry) append(entry)
    else truncated = true
  }
  let attempted = files.size
  for (const path of others.text.split('\0').slice(0, -1)) {
    if (!allowed(path)) { truncated = true; continue }
    if (attempted++ >= MAX_FILES) { truncated = true; break }
    try {
      const { file } = await target(cwd, path)
      const text = await readText(file).catch(() => null)
      if (text === null) append({ file: { path, status: 'A', additions: 0, deletions: 0 } })
      else append(newPatch(path, text))
    } catch {
      truncated = true
    }
  }
  return { files: [...files.values()], diff, truncated }
}

export async function readContext(workspace) {
  const cwd = await rootOf(workspace)
  if (workspace.plain) return 'Local folder without Git. Request files by name. Automatic listings and diffs are unavailable.'
  const [index, review] = await Promise.all([
    git(cwd, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], true),
    inspectWorkspace(workspace)
  ])
  const names = index.text.split('\0').slice(0, -1).filter(allowed).join('\n')
  const listing = names.length > 4000 || index.truncated ? names.slice(0, 4000) + '\n…' : names
  return ('Workspace files for reference\n' + listing + '\n\nChanges in this workspace\n' + review.diff).slice(0, 12_000)
}
