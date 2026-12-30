import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import test from 'node:test'
import { manifestBytes, verifyManifest, selectFile, newer } from '../desktop/preview-manifest.cjs'

const signing = generateKeyPairSync('ed25519')
const spki = key => key.export({ format: 'der', type: 'spki' }).toString('base64')
const publicKey = spki(signing.publicKey)
const builds = [
  ['darwin', 'arm64', false, 'arm64.dmg'],
  ['darwin', 'x64', false, 'x64.dmg'],
  ['darwin', 'arm64', true, 'universal.dmg'],
  ['win32', 'x64', false, 'x64.exe'],
  ['win32', 'arm64', false, 'arm64.exe'],
  ['linux', 'x64', false, 'x86_64.AppImage'],
  ['linux', 'arm64', false, 'arm64.AppImage']
]
function fixture(version = '0.2.2') {
  const files = builds.map(([, , , suffix], i) => ({
    name: `Relay-${version}-${suffix}`, size: i + 1, sha256: String(i).repeat(64)
  }))
  return { schema: 1, repo: 'charliec05/relay', channel: 'preview', version, files }
}
function signed() {
  const info = fixture()
  info.signature = sign(null, manifestBytes(info), signing.privateKey).toString('base64')
  return info
}

test('preview signing is deterministic across field order and build order', () => {
  const info = signed()
  const { channel, version, files, repo, schema } = info
  const reordered = { version, channel, schema, repo,
    files: [...files].reverse().map(({ name, size, sha256 }) => ({ sha256, size, name })) }
  assert.deepEqual(manifestBytes(info), manifestBytes(reordered))
  assert.deepEqual(files, fixture().files)
  assert.deepEqual(verifyManifest(JSON.parse(JSON.stringify(info)), publicKey), info)
  verifyManifest({ ...reordered, signature: info.signature }, publicKey)
})

test('preview installer selection covers all seven builds and rejects unsupported combinations', () => {
  const info = verifyManifest(signed(), publicKey)
  for (const [platform, arch, universal, suffix] of builds) {
    const selected = selectFile(info, platform, arch, universal)
    assert.deepEqual(selected, info.files.find(f => f.name === 'Relay-0.2.2-' + suffix))
  }
  assert.equal(selectFile(info, 'darwin', 'x64', true).name, 'Relay-0.2.2-universal.dmg')
  assert.equal(selectFile(info, 'linux', 'x64').name, 'Relay-0.2.2-x86_64.AppImage')
  for (const args of [['win32', 'ia32'], ['freebsd', 'x64'], ['__proto__', 'x64'],
    ['linux', 'x64', true], ['darwin', 'universal'], ['darwin', 'arm64', 'false']]) {
    assert.throws(() => selectFile(info, ...args), /Unsupported/)
  }
  assert.throws(() => selectFile({ ...info, files: [] }, 'darwin', 'arm64'))
})

test('only complete, version-matched preview assets and known fields can be signed', () => {
  for (const mutation of [
    obj => { obj.channel = 'stable' }, obj => { obj.repo = 'someone/relay' },
    obj => { obj.schema = '1' }, obj => { obj.url = 'https://example.invalid' },
    obj => { delete obj.repo }, obj => { obj.files = null }, obj => obj.files.pop(),
    obj => obj.files.push(obj.files[0]), obj => { obj.files[0] = obj.files[1] },
    obj => { delete obj.files[0] }, obj => { obj.files[0] = null },
    obj => { obj.files[0].name = '../' + obj.files[0].name },
    obj => { obj.files[0].name = 'Relay-0.2.3-arm64.dmg' },
    obj => { obj.files[0].name = 'Relay-0.2.2-arm64.zip' },
    obj => { obj.files[0].url = 'https://example.invalid' },
    obj => { obj.files.extra = 'ignored' }
  ]) {
    const info = fixture()
    mutation(info)
    assert.throws(() => manifestBytes(info), /Invalid Relay preview/)
  }
  for (const invalid of [null, [], {}, 'preview']) assert.throws(() => manifestBytes(invalid))
})

test('preview file sizes and hashes must use the exact expected representation', () => {
  const info = fixture()
  const file = info.files[0]
  file.size = 1024 ** 3
  file.sha256 = 'a0'.repeat(32)
  assert.doesNotThrow(() => manifestBytes(info))
  for (const size of [0, -1, 1.5, '1', 1024 ** 3 + 1, Infinity, NaN, null]) {
    file.size = size
    assert.throws(() => manifestBytes(info))
  }
  file.size = 1
  for (const sha256 of ['a'.repeat(63), 'b'.repeat(65), 'AA'.repeat(32), 'g'.repeat(64), null, []]) {
    file.sha256 = sha256
    assert.throws(() => manifestBytes(info))
  }
})

test('preview verification rejects unsigned, altered, malformed and wrongly keyed updates', () => {
  const info = signed()
  assert.throws(() => verifyManifest(fixture(), publicKey))
  assert.throws(() => verifyManifest({ ...fixture('0.2.3'), signature: info.signature }, publicKey))
  for (const signature of [null, info.signature.trimEnd() + ' ', info.signature.slice(0, -1),
    Buffer.alloc(64).toString('base64')]) {
    assert.throws(() => verifyManifest({ ...info, signature }, publicKey))
  }
  for (const key of [null, publicKey + '\n', publicKey.slice(0, -1), Buffer.alloc(44).toString('base64'),
    spki(generateKeyPairSync('ed25519').publicKey), spki(generateKeyPairSync('x25519').publicKey)]) {
    assert.throws(() => verifyManifest(info, key))
  }
  info.files[1].size++
  assert.throws(() => verifyManifest(info, publicKey))
  info.files[1].size--
  info.files[6].sha256 = 'f'.repeat(64)
  assert.throws(() => verifyManifest(info, publicKey))
})

test('preview versions use stable numeric ordering and reject invalid inputs on either side', () => {
  for (const [next, current] of [['0.2.10', '0.2.9'], ['0.10.0', '0.9.9'], ['1.0.0', '0.99.99']]) {
    assert.equal(newer(next, current), true)
    assert.equal(newer(current, next), false)
    assert.equal(newer(next, next), false)
  }
  for (const version of ['1.2', '1.2.3-beta', 'v1.2.3', '1.2.3+meta', '1.02.3', ' 1.2.3', ['1.2.3'], null]) {
    assert.equal(newer(version, '0.0.0'), false)
    assert.equal(newer('2.0.0', version), false)
    assert.throws(() => manifestBytes(fixture(version)))
  }
})
