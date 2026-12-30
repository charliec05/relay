'use strict'

const { createHash } = require('node:crypto')
const fs = require('node:fs')
const { dirname, isAbsolute, join } = require('node:path')
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK, W_OK, X_OK } = fs.constants

function check(ok, message = 'Unsafe AppImage update path.') {
  if (!ok) throw Error(message)
}

const stat = path => fs.lstatSync(path, { bigint: true })
const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.mode === b.mode &&
  a.size === b.size && a.mtimeNs === b.mtimeNs && a.uid === b.uid

function unchanged(path, before) {
  const after = stat(path)
  check(same(before, after) && before.ctimeNs === after.ctimeNs && after.nlink === 1n,
    'The AppImage changed during installation.')
}

async function idle(busy) {
  if (await busy()) throw Object.assign(Error('Wait for running tasks to finish.'), { code: 'RELAY_BUSY' })
}

async function readImage(path, file, destination) {
  const source = await fs.promises.open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
  try {
    const before = await source.stat({ bigint: true })
    check(before.isFile() && before.nlink === 1n)
    // Check the ELF and type-2 AppImage markers even for the original target.
    const header = Buffer.alloc(11)
    await source.read(header, 0, header.length, 0)
    check(header.readUInt32BE() === 0x7f454c46 && header.readUIntBE(8, 3) === 0x414902, 'Invalid AppImage.')
    if (file) {
      check(before.size === BigInt(file.size), 'Incorrect AppImage size.')
      const hash = createHash('sha256')
      let size = 0
      for await (const chunk of source.createReadStream({ start: 0, autoClose: false })) {
        size += chunk.length
        check(size <= file.size, 'Incorrect AppImage size.')
        hash.update(chunk)
        if (destination) await destination.writeFile(chunk)
      }
      check(size === file.size && hash.digest('hex') === file.sha256, 'AppImage verification failed.')
    }
    unchanged(path, before)
    return before
  } finally {
    await source.close()
  }
}

function relaunch(app, target) {
  // Electron starts its helper synchronously. The helper waits for this process to exit.
  // Strip paths from the outgoing AppImage mount without leaking changes to other tasks.
  const previous = new Map()
  const mount = process.env.APPDIR
  try {
    for (const [name, value] of Object.entries(process.env)) {
      if (/^(APPIMAGE(?:_.*)?|APPDIR|ARGV0|OWD|ELECTRON_RUN_AS_NODE|ELECTRON_DISABLE_SANDBOX|NODE_OPTIONS|LD_PRELOAD)$/.test(name)) {
        previous.set(name, value)
        delete process.env[name]
      } else if (mount && ['PATH', 'LD_LIBRARY_PATH', 'GSETTINGS_SCHEMA_DIR', 'XDG_DATA_DIRS'].includes(name)) {
        const paths = value.split(':').filter(p => p && p !== mount && !p.startsWith(mount + '/'))
        previous.set(name, value)
        if (paths.length) process.env[name] = paths.join(':')
        else delete process.env[name]
      }
    }
    check(app.relaunch({ execPath: target, args: [] }) !== false, 'Could not start the relaunch helper.')
  } finally {
    for (const [name, value] of previous) process.env[name] = value
  }
}

// Called only after the user chooses Restart and install and the manifest is authenticated.
async function installAppImage({ app, target, downloaded, file, busy }) {
  await idle(busy)
  const entry = { ...file }
  check(/^Relay-\d+\.\d+\.\d+-(arm64|x86_64)\.AppImage$/.test(entry.name) &&
    /^[a-f0-9]{64}$/.test(entry.sha256) && Number.isSafeInteger(entry.size) && entry.size > 0)
  check(isAbsolute(target) && isAbsolute(downloaded) && target !== downloaded && fs.realpathSync(target) === target)
  const parent = dirname(target)
  const folder = stat(parent)
  const uid = BigInt(process.geteuid())
  check(folder.isDirectory() && folder.uid === uid && !(folder.mode & 0o022n))
  const old = await readImage(target)
  check(old.uid === uid && (old.mode & 0o300n) === 0o300n && !(old.mode & 0o6022n))
  fs.accessSync(target, W_OK | X_OK)

  const temp = fs.mkdtempSync(join(parent, '.relay-update-'))
  const staged = join(temp, 'next')
  const backup = join(temp, 'previous')
  let preserve = false
  try {
    const output = await fs.promises.open(staged, 'wx', 0o600)
    try {
      await readImage(downloaded, entry, output)
      await output.chmod(Number(old.mode & 0o755n))
      await output.sync()
    } finally {
      await output.close()
    }
    const verified = await readImage(staged, entry)
    await idle(busy)
    // Keep the last identity checks, swap and relaunch in one event-loop turn.
    unchanged(staged, verified)
    unchanged(target, old)
    fs.linkSync(target, backup)
    check(same(old, stat(backup)) && same(old, stat(target)))
    fs.renameSync(staged, target)
    try {
      check(same(verified, stat(target)))
      relaunch(app, target)
    } catch (error) {
      preserve = true
      if (same(verified, stat(target)) && same(old, stat(backup))) {
        fs.renameSync(backup, target)
        preserve = false
      }
      throw error
    }
  } finally {
    if (!preserve) {
      for (const path of [staged, backup]) {
        try { fs.unlinkSync(path) } catch { /* Already moved or absent. */ }
      }
      try { fs.rmdirSync(temp) } catch { /* Never remove unexpected contents. */ }
    }
  }
  app.quit()
}

module.exports = { installAppImage }
