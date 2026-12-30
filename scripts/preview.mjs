import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { manifestBytes, newer, selectFile, verifyManifest } from '../desktop/preview-manifest.cjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = file => readFileSync(file, 'utf8')
const publicKey = JSON.parse(read(join(root, 'desktop/preview-public-key.json')))
const repo = 'charliec05/relay'
const release = `https://github.com/${repo}/releases`
const sums = 'SHA256SUMS.txt'
const manifest = 'preview.json'
const page = join(root, 'site/index.html')
const feed = join(root, 'site/updates')
const pinnedSums = join(root, 'desktop', sums)
const targets = {
  mac: ['darwin', 'arm64', true], 'mac-arm64': ['darwin', 'arm64'], 'mac-x64': ['darwin', 'x64'],
  'windows-arm64': ['win32', 'arm64'], 'windows-x64': ['win32', 'x64'],
  'linux-arm64': ['linux', 'arm64'], 'linux-x64': ['linux', 'x64']
}

function check(ok, message) {
  if (!ok) throw Error(message)
}

function checksums(info) {
  return [...info.files].sort((a, b) => a.name < b.name ? -1 : 1)
    .map(f => `${f.sha256}  ${f.name}\n`).join('')
}

async function digest(dir, name) {
  const file = join(dir, name)
  const stat = lstatSync(file)
  check(stat.isFile() && stat.size > 0 && stat.size <= 1024 ** 3, 'Invalid installer ' + name)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return { name, size: stat.size, sha256: hash.digest('hex') }
}

async function sign(dir) {
  const swift = (command, input) => execFileSync('swift', ['scripts/preview-key.swift', command],
    { cwd: root, input, encoding: 'utf8' }).trim()
  check(swift('public') === publicKey, 'The signing key does not match the pinned preview key.')
  const { version } = JSON.parse(read(join(root, 'package.json')))
  const files = []
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith(`Relay-${version}-`) && /\.(dmg|exe|AppImage)$/.test(name)) files.push(await digest(dir, name))
  }
  const info = { schema: 1, repo, channel: 'preview', version, files }
  info.signature = swift('sign', manifestBytes(info))
  verifyManifest(info, publicKey)
  writeFileSync(join(dir, sums), checksums(info))
  writeFileSync(join(dir, manifest), JSON.stringify(info, null, 2) + '\n')
  return info
}

async function verifyFile(path) {
  const info = verifyManifest(JSON.parse(read(join(feed, manifest))), publicKey)
  const file = info.files.find(item => item.name === basename(path))
  check(file, 'Use the original filename for a build listed in this checkout’s signed preview manifest.')
  const actual = await digest(dirname(path), file.name)
  check(file.size === actual.size && file.sha256 === actual.sha256, 'Installer mismatch for ' + file.name)
  console.log('Verified ' + file.name + ' against Relay’s signed preview manifest.')
}

async function verify(dir) {
  const raw = read(join(dir, manifest))
  const info = verifyManifest(JSON.parse(raw), publicKey)
  const list = read(join(dir, sums))
  check(checksums(info) === list, 'Installer checksums differ from the signed manifest.')
  for (const file of info.files) {
    const actual = await digest(dir, file.name)
    check(file.size === actual.size && file.sha256 === actual.sha256, 'Installer mismatch for ' + file.name)
  }
  return { info, raw, list }
}

async function checkRelease({ info, raw, list }) {
  const tag = 'preview-' + info.version
  const expected = [...info.files, ...[[manifest, raw], [sums, list]].map(([name, text]) =>
    ({ name, size: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') }))]
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${tag}`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Relay-preview' },
        redirect: 'error', signal: AbortSignal.timeout(15000)
      })
      check(res.ok, 'Public release lookup returned HTTP ' + res.status)
      const data = await res.json()
      check(data.tag_name === tag && !data.draft, 'Expected a public release for ' + tag)
      for (const { name, size, sha256 } of expected) {
        const asset = data.assets.find(a => a.name === name)
        check(asset?.state === 'uploaded' && asset.size === size && asset.digest === 'sha256:' + sha256 &&
          asset.browser_download_url === `${release}/download/${tag}/${name}`, 'Missing or mismatched release asset ' + name)
      }
      return
    } catch (error) {
      if (attempt === 3) throw Error(error.message + '. Check public assets and retry promotion.')
      await delay(3000 * attempt)
    }
  }
}

// Keep all prose intact. Require the current download layout before editing any files.
function updatePage(html, info) {
  const old = html.match(/\/releases\/tag\/preview-(\d+\.\d+\.\d+)"/)?.[1]
  check(old && !newer(old, info.version), 'Missing preview tag or requested version is older than the site.')
  const links = version => `${release}/download/preview-${version}/`
  function replace(template, count = 1) {
    const before = template(old)
    check(html.split(before).length === count + 1, 'Unexpected website markup for ' + before)
    html = html.replaceAll(before, template(info.version))
  }
  replace(v => `href="${release}/tag/preview-${v}"`, 2)
  replace(v => `href="${links(v)}${sums}"`)
  replace(v => `Relay ${v} <span>`)
  replace(v => `<b>${v} preview.`)

  const remaining = new Set(Object.keys(targets))
  html = html.replace(/<a [^>]*data-build="([^"]+)"[^>]*>[\s\S]*?<\/a>/g, (card, id) => {
    check(remaining.delete(id), 'Unexpected website build ' + id)
    const file = selectFile(info, ...targets[id])
    const previous = links(old) + file.name.replace('Relay-' + info.version + '-', 'Relay-' + old + '-')
    check(card.includes(`href="${previous}"`) && /\d+ MiB<\/small>/.test(card), 'Unexpected download or size for ' + id)
    return card.replace(previous, links(info.version) + file.name)
      .replace(/\d+ MiB<\/small>/, Math.round(file.size / 1024 ** 2) + ' MiB</small>')
  })
  check(!remaining.size, 'Missing website builds ' + [...remaining].join(', '))
  return html
}

function checkSite() {
  const info = verifyManifest(JSON.parse(read(join(feed, manifest))), publicKey)
  check(checksums(info) === read(pinnedSums), 'Website checksums differ from the signed preview.')
  const html = read(page)
  check(updatePage(html, info) === html, 'Website versions or installer sizes differ from the signed preview.')
  return info
}

async function run(command, directory, ...extra) {
  if (command === 'check-site' && !directory) return checkSite()
  if (command === 'verify-file' && directory && !extra.length) return verifyFile(resolve(directory))
  check(directory && !extra.length && ['sign', 'verify', 'promote'].includes(command),
    'Usage: node scripts/preview.mjs sign|verify|promote <installer-dir> or node scripts/preview.mjs verify-file <file> or check-site')
  const dir = resolve(directory)
  if (command === 'sign') return sign(dir)
  const local = await verify(dir)
  if (command === 'verify') return local.info
  await checkRelease(local)
  const html = updatePage(read(page), local.info)
  mkdirSync(feed, { recursive: true })
  writeFileSync(pinnedSums, local.list)
  writeFileSync(page, html)
  writeFileSync(join(feed, manifest), local.raw)
  return checkSite()
}

try {
  const info = await run(...process.argv.slice(2))
  if (info) console.log(`Relay preview ${info.version} · ${process.argv[2]} complete · ${info.files.length} installers`)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
