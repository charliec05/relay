import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const site = new URL('../site/', import.meta.url)
const read = name => readFileSync(new URL(name, site), 'utf8')
const html = read('index.html')
const repo = 'https://github.com/charliec05/relay'

test('every recommended build also has a direct download without JavaScript', () => {
  const [tag, version] = html.match(/preview-(\d+\.\d+\.\d+)/)
  const base = `${repo}/releases/download/${tag}/`
  const builds = {
    mac: ['macOS', 'universal.dmg'],
    'mac-arm64': ['macOS', 'arm64.dmg'],
    'mac-x64': ['macOS', 'x64.dmg'],
    'windows-x64': ['Windows', 'x64.exe'],
    'windows-arm64': ['Windows', 'arm64.exe'],
    'linux-x64': ['Linux', 'x86_64.AppImage'],
    'linux-arm64': ['Linux', 'arm64.AppImage']
  }
  const links = [...html.matchAll(/<a [^>]*data-build="([^"]+)"[^>]*>/g)]
  assert.deepEqual(links.map(([, key]) => key).sort(), Object.keys(builds).sort())
  for (const [link, key] of links) {
    const [os, file] = builds[key]
    assert.ok(link.includes(`data-os="${os}"`), key)
    assert.ok(link.includes(`href="${base}Relay-${version}-${file}"`), key)
  }
  assert.ok(html.includes(`href="${base}SHA256SUMS.txt"`))
  assert.ok(html.includes(`href="${repo}/releases/tag/${tag}"`))
  assert.match(html, /<a [^>]*id="recommend"[^>]*href="#download"/)
})

test('site links, tabs, local assets and sprite symbols resolve under the Pages subpath', () => {
  const references = [
    ...html.matchAll(/(?:href|src)="([^"]+)"/g),
    ...read('site.css').matchAll(/url\(([^)]+)\)/g)
  ]
  for (const [, ref] of references) {
    if (ref.startsWith('https://')) continue
    const [name, id] = ref.split('#')
    assert.ok(new URL(name, site).href.startsWith(site.href), ref)
    const body = name ? read(name) : html
    assert.ok(body.length, ref)
    if (id) assert.ok(body.includes(`id="${id}"`), ref)
  }
  for (const [, id] of html.matchAll(/aria-(?:controls|labelledby)="([^"]+)"/g)) {
    assert.ok(html.includes(`id="${id}"`), id)
  }
  assert.ok(read('assets/social.png').length)
})
