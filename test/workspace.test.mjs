import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { applyFiles, createWorkspace, inspectWorkspace, readContext, readFiles } from '../server/workspace.mjs'

async function temp(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'relay-workspace-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

function git(cwd, ...args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Relay Test',
    '-c', 'user.email=test@localhost', '-c', 'commit.gpgSign=false', ...args], { cwd, env, encoding: 'utf8' }).trimEnd()
}

test('scratch workspaces accept UTF-8 creates and replacements, with a clean, stable base', async t => {
  const dir = join(await temp(t), 'with spaces', 'empty')
  await mkdir(dir, { recursive: true })
  const ws = await createWorkspace({ dir })
  assert.equal(ws.cwd, dir)
  assert.equal(ws.project, '')
  assert.equal(git(dir, 'rev-parse', 'HEAD'), ws.base)
  assert.deepEqual(await inspectWorkspace(ws), { files: [], diff: '', truncated: false })
  const path = 'src/hello café.mjs'
  assert.deepEqual(await applyFiles(ws, [{ path, content: 'first\n' }]), [path])
  await applyFiles(ws, [{ path, content: 'Résumé\nsecond' }])
  assert.match(await readFiles(ws, [path]), /Résumé\nsecond/)
  const review = await inspectWorkspace(ws)
  assert.deepEqual(review.files, [{ path, status: 'A', additions: 2, deletions: 0 }])
  assert.match(review.diff, /\+Résumé\n\+second/)
  assert.equal(review.truncated, false)
  const context = await readContext(ws)
  assert.match(context, /src\/hello café\.mjs/)
  assert.match(context, /Résumé/)
  assert.equal(git(dir, 'ls-files'), '')
})

test('worktree starts at committed HEAD, leaves source alone and reports all change types', async t => {
  const root = await temp(t)
  const project = join(root, 'project')
  await createWorkspace({ dir: project })
  await writeFile(join(project, 'update'), 'original\n')
  await writeFile(join(project, 'remove'), 'original\n')
  git(project, 'add', '.')
  git(project, 'commit', '-qm', 'seed')
  await writeFile(join(project, 'update'), 'local uncommitted\n')
  const source = git(project, 'status', '--porcelain')
  const cwd = join(root, 'workspace')
  const ws = await createWorkspace({ dir: cwd, project })
  assert.equal(git(cwd, 'branch', '--show-current'), ws.branch)
  assert.match(ws.branch, /^relay\//)
  assert.equal(await readFile(join(cwd, 'update'), 'utf8'), 'original\n')
  await writeFile(join(cwd, 'update'), 'first\n')
  git(cwd, 'commit', '-qam', 'modify')
  await writeFile(join(cwd, 'update'), 'second\nthird\n')
  await writeFile(join(cwd, 'staged'), 'added\n')
  git(cwd, 'add', 'staged')
  await rm(join(cwd, 'remove'))
  await writeFile(join(cwd, 'untracked'), 'added\n')
  const status = git(cwd, 'status', '--porcelain')
  const indexPath = git(cwd, 'rev-parse', '--git-path', 'index')
  const index = await readFile(indexPath)
  const review = await inspectWorkspace(ws)
  assert.deepEqual(await readFile(indexPath), index)
  assert.deepEqual(review.files, [
    { path: 'remove', status: 'D', additions: 0, deletions: 1 },
    { path: 'staged', status: 'A', additions: 1, deletions: 0 },
    { path: 'update', status: 'M', additions: 2, deletions: 1 },
    { path: 'untracked', status: 'A', additions: 1, deletions: 0 }
  ])
  assert.match(review.diff, /-original/)
  assert.match(review.diff, /\+second\n\+third/)
  assert.equal(git(cwd, 'status', '--porcelain'), status)
  assert.equal(git(project, 'status', '--porcelain'), source)
  assert.equal(git(project, 'branch', '--show-current'), 'main')
  assert.equal(await readFile(join(project, 'update'), 'utf8'), 'local uncommitted\n')
})

test('batch validation rejects traversal, link targets, secrets and ignored files before changing any files', async t => {
  const root = await temp(t)
  const cwd = join(root, 'repo')
  const ws = await createWorkspace({ dir: cwd })
  const outside = join(root, 'outside')
  await writeFile(outside, 'never expose')
  await symlink(root, join(cwd, 'linkdir'))
  await symlink(outside, join(cwd, 'linkfile'))
  await link(outside, join(cwd, 'hardlink'))
  await writeFile(join(cwd, '.env'), 'never expose')
  await writeFile(join(cwd, '.gitignore'), 'ignored\n')
  await writeFile(join(cwd, 'ignored'), 'never expose')
  await writeFile(join(cwd, 'notes.txt'), 'api_key = "never-expose"')
  const blocked = ['linkdir/outside', 'linkfile', 'hardlink', '../outside', outside, 'src/../../outside',
    'a\\..\\outside', 'a/../outside', 'a/./b', 'a//b', 'a\n', 'a\0', 'foo/.env', 'keys/private.pem',
    '.env', '.ENV.prod', '.git/config', 'nested/.Git/HEAD', 'credentials.json', 'ignored', 'notes.txt']
  for (const path of blocked) {
    await assert.rejects(applyFiles(ws, [{ path: 'sentinel', content: 'unsafe' }, { path, content: 'overwrite' }]))
    assert.doesNotMatch(await readFiles(ws, [path]), /never[ -]expose/)
  }
  assert.equal((await readdir(cwd)).includes('sentinel'), false)
  assert.equal(await readFile(outside, 'utf8'), 'never expose')
  await assert.rejects(applyFiles(ws, [{ path: 'a', content: '' }, { path: 'a/b', content: '' }]))
  await assert.rejects(applyFiles(ws, [{ path: 'a', content: 'x'.repeat(131073) }]))
  await assert.rejects(applyFiles(ws, [{ path: 'a', content: 'x\0' }]))
})

test('review and model context omit private paths, symlinks and sensitive text even after a commit', async t => {
  const root = await temp(t)
  const cwd = join(root, 'repo')
  const ws = await createWorkspace({ dir: cwd })
  await writeFile(join(cwd, '.env.local'), 'sensitive-one')
  await writeFile(join(cwd, 'secret.json'), 'sensitive-two')
  await writeFile(join(cwd, 'notes.md'), 'apiKey: "sensitive-three"')
  await writeFile(join(cwd, 'app.js'), 'ok\n')
  await symlink(join(root, 'sensitive-target'), join(cwd, 'symlink'))
  git(cwd, 'add', '.')
  git(cwd, 'commit', '-qm', 'seed')
  await writeFile(join(cwd, 'id_rsa'), 'sensitive-four')
  await writeFile(join(cwd, 'api-key.json'), 'sensitive-five')
  const review = await inspectWorkspace(ws)
  assert.equal(review.truncated, true)
  assert.match(review.diff, /\+ok/)
  assert.doesNotMatch(JSON.stringify(review), /sensitive|secret.json|\.env|id_rsa|api-key/)
  assert.doesNotMatch(await readContext(ws), /sensitive|secret.json|\.env|id_rsa|api-key/)
})

test('a symlink replacing a file cannot shift a private diff onto another public file', async t => {
  const root = await temp(t)
  const cwd = join(root, 'repo')
  await createWorkspace({ dir: cwd })
  await writeFile(join(cwd, 'alpha'), 'initial\n')
  git(cwd, 'add', 'alpha')
  git(cwd, 'commit', '-qm', 'seed')
  const ws = await createWorkspace({ dir: join(root, 'linked'), project: cwd })
  await rm(join(ws.cwd, 'alpha'))
  await symlink('/unavailable-private-target', join(ws.cwd, 'alpha'))
  await writeFile(join(ws.cwd, 'credentials.json'), 'private-value\n')
  await writeFile(join(ws.cwd, 'hello café.txt'), 'public-value\n')
  git(ws.cwd, 'add', '.')
  const review = await inspectWorkspace(ws)
  assert.doesNotMatch(review.diff, /private-target|private-value|credentials.json/)
  assert.match(review.diff, /public-value/)
})

test('context, reads, and diff are bounded and Git paths are validated', async t => {
  const root = await temp(t)
  const cwd = join(root, 'repo')
  const ws = await createWorkspace({ dir: cwd })
  const file = 'large.txt'
  await writeFile(join(cwd, file), 'a'.repeat(130_000))
  assert.ok((await readContext(ws)).length <= 12_000)
  assert.ok((await readFiles(ws, [file])).length <= 20_000)
  const { diff, truncated } = await inspectWorkspace(ws)
  assert.ok(diff.length <= 128_000)
  assert.equal(truncated, true)
  await assert.rejects(createWorkspace({ dir: cwd }))
  await assert.rejects(createWorkspace({ dir: join(root, 'other'), project: root }))
  await assert.rejects(createWorkspace({ dir: join(cwd, 'child', 'other'), project: cwd }))
  assert.equal((await readdir(cwd)).includes('child'), false)
  await assert.rejects(createWorkspace({ dir: 'relative' }))
  await assert.rejects(inspectWorkspace({ ...ws, base: '--help' }))
})
