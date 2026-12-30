import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { manifestBytes } from '../desktop/preview-manifest.cjs'
import { createPreviewUpdates } from '../desktop/preview-updates.cjs'
import { createDownloader } from '../desktop/preview-download.cjs'

const content = Buffer.from('temporary sample package')
const hash = createHash('sha256').update(content).digest('hex')
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const key = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
const names = ['x64.dmg', 'arm64.dmg', 'universal.dmg', 'x64.exe', 'arm64.exe', 'x86_64.AppImage', 'arm64.AppImage']

async function setup(t, opts = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'relay-updates-'))
  const version = '0.2.10'
  const info = { version, repo: 'charliec05/relay', schema: 1, channel: 'preview',
    files: names.map(n => ({ name: 'Relay-' + version + '-' + n, sha256: hash, size: content.length })) }
  info.signature = sign(null, manifestBytes(info), privateKey).toString('base64')
  const jobs = { active: false }
  const events = []
  const requests = []
  const app = {
    isPackaged: true, getVersion: () => '0.2.9', getPath: () => dir,
    quit: () => requests.push('quit')
  }
  const controller = createPreviewUpdates({
    app, key, platform: 'darwin', arch: 'arm64', busy: () => jobs.active,
    notify: state => events.push(state), readFeed: async () => info,
    async download(url, path, size, progress) {
      requests.push({ url, path, size })
      progress(52)
      await writeFile(path, content)
    },
    openPath: async path => { requests.push(path); return '' },
    ...opts
  })
  t.after(async () => {
    controller.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  return { ...controller, jobs, requests, events, info, app }
}

test('preview checks are separate from download and OS approval', async t => {
  const { action, requests, events, jobs } = await setup(t)
  await action('install')
  await action('download')
  assert.equal((await action('check')).status, 'available')
  assert.equal(requests.length, 0)
  await Promise.all([action('download'), action('download')])
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, 'https://github.com/charliec05/relay/releases/download/preview-0.2.10/Relay-0.2.10-arm64.dmg')
  assert.ok(events.some(e => e.percent === 52))
  jobs.active = true
  assert.match((await action('install')).message, /running tasks/)
  assert.equal(requests.length, 1)
  jobs.active = false
  assert.equal((await action('install')).status, 'installing')
  assert.deepEqual(requests.slice(1), [requests[0].path, 'quit'])
})

test('signed Windows installer hash is checked again before handing it to the OS', async t => {
  const { action, requests } = await setup(t, { platform: 'win32' })
  await action('check')
  assert.equal((await action('download')).status, 'downloaded')
  assert.match(requests[0].url, /-arm64\.exe$/)
  await writeFile(requests[0].path, Buffer.alloc(content.length))
  assert.equal((await action('install')).status, 'error')
  assert.equal(requests.length, 1)
  await action('check')
  assert.equal((await action('download')).status, 'downloaded')
  assert.equal(requests.length, 2)
})

test('same or older previews, bad signatures and corrupt downloads cannot start installers', async t => {
  const { action, app, info, requests } = await setup(t, {
    download: async (_, path) => writeFile(path, Buffer.alloc(content.length))
  })
  for (const version of ['0.2.10', '0.3.0']) {
    app.getVersion = () => version
    const isolated = await setup(t, { app })
    assert.equal((await isolated.action('check')).status, 'current')
    await isolated.action('download')
    assert.deepEqual(isolated.requests, [])
  }
  await action('check')
  assert.equal((await action('download')).status, 'error')
  info.files[0].size++
  assert.equal((await action('check')).status, 'error')
  await action('install')
  assert.deepEqual(requests, [])
})

test('Linux only hands a verified package to the AppImage installer', async t => {
  let installed
  const { action } = await setup(t, { platform: 'linux', arch: 'x64', appImage: '/test/Relay.AppImage',
    installLinux: async ({ target, file }) => { installed = { target, file } } })
  await action('check')
  await action('download')
  assert.equal(installed, undefined)
  await action('install')
  assert.equal(installed.target, '/test/Relay.AppImage')
  assert.equal(installed.file.name, 'Relay-0.2.10-x86_64.AppImage')
  assert.equal(installed.file.sha256, hash)
})

test('isolated Electron session refuses unrelated downloads, external redirects and oversized files', async () => {
  const session = new EventEmitter()
  let before
  session.webRequest = { onBeforeRequest(fn) { before = fn } }
  session.downloadURL = () => {}
  const download = createDownloader(session)
  const url = 'https://github.com/charliec05/relay/releases/download/preview-0.2.10/Relay-0.2.10-x64.exe'
  for (const [chain, size] of [[[url, 'https://example.org/other'], 2], [[url], 100]]) {
    const op = download(url, 'test', 5, () => {}, new AbortController().signal)
    before({ url: 'http://release-assets.githubusercontent.com/file' }, opts => assert.ok(opts.cancel))
    before({ url: 'https://release-assets.githubusercontent.com/file' }, opts => assert.ok(!opts.cancel))
    let cancelled = false
    session.emit('will-download', { preventDefault() { cancelled = true } },
      { getURLChain: () => chain, getTotalBytes: () => size })
    assert.ok(cancelled)
    await assert.rejects(op, /interrupted/)
  }
})
