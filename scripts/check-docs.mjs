import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { posix as path } from 'node:path'
import assert from 'node:assert/strict'

const files = new Set(execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean))
const docs = new Map([...files].filter(f => f.endsWith('.md')).map(f => [f, readFileSync(f, 'utf8')]))
const names = new Map()
for (const [file, body] of docs) {
  names.set(file, new Set([...body.matchAll(/^#{1,6} +(.+)$/gm)].map(match =>
    match[1].toLowerCase().trim().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-'))))
}

let links = 0
for (const [file, body] of docs) {
  if (file === 'THIRD_PARTY.md') continue
  for (const [, href] of body.matchAll(/(?:\]\(|(?:href|src)=")([^")\s]+)/g)) {
    if (/^(https?:|mailto:)/.test(href)) continue
    const [target, fragment] = decodeURIComponent(href).split('#')
    const relative = target ? path.join(path.dirname(file), target) : file
    assert.ok(files.has(relative), file + ' links to a missing file at ' + href)
    if (fragment && names.has(relative)) {
      assert.ok(names.get(relative).has(fragment), file + ' links to a missing section at ' + href)
    }
    links++
  }
}
for (const file of files) {
  assert.doesNotMatch(file, /(^|\/)(\.relay|node_modules|dist)(\/|$)|(^|\/)\.env($|\.(local|production|development)$)|\.(pem|pfx|p12)$/i)
}
console.log('Checked ' + links + ' local links and ' + files.size + ' tracked paths.')
