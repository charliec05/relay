'use strict'
const { createHash, createPublicKey, verify } = require('node:crypto')
const { createReadStream, readFileSync, promises: fs } = require('node:fs')
const { createRequire } = require('node:module')
const path = require('node:path')

function expect(ok) {
  if (!ok) throw new Error('Invalid release metadata')
}

function decode(text, length) {
  expect(typeof text === 'string' && text.length <= 100)
  const bytes = Buffer.from(text, 'base64')
  expect(bytes.length === length && bytes.toString('base64') === text)
  return bytes
}

const stable = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
function newer(version, current) {
  if (!stable.test(version) || !stable.test(current)) return false
  const previous = current.split('.').map(Number)
  for (const [index, value] of version.split('.').map(Number).entries()) {
    if (value !== previous[index]) return value > previous[index]
  }
  return false
}

// Shared with the release workflow. Only flat, versioned installer names are allowed.
function manifestBytes(repo, platform, info) {
  const { version, files } = info
  expect(typeof version === 'string' && stable.test(version) && !info.packages)
  const names = {
    darwin: ['arm64.zip', 'x64.zip', 'arm64.dmg', 'x64.dmg'],
    win32: ['x64.exe'],
    linux: ['x86_64.AppImage']
  }[platform]
  expect(Array.isArray(files) && files.length > 0 && files.length <= names.length)
  const allowed = new Set(names.map(name => 'Relay-' + version + '-' + name))
  const entries = files.map(({ url, sha512, size, packageInfo, sha2 }) => {
    expect(allowed.delete(url) && !packageInfo && !sha2)
    expect(size == null || (Number.isSafeInteger(size) && size > 0))
    decode(sha512, 64)
    return [url, sha512, size ?? null]
  })
  expect([...allowed].every(name => name.endsWith('.dmg')))
  return Buffer.from(JSON.stringify(['relay-update-v1', repo, platform, version, entries]))
}

function releaseConfig(app) {
  const root = app.getAppPath()
  const { relayRepo: repo, relayUpdatePublicKey } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
  expect(typeof repo === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[\w.-]{1,100}$/.test(repo))
  const [owner, project] = repo.split('/')
  expect(project !== '.' && project !== '..')
  const key = createPublicKey({ key: decode(relayUpdatePublicKey, 44), format: 'der', type: 'spki' })
  expect(key.asymmetricKeyType === 'ed25519')
  // JSON fixtures can run without Electron. Use the pinned updater's parser for builder YAML.
  const source = readFileSync(path.join(path.dirname(root), 'app-update.yml'), 'utf8')
  const feed = source.trimStart().startsWith('{') ? JSON.parse(source)
    : createRequire(require.resolve('electron-updater'))('js-yaml').load(source)
  expect(feed.provider === 'github' && feed.owner === owner && feed.repo === project)
  expect(!feed.private && !feed.token && !feed.url && (!feed.host || feed.host === 'github.com'))
  expect(!feed.protocol || feed.protocol === 'https')
  expect(!feed.channel || feed.channel === 'latest')
  expect(/^[\w-][\w.-]*$/.test(feed.updaterCacheDirName || ''))
  if (process.platform === 'win32') {
    const publishers = [feed.publisherName].flat()
    expect(publishers.length > 0 && publishers.every(name => typeof name === 'string' && name.trim()))
  }
  return { repo, key, provider: { provider: 'github', owner, repo: project } }
}

async function verifyInstaller(file, files) {
  expect(typeof file === 'string' && path.isAbsolute(file))
  const entry = files.find(item => item.url === path.basename(file))
  const extension = { darwin: '.zip', win32: '.exe', linux: '.AppImage' }[process.platform]
  expect(entry && entry.url.endsWith(extension))
  const stat = await fs.lstat(file)
  expect(stat.isFile() && (entry.size == null || entry.size === stat.size))
  const hash = createHash('sha512')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  expect(hash.digest('base64') === entry.sha512)
}

function createUpdates({ app, autoUpdater, busy, notify }) {
  const current = app.getVersion()
  let snapshot = { current, status: 'idle', message: 'Check for a new release.' }
  const state = () => ({ ...snapshot })
  function unavailable(message) {
    snapshot = { current, status: 'unavailable', message }
    return { state, action: async () => state(), dispose() {} }
  }
  if (!app.isPackaged || !autoUpdater) return unavailable('Updates are available in signed release builds.')
  if (process.platform === 'linux' && !process.env.APPIMAGE) return unavailable('Live updates require the AppImage build.')
  let config
  try {
    config = releaseConfig(app)
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.autoRunAppAfterInstall = true
    autoUpdater.allowPrerelease = false
    autoUpdater.allowDowngrade = false
    autoUpdater.disableWebInstaller = true
    autoUpdater.disableDifferentialDownload = true
    autoUpdater.setFeedURL(config.provider)
  } catch {
    return unavailable('This build has no verified update source.')
  }

  let disposed = false, pending = false, update, installer, cancellation
  function publish(status, message, details = {}) {
    if (disposed) return
    snapshot = { current, status, message, ...details }
    notify(state())
  }
  function progress({ percent }) {
    if (snapshot.status !== 'downloading' || !Number.isFinite(percent)) return
    const value = Math.min(100, Math.max(0, Math.floor(percent)))
    if (value !== snapshot.percent) publish('downloading', 'Downloading update…', { version: update.version, percent: value })
  }
  function failed() {
    if (snapshot.status === 'installing') publish('error', 'Installation failed. Check for updates and try again.')
  }
  autoUpdater.on('error', failed)
  autoUpdater.on('download-progress', progress)

  function verifyRelease(info) {
    expect(info.tag === 'v' + info.version && newer(info.version, current))
    const payload = manifestBytes(config.repo, process.platform, info)
    expect(verify(null, payload, config.key, decode(info.relaySignature, 64)))
  }
  async function check() {
    publish('checking', 'Checking for updates…')
    const result = await autoUpdater.checkForUpdates()
    if (disposed) return
    if (result?.isUpdateAvailable === false) return publish('current', 'Relay is up to date.')
    expect(result?.isUpdateAvailable === true)
    verifyRelease(result.updateInfo)
    update = result.updateInfo
    cancellation = result.cancellationToken
    publish('available', 'A new version is available.', { version: update.version })
  }
  async function download() {
    verifyRelease(update)
    const { version } = update
    publish('downloading', 'Downloading update…', { version, percent: 0 })
    const files = await autoUpdater.downloadUpdate(cancellation)
    if (disposed) return
    expect(Array.isArray(files) && files.length === 1)
    installer = files[0]
    await verifyInstaller(installer, update.files)
    publish('downloaded', 'Restart Relay to install the update.', { version, percent: 100 })
  }
  async function install() {
    const wait = () => publish('downloaded', 'Wait for running tasks to finish before restarting.', { version: update.version, percent: 100 })
    if (await busy()) return wait()
    verifyRelease(update)
    await verifyInstaller(installer, update.files)
    if (await busy()) return wait()
    if (disposed) return
    publish('installing', 'Restarting Relay…', { version: update.version })
    autoUpdater.quitAndInstall(false, true)
  }
  async function action(command) {
    if (disposed || pending) return state()
    pending = true
    try {
      const { status } = snapshot
      if (command === 'check' && ['idle', 'current', 'available', 'error'].includes(status)) await check()
      if (command === 'download' && status === 'available') await download()
      if (command === 'install' && status === 'downloaded') await install()
    } catch {
      const failure = command === 'check' ? 'Could not check for a verified release.'
        : command === 'download' ? 'Could not download and verify this update.' : 'Could not install this update.'
      publish('error', failure + ' Check for updates and try again.')
    } finally {
      pending = false
    }
    return state()
  }
  const poll = () => {
    if (['idle', 'current', 'error'].includes(snapshot.status)) void action('check')
  }
  const first = setTimeout(poll, 15_000)
  const interval = setInterval(poll, 6 * 60 * 60_000)
  first.unref()
  interval.unref()
  function dispose() {
    disposed = true
    clearTimeout(first)
    clearInterval(interval)
    if (snapshot.status === 'downloading') cancellation?.cancel()
    autoUpdater.removeListener('download-progress', progress)
    autoUpdater.removeListener('error', failed)
  }
  return { state, action, dispose }
}

module.exports = { createUpdates, manifestBytes }
