// Choose a suggested download locally. Leave the full list available for overrides.
export async function detectPlatform(nav = navigator) {
  const data = nav.userAgentData
  const ua = nav.userAgent || ''
  const platform = data?.platform || nav.platform || ''
  const legacy = `${nav.platform || ''} ${ua}`
  const device = `${platform} ${legacy}`
  if (data?.mobile || /android|iphone|ipad|ipod|\bios\b|windows phone|mobile/i.test(device)) return 'mobile'
  if (/mac/i.test(device) && nav.maxTouchPoints > 1) return 'mobile'
  if (/cros|chrome os|freebsd|openbsd|netbsd/i.test(device)) return 'unknown'

  const os = /^mac/i.test(platform) || /macintosh/i.test(ua) ? 'mac'
    : /^win/i.test(platform) || /windows/i.test(ua) ? 'windows'
    : /^linux/i.test(platform) || /linux/i.test(ua) ? 'linux'
    : null
  if (!os) return 'unknown'

  // Platform is a low-entropy hint. Ask only for the two fields needed to pick a binary.
  let hints
  try {
    hints = await data?.getHighEntropyValues?.(['architecture', 'bitness'])
  } catch {
    // Permissions Policy or a privacy setting can deny access.
  }
  const arch = hints?.architecture?.toLowerCase()
  const bits = hints?.bitness
  if (bits && bits !== '64') return 'unknown'
  if (arch) {
    if (/^(arm64|aarch64)$/.test(arch) || (arch === 'arm' && bits === '64')) return os + '-arm64'
    if (/^(x64|x86_64|amd64)$/.test(arch) || (arch === 'x86' && bits === '64')) return os + '-x64'
    if (arch !== 'arm' && arch !== 'x86') return 'unknown'
    return os === 'mac' ? 'mac' : 'unknown'
  }

  // Safari reports MacIntel on Apple silicon too. Don't infer Intel from that string.
  if (/arm64|aarch64/i.test(legacy)) return os + '-arm64'
  if (os === 'mac') return 'mac'
  if (/\b(x86_64|amd64|x64)\b/i.test(legacy)) return os + '-x64'
  return 'unknown'
}
