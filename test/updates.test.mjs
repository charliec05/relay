import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createUpdates, manifestBytes } from '../desktop/updates.cjs'

const repo = 'example/relay-fixture'
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const key = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
const bytes = Buffer.from('offline installer fixture')
const sha512 = createHash('sha512').update(bytes).digest('base64')
const targets = {
  darwin: ['arm64.zip', 'x64.zip', 'arm64.dmg', 'x64.dmg'],
  linux: ['x86_64.AppImage'],
  win32: ['x64.exe']
}

function manifest(version = '1.0.10', platform = process.platform) {
  const files = targets[platform].map(suffix => ({ url: 'Relay-' + version + '-' + suffix, sha512, size: bytes.length }))
  const info = { version, tag: 'v' + version, files }
  info.relaySignature = sign(null, manifestBytes(repo, platform, info), privateKey).toString('base64')
  return info
}

async function fixture(t, { packaged = true, feed = {}, metadata = {}, release = manifest() } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'relay-update-'))
  const root = join(dir, 'app.asar')
  const app = { isPackaged: packaged, getVersion: () => '1.0.9', getAppPath: () => root }
  const updater = new EventEmitter()
  const file = join(dir, release.files[0].url)
  const calls = [], notifications = []
  const previous = process.env.APPIMAGE
  process.env.APPIMAGE = join(dir, 'Relay.AppImage')
  let controller
  t.after(async () => {
    controller?.dispose()
    if (previous === undefined) delete process.env.APPIMAGE
    else process.env.APPIMAGE = previous
    await rm(dir, { recursive: true, force: true })
  })
  await mkdir(root)
  await writeFile(join(root, 'package.json'), JSON.stringify({ relayRepo: repo, relayUpdatePublicKey: key, ...metadata }))
  if (feed !== null) await writeFile(join(dir, 'app-update.yml'), JSON.stringify({
    provider: 'github', owner: 'example', repo: 'relay-fixture', updaterCacheDirName: 'relay-updater',
    publisherName: ['Relay Test'], ...feed
  }))
  updater.setFeedURL = config => calls.push(['feed', config])
  updater.checkForUpdates = async () => {
    calls.push('check')
    return { isUpdateAvailable: true, updateInfo: release }
  }
  updater.downloadUpdate = async () => {
    calls.push('download')
    updater.emit('download-progress', { percent: 51.9 })
    await writeFile(file, bytes)
    return [file]
  }
  updater.quitAndInstall = (...args) => calls.push(['install', ...args])
  const jobs = { active: false }
  controller = createUpdates({ app, autoUpdater: updater, busy: () => jobs.active, notify: data => notifications.push(data) })
  return { ...controller, calls, updater, notifications, file, jobs, release }
}

test('inactive builds, missing keys and untrusted feeds stay offline', async t => {
  for (const options of [{ packaged: false }, { metadata: { relayUpdatePublicKey: '' } }, { feed: null },
    { feed: { owner: 'unexpected' } }, { feed: { host: 'elsewhere.invalid' } }, { feed: { protocol: 'http' } }]) {
    const { action, calls } = await fixture(t, options)
    assert.equal((await action('check')).status, 'unavailable')
    assert.deepEqual(calls, [])
  }
})

test('explicit download and install, serial operations and busy check', async t => {
  const { updater, calls, notifications, jobs, state, action, dispose } = await fixture(t)
  assert.equal(state().status, 'idle')
  assert.equal(updater.autoDownload, false)
  assert.equal(updater.autoInstallOnAppQuit, false)
  assert.equal(updater.allowDowngrade, false)
  assert.equal(updater.allowPrerelease, false)
  assert.equal(updater.disableWebInstaller, true)
  assert.deepEqual(calls, [['feed', { provider: 'github', owner: 'example', repo: 'relay-fixture' }]])
  await action('download')
  await action('install')
  await action('https://elsewhere.invalid')
  await Promise.all([action('check'), action('check')])
  assert.equal(state().status, 'available')
  assert.equal(state().version, '1.0.10')
  assert.deepEqual(calls.slice(1), ['check'])
  assert.equal((await action('download')).status, 'downloaded')
  assert.ok(notifications.some(data => data.percent === 51 && data.status === 'downloading'))
  jobs.active = true
  assert.match((await action('install')).message, /running tasks/)
  jobs.active = false
  assert.equal((await action('install')).status, 'installing')
  assert.deepEqual(calls.slice(1), ['check', 'download', ['install', false, true]])
  dispose()
  assert.equal(updater.listenerCount('download-progress'), 0)
  assert.equal(updater.listenerCount('error'), 0)
  assert.equal((await action('check')).status, 'installing')
})

test('invalid signatures, downgrade, tag changes and arbitrary URLs never download', async t => {
  const { release, action, calls } = await fixture(t)
  for (const modified of [
    manifest('1.0.8'), { ...manifest(), tag: 'v9.0.0' }, { ...manifest(), relaySignature: '' },
    { ...manifest(), relaySignature: manifest('1.0.11').relaySignature }, { ...manifest(), version: '1.0.10-beta' }
  ]) {
    Object.assign(release, modified)
    assert.equal((await action('check')).status, 'error')
    await action('download')
  }
  for (const platform of Object.keys(targets)) {
    const info = manifest('2.0.0', platform)
    info.files[0].url = 'https://elsewhere.invalid/file'
    assert.throws(() => manifestBytes(repo, platform, info))
  }
  assert.equal(calls.includes('download'), false)
})

test('rechecks the signed digest when an installer changes after download', async t => {
  const { action, file, calls } = await fixture(t)
  await action('check')
  assert.equal((await action('download')).status, 'downloaded')
  await writeFile(file, Buffer.alloc(bytes.length))
  assert.equal((await action('install')).status, 'error')
  assert.equal(calls.some(call => call[0] === 'install'), false)
})

test('failure stays private and a fresh check can recover', async t => {
  const { action, updater } = await fixture(t)
  updater.checkForUpdates = async () => {
    const error = new Error('private release details')
    updater.emit('error', error)
    throw error
  }
  const failure = await action('check')
  assert.equal(failure.status, 'error')
  assert.doesNotMatch(failure.message, /private/)
  updater.checkForUpdates = async () => ({ isUpdateAvailable: false })
  assert.equal((await action('check')).status, 'current')
})
