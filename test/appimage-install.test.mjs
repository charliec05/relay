import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, linkSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync,
  rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { installAppImage } from '../desktop/appimage-install.cjs'

const posix = { skip: process.platform === 'win32' }
// Deliberately invalid executables with only the two required file markers.
const header = Buffer.from('7f454c4602010100414902', 'hex')
const old = Buffer.concat([header, Buffer.from('original')])
const next = Buffer.concat([header, Buffer.alloc(200_000, 37)])
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay install-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const target = join(dir, 'Relay (personal).AppImage')
  const downloaded = join(dir, 'download')
  const file = { name: 'Relay-1.2.3-x86_64.AppImage', size: next.length, sha256: hash(next) }
  writeFileSync(target, old, { mode: 0o700 })
  writeFileSync(downloaded, next, { mode: 0o600 })
  const calls = []
  const app = {
    relaunch(options) { calls.push(options) },
    quit() { calls.push('quit') }
  }
  const install = options => installAppImage({ app, target, downloaded, file, busy: () => false, ...options })
  const clean = () => assert.deepEqual(readdirSync(dir).filter(name => name.startsWith('.relay-update-')), [])
  return { app, calls, clean, dir, downloaded, file, install, target }
}

test('both Linux builds keep the target path and permissions and restart after orderly shutdown', posix, async t => {
  for (const arch of ['x86_64', 'arm64']) {
    const { target, calls, clean, downloaded, file, install } = fixture(t)
    file.name = 'Relay-1.2.3-' + arch + '.AppImage'
    await install()
    assert.deepEqual(calls, [{ execPath: target, args: [] }, 'quit'])
    assert.deepEqual(readFileSync(target), next)
    assert.deepEqual(readFileSync(downloaded), next)
    assert.equal(statSync(target).mode & 0o7777, 0o700)
    clean()
  }
})

test('invalid downloads and unsafe destinations leave the original intact', posix, async t => {
  const { target, calls, clean, dir, downloaded, file, install } = fixture(t)
  const other = join(dir, 'alias')
  symlinkSync(target, other)
  await assert.rejects(install({ target: other }))
  unlinkSync(other)
  linkSync(target, other)
  await assert.rejects(install())
  unlinkSync(other)
  symlinkSync(downloaded, other)
  await assert.rejects(install({ downloaded: other }))
  await assert.rejects(install({ downloaded: target }))
  await assert.rejects(install({ target: 'relative.AppImage' }))
  for (const overrides of [{ size: next.length + 1 }, { sha256: hash(old) }, { name: 'foreign.exe' }]) {
    await assert.rejects(install({ file: { ...file, ...overrides } }))
  }
  for (const mode of [0o500, 0o600, 0o777, 0o4700]) {
    chmodSync(target, mode)
    await assert.rejects(install())
  }
  assert.deepEqual(readFileSync(target), old)
  assert.deepEqual(calls, [])
  clean()
})

test('busy work blocks installation before staging and immediately before the swap', posix, async t => {
  for (const busyAt of [1, 2]) {
    const { target, clean, calls, install } = fixture(t)
    let checks = 0
    await assert.rejects(install({ busy: async () => ++checks === busyAt }), { code: 'RELAY_BUSY' })
    assert.equal(checks, busyAt)
    assert.deepEqual(readFileSync(target), old)
    assert.deepEqual(calls, [])
    clean()
  }
})

test('edits and replacement of either file during staging prevent the swap', posix, async t => {
  for (const change of ['edit', 'replace', 'staged']) {
    const { target, calls, clean, dir, install } = fixture(t)
    let checks = 0
    const replacement = Buffer.from('other contents')
    await assert.rejects(install({ busy() {
      if (++checks === 2) {
        if (change === 'edit') writeFileSync(target, replacement)
        if (change === 'replace') {
          const other = join(dir, 'other')
          writeFileSync(other, replacement)
          renameSync(other, target)
        }
        if (change === 'staged') {
          const temp = readdirSync(dir).find(name => name.startsWith('.relay-update-'))
          writeFileSync(join(dir, temp, 'next'), replacement)
        }
      }
      return false
    } }), /changed/)
    assert.deepEqual(readFileSync(target), change === 'staged' ? old : replacement)
    assert.deepEqual(calls, [])
    clean()
  }
})

test('relaunch strips outgoing mount paths and restores the original on a helper error', posix, async t => {
  const { target, app, calls, clean, install } = fixture(t)
  const env = { APPDIR: '/tmp/mount', APPIMAGE: target, APPIMAGE_EXIT_AFTER_INSTALL: '1',
    LD_LIBRARY_PATH: '/tmp/mount/usr/lib:/usr/lib', GSETTINGS_SCHEMA_DIR: '/tmp/mount/usr/share/glib',
    ELECTRON_DISABLE_SANDBOX: '1', PATH: '/tmp/mount:/tmp/mount/usr/sbin:/usr/bin' }
  const restore = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
  t.after(() => {
    for (const [key, value] of Object.entries(restore)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  Object.assign(process.env, env)
  for (const error of [false, true]) {
    app.relaunch = () => {
      assert.deepEqual(readFileSync(target), next)
      for (const key of ['APPIMAGE', 'APPDIR', 'APPIMAGE_EXIT_AFTER_INSTALL', 'ELECTRON_DISABLE_SANDBOX', 'GSETTINGS_SCHEMA_DIR']) {
        assert.equal(process.env[key], undefined)
      }
      assert.equal(process.env.PATH, '/usr/bin')
      assert.equal(process.env.LD_LIBRARY_PATH, '/usr/lib')
      if (error) throw Error('failed helper')
      return false
    }
    await assert.rejects(install(), /helper/)
    for (const [key, value] of Object.entries(env)) assert.equal(process.env[key], value)
    assert.deepEqual(readFileSync(target), old)
    assert.deepEqual(calls, [])
    clean()
  }
})
