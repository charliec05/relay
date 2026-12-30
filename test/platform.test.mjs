import test from 'node:test'
import assert from 'node:assert/strict'
import { detectPlatform } from '../site/platform.js'

const mac = { platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15' }
const windows = { platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
const linux = { platform: 'Linux x86_64', userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }

test('client hints select the CPU even when the legacy browser string masks it', async () => {
  for (const [nav, platform, os] of [[mac, 'macOS', 'mac'], [windows, 'Windows', 'windows'], [linux, 'Linux', 'linux']]) {
    for (const [architecture, cpu] of [['arm', 'arm64'], ['x86', 'x64']]) {
      let requested
      const userAgentData = { platform, async getHighEntropyValues(fields) {
        requested = fields
        return { architecture, bitness: '64' }
      } }
      assert.equal(await detectPlatform({ ...nav, userAgentData }), os + '-' + cpu)
      assert.deepEqual(requested, ['architecture', 'bitness'])
    }
  }
})

test('Safari on Mac keeps both options when the CPU is uncertain', async () => {
  assert.equal(await detectPlatform(mac), 'mac')
  assert.equal(await detectPlatform({ ...mac, userAgentData: {
    platform: 'macOS', getHighEntropyValues: async () => { throw Error('Unavailable') }
  } }), 'mac')
  assert.equal(await detectPlatform({ ...mac, userAgentData: {
    platform: 'macOS', getHighEntropyValues: async () => ({ architecture: 'x86' })
  } }), 'mac')
})

test('mobile and iPad desktop browsing do not request architecture', async () => {
  let queries = 0
  for (const nav of [
    { ...mac, maxTouchPoints: 5 }, { platform: 'iPhone' }, { userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_3)' },
    { ...linux, userAgent: 'Mozilla/5.0 (Linux; Android 14)' }, { mobile: true }, { platform: 'iOS' }
  ]) {
    const userAgentData = { mobile: nav.mobile, getHighEntropyValues() { queries++ } }
    assert.equal(await detectPlatform({ ...nav, userAgentData }), 'mobile')
  }
  assert.equal(queries, 0)
  assert.equal(await detectPlatform({ ...windows, maxTouchPoints: 10 }), 'windows-x64')
})

test('legacy platforms require explicit CPU evidence', async () => {
  for (const [nav, expected] of [
    [windows, 'windows-x64'], [linux, 'linux-x64'],
    [{ userAgent: 'Windows NT 10.0; ARM64' }, 'windows-arm64'],
    [{ platform: 'Linux aarch64' }, 'linux-arm64'],
    [{ platform: 'Win32' }, 'unknown'], [{ platform: 'Linux armv7l' }, 'unknown'],
    [{ ...linux, userAgent: 'Mozilla/5.0 (X11; CrOS x86_64)' }, 'unknown'],
    [{ platform: 'FreeBSD x86_64' }, 'unknown'], [{}, 'unknown']
  ]) assert.equal(await detectPlatform(nav), expected)
})

test('unsupported or incomplete hints cannot select a misleading x64 fallback', async () => {
  for (const hints of [{ architecture: 'x86', bitness: '32' }, { architecture: 'arm' }, { architecture: 'riscv', bitness: '64' }]) {
    const userAgentData = { platform: 'Linux', getHighEntropyValues: async () => hints }
    assert.equal(await detectPlatform({ ...linux, userAgentData }), 'unknown')
  }
})
