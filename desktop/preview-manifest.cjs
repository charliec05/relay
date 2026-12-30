'use strict'

const { createPublicKey, verify } = require('node:crypto')

const targets = {
  darwin: { arm64: 'arm64.dmg', x64: 'x64.dmg', universal: 'universal.dmg' },
  win32: { arm64: 'arm64.exe', x64: 'x64.exe' },
  linux: { arm64: 'arm64.AppImage', x64: 'x86_64.AppImage' }
}
const suffixes = Object.values(targets).flatMap(t => Object.values(t)).sort()
const fields = ['schema', 'repo', 'channel', 'version', 'files']
const stable = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
const isVersion = value => typeof value === 'string' && stable.test(value)

function expect(ok) {
  if (!ok) throw Error('Invalid Relay preview manifest')
}

function newer(version, current) {
  if (!isVersion(version) || !isVersion(current)) return false
  const next = version.split('.').map(Number)
  const previous = current.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if (next[i] !== previous[i]) return next[i] > previous[i]
  }
  return false
}

function exactFields(obj, names) {
  expect(obj && typeof obj === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(obj)))
  expect(Reflect.ownKeys(obj).length === names.length && names.every(name => {
    const field = Object.getOwnPropertyDescriptor(obj, name)
    return field?.enumerable && Object.hasOwn(field, 'value')
  }))
}

function validate(info) {
  expect(info && typeof info === 'object')
  exactFields(info, Object.hasOwn(info, 'signature') ? [...fields, 'signature'] : fields)
  const { schema, repo, channel, version, files } = info
  expect(schema === 1 && repo === 'charliec05/relay' && channel === 'preview' && isVersion(version))
  expect(Array.isArray(files) && files.length === suffixes.length && Reflect.ownKeys(files).length === files.length + 1)
  const byName = new Map()
  for (let i = 0; i < files.length; i++) {
    const file = Object.getOwnPropertyDescriptor(files, i)?.value
    exactFields(file, ['name', 'size', 'sha256'])
    const { name, size, sha256 } = file
    expect(typeof name === 'string' && Number.isSafeInteger(size) && size > 0 && size <= 1024 ** 3)
    expect(typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256))
    byName.set(name, { name, size, sha256 })
  }
  const ordered = suffixes.map(suffix => byName.get(`Relay-${version}-${suffix}`))
  expect(ordered.every(Boolean))
  return { schema, repo, channel, version, files: ordered }
}

// Fixed JSON field order and ASCII filename order keep signing independent of the build host.
function manifestBytes(info) {
  return Buffer.from(JSON.stringify(validate(info)), 'utf8')
}

function decode(text, length) {
  expect(typeof text === 'string' && text.length === 4 * Math.ceil(length / 3))
  const bytes = Buffer.from(text, 'base64')
  expect(bytes.length === length && bytes.toString('base64') === text)
  return bytes
}

function verifyManifest(info, publicKey) {
  const bytes = manifestBytes(info)
  expect(Object.hasOwn(info, 'signature'))
  const signature = decode(info.signature, 64)
  const der = decode(publicKey, 44)
  const format = { type: 'spki', format: 'der' }
  const key = createPublicKey({ key: der, ...format })
  expect(key.asymmetricKeyType === 'ed25519' && key.export(format).equals(der))
  expect(verify(null, bytes, key, signature))
  return info
}

// Call verifyManifest first when reading a remote feed. This helper only selects a target.
function selectFile(info, platform, arch, universal = false) {
  if (typeof platform !== 'string' || !Object.hasOwn(targets, platform) ||
      !['arm64', 'x64'].includes(arch) || typeof universal !== 'boolean' ||
      (universal && platform !== 'darwin')) throw Error('Unsupported Relay preview platform')
  const { files, version } = validate(info)
  const suffix = targets[platform][universal ? 'universal' : arch]
  return files.find(file => file.name === `Relay-${version}-${suffix}`)
}

module.exports = { manifestBytes, verifyManifest, selectFile, newer }
