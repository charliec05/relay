#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
url="http://127.0.0.1:${RELAY_PORT:-43171}"
if /usr/bin/curl -fsS --max-time 1 "$url/relay.svg" 2>/dev/null | /usr/bin/cmp -s - web/relay.svg; then
  /usr/bin/open "$url"
  exit 0
fi
if ! command -v node >/dev/null || ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 12) ? 0 : 1)'; then
  echo 'Install Node.js 22.12 or later.'
  exit 1
fi
echo "Starting Relay. Keep this window open. Press Control + C to stop."
exec node server/main.mjs --open
