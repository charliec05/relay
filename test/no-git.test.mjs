import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { applyFiles, createWorkspace, inspectWorkspace, readContext, readFiles } from '../server/workspace.mjs'

async function withoutGit(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'relay-no-git-')))
  const previous = process.env.PATH
  process.env.PATH = root
  t.after(async () => {
    if (previous === undefined) delete process.env.PATH
    else process.env.PATH = previous
    await rm(root, { recursive: true, force: true })
  })
  return root
}

test('blank chats can create, reopen and edit files without Git', async t => {
  const root = await withoutGit(t)
  const ws = await createWorkspace({ dir: join(root, 'chat') })
  const path = 'notes/draft.md'
  assert.equal(ws.plain, true)
  assert.match(await readContext(ws), /without Git/)
  await applyFiles(ws, [{ path, content: 'Draft' }])
  const restored = JSON.parse(JSON.stringify(ws))
  assert.match(await readFiles(restored, [path]), /Draft/)
  await applyFiles(restored, [{ path, content: 'Reviewed' }])
  assert.match(await readFiles(restored, [path]), /Reviewed/)
  assert.match((await inspectWorkspace(restored)).diff, /Open the folder/)
  await assert.rejects(createWorkspace({ dir: join(root, 'other'), project: ws.cwd }), /Install Git/)
  await assert.rejects(createWorkspace({ dir: ws.cwd }), /empty/)
})

test('plain folders reject private paths, links, unverified ignores and changed metadata', async t => {
  const root = await withoutGit(t)
  const ws = await createWorkspace({ dir: join(root, 'chat') })
  const write = (path, content = 'Hello') => applyFiles(ws, [{ path, content }])
  await assert.rejects(write('../outside'), /unsafe/)
  await assert.rejects(write('.env'), /private/)
  await assert.rejects(write('note', 'password=abcdefgh'), /credentials/)
  if (process.platform !== 'win32') {
    await symlink(root, join(ws.cwd, 'link'))
    await assert.rejects(write('link/file'), /regular directory/)
  }
  await write('folder/note', 'Private')
  await writeFile(join(ws.cwd, 'folder/.gitignore'), 'note')
  await assert.rejects(write('folder/note'), /ignore rules/)
  assert.doesNotMatch(await readFiles(ws, ['folder/note']), /Private/)
  await mkdir(join(ws.cwd, '.git'))
  await assert.rejects(write('other'), /workspace has changed/)
})

test('a failing or broken Git executable does not enable plain mode', { skip: process.platform === 'win32' }, async t => {
  const root = await withoutGit(t)
  const git = join(root, 'git')
  await writeFile(git, '#!/bin/sh\nexit 13\n', { mode: 0o700 })
  await assert.rejects(createWorkspace({ dir: join(root, 'error') }), { code: 13 })
  await writeFile(git, '#!/nonexistent-interpreter\n')
  await assert.rejects(createWorkspace({ dir: join(root, 'broken') }))
})
