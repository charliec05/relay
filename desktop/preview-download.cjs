'use strict'

// Keep Chromium's native download handling and platform attachment metadata.
// This in-memory session is never attached to a renderer.
function createDownloader(session) {
  let pending
  function allowed(address) {
    if (!pending) return false
    if (address === pending.url) return true
    try {
      const u = new URL(address)
      return u.origin === 'https://release-assets.githubusercontent.com' && !u.username && !u.password
    } catch { return false }
  }
  session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !allowed(details.url) }))
  session.on('will-download', (event, item) => {
    const chain = item.getURLChain()
    if (!pending || pending.active || chain[0] !== pending.url || !chain.every(allowed) || item.getTotalBytes() > pending.size) {
      event.preventDefault()
      pending?.cancel()
      return
    }
    pending.start(item)
  })
  return function download(url, dest, size, progress, signal) {
    return new Promise((resolve, reject) => {
      if (pending) return reject(Error('Another download is in progress'))
      const job = { url, size, start, cancel }
      pending = job
      let timer = setTimeout(cancel, 60_000)
      function finish(ok) {
        if (pending !== job) return
        pending = null
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
        if (ok) resolve()
        else reject(Error('Download interrupted'))
      }
      function cancel() {
        if (pending !== job) return
        finish(false)
        job.active?.cancel()
      }
      function start(item) {
        job.active = item
        clearTimeout(timer)
        timer = setTimeout(cancel, 15 * 60_000)
        item.setSavePath(dest)
        item.on('updated', (_, state) => {
          if (pending !== job) return
          const bytes = item.getReceivedBytes()
          if (state === 'interrupted' || bytes > size) return cancel()
          progress(Math.floor(100 * bytes / size))
        })
        item.once('done', (_, state) => finish(state === 'completed'))
      }
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) return cancel()
      try { session.downloadURL(url) } catch { cancel() }
    })
  }
}

module.exports = { createDownloader }
