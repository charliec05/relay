'use strict'

const { promises: fs, createReadStream } = require('node:fs')
const { createHash } = require('node:crypto')
const { join } = require('node:path')
const { selectFile, newer, verifyManifest } = require('./preview-manifest.cjs')

const feed = 'https://charliec05.github.io/relay/updates/preview.json'
async function fetchFeed(signal) {
  const response = await fetch(feed, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    redirect: 'error', cache: 'no-store', credentials: 'omit'
  })
  if (!response.ok) throw Error('Update service unavailable')
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 16384) throw Error('Oversized feed')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function verifyFile(path, file) {
  const st = await fs.lstat(path)
  if (!st.isFile() || st.size !== file.size) throw Error('Invalid download')
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(path)) hash.update(bytes)
  if (hash.digest('hex') !== file.sha256) throw Error('Invalid file digest')
}

function createPreviewUpdates({ app, key, universal = false, notify, busy, download, openPath,
  platform = process.platform, arch = process.arch, readFeed = fetchFeed, appImage = process.env.APPIMAGE,
  installLinux = require('./appimage-install.cjs').installAppImage }) {
  const current = app.getVersion()
  const base = { current, channel: 'preview', platform }
  let snapshot = { ...base, status: 'idle', message: 'Check for a new preview.' }
  const state = () => ({ ...snapshot })
  if (!app.isPackaged || !key || (platform === 'linux' && !appImage)) {
    snapshot = { ...base, status: 'unavailable', message: 'Updates require the packaged desktop app.' }
    return { state, action: async () => state(), dispose() {} }
  }
  // The operating system may still need the installer when the previous build quits.
  // Discard only Relay's own completed downloads after a successful version change.
  const root = join(app.getPath('userData'), 'preview-updates')
  async function pruneCache() {
    if (!(await fs.lstat(root)).isDirectory()) return
    for (const dir of await fs.readdir(root, { withFileTypes: true })) {
      const v = dir.name
      if (!dir.isDirectory() || !(v === current || newer(current, v))) continue
      const folder = join(root, v)
      for (const name of await fs.readdir(folder)) {
        if (name.startsWith('Relay-' + v + '-') && /-(?:x64|arm64|universal|x86_64)\.(?:dmg|exe|AppImage)$/.test(name)) {
          await fs.unlink(join(folder, name)).catch(() => {})
        }
      }
      await fs.rmdir(folder).catch(() => {})
    }
  }
  pruneCache().catch(() => {})
  const abort = new AbortController()
  const { signal } = abort
  let pending = false, release, file, path
  function publish(status, message, percent) {
    if (signal.aborted) return
    snapshot = { ...base, status, message }
    if (['available', 'downloading', 'downloaded', 'installing'].includes(status)) {
      Object.assign(snapshot, { version: release.version, filename: file.name, percent })
    }
    notify(state())
  }
  function verifiedTarget() {
    verifyManifest(release, key)
    if (!newer(release.version, current)) throw Error('Not an upgrade')
    return selectFile(release, platform, arch, universal)
  }
  async function check() {
    publish('checking', 'Checking for updates…')
    const info = verifyManifest(await readFeed(signal), key)
    if (signal.aborted) return
    if (!newer(info.version, current)) return publish('current', 'Relay is up to date.')
    release = info
    file = verifiedTarget()
    publish('available', 'A new desktop preview is available. Download size is ' + Math.ceil(file.size / 1048576) + ' MiB.')
  }
  async function getFile() {
    file = verifiedTarget()
    publish('downloading', 'Downloading update…', 0)
    await fs.mkdir(root, { recursive: true, mode: 0o700 })
    if (!(await fs.lstat(root)).isDirectory()) throw Error('Invalid cache')
    const versionDir = join(root, release.version)
    await fs.mkdir(versionDir, { recursive: true, mode: 0o700 })
    if (!(await fs.lstat(versionDir)).isDirectory()) throw Error('Invalid update directory')
    path = join(versionDir, file.name)
    try {
      await verifyFile(path, file)
    } catch {
      await fs.rm(path, { force: true })
      const url = 'https://github.com/charliec05/relay/releases/download/preview-' + release.version + '/' + file.name
      try {
        await download(url, path, file.size, percent => {
          if (Number.isInteger(percent) && percent >= 0 && percent <= 100 && percent !== snapshot.percent) {
            publish('downloading', 'Downloading update…', percent)
          }
        }, signal)
        await verifyFile(path, file)
      } catch (err) {
        await fs.rm(path, { force: true }).catch(() => {})
        throw err
      }
    }
    publish('downloaded', platform === 'linux' ? 'Verified. Restart to apply the update.'
      : 'Verified. Relay will quit when the installer opens.', 100)
  }
  function waitForTasks() {
    publish('downloaded', 'Wait for running tasks to finish before updating.', 100)
  }
  async function install() {
    if (await busy()) return waitForTasks()
    file = verifiedTarget()
    await verifyFile(path, file)
    if (await busy()) return waitForTasks()
    if (signal.aborted) return
    publish('installing', platform === 'linux' ? 'Restarting Relay…' : 'Opening the installer…', 100)
    if (platform === 'linux') {
      await installLinux({ app, target: appImage, downloaded: path, file, busy: () => signal.aborted || busy() })
    } else {
      const error = await openPath(path)
      if (error) throw Error('The system could not open the installer')
      if (!signal.aborted && !await busy()) app.quit()
      else waitForTasks()
    }
  }
  async function action(command) {
    if (pending || signal.aborted) return state()
    pending = true
    try {
      const { status } = snapshot
      if (command === 'check' && ['idle', 'current', 'available', 'error'].includes(status)) await check()
      if (command === 'download' && status === 'available') await getFile()
      if (command === 'install' && status === 'downloaded') await install()
    } catch (err) {
      if (err.code === 'RELAY_BUSY') waitForTasks()
      else publish('error', command === 'check' ? 'Could not check for a verified release. Try again later.'
        : command === 'download' ? 'The download failed or could not be verified. Check for updates to retry.'
        : 'Could not install a verified update. Check for updates again or use the Relay website.')
    } finally { pending = false }
    return state()
  }
  const poll = () => {
    if (['idle', 'current', 'error', 'available'].includes(snapshot.status)) void action('check')
  }
  const first = setTimeout(poll, 15_000)
  const repeat = setInterval(poll, 6 * 60 * 60_000)
  first.unref()
  repeat.unref()
  function dispose() {
    clearTimeout(first)
    clearInterval(repeat)
    abort.abort()
  }
  return { state, action, dispose }
}

module.exports = { createPreviewUpdates, fetchFeed, verifyFile }
