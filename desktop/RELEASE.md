# Releasing Relay

Choose the channel before building. Each installed client follows the channel baked into its package. A local build or a preview from 0.2.1 or earlier needs a one-time manual install to join an update channel.

| Build | Release tag | How users update |
| --- | --- | --- |
| Local development or default `npm run dist` | None | Install manually. No update checks. |
| [Public preview](#public-preview) with `RELAY_PREVIEW=1` | `preview-X.Y.Z` | Relay checks a signed manifest on GitHub Pages and offers the matching installer from GitHub Releases. |
| [Stable](#stable-channel) with `RELAY_REPO` | `vX.Y.Z` | A separate GitHub Actions workflow produces signed update manifests and OS-signed Mac and Windows builds. |

Relay checks after 15 seconds and every six hours while running. Users can also open **Settings → Desktop updates**. Download and installation require separate clicks. Running jobs block installation. A normal quit leaves pending updates uninstalled. Save drafts and reconnect in-memory API keys after restarting.

Update checks and downloads contact GitHub infrastructure, which can see network requests such as the IP address and requested files. Relay sends no chat content, project files or model credentials in those requests. Keep local profiles, logs, signing material and build output out of Git.

## Public preview

### Prepare the signing Mac

Use a trusted Mac with Node.js 24, npm, Git, Swift from Xcode Command Line Tools and GitHub CLI authenticated for `charliec05/relay`. Build a reviewed, clean commit already pushed to GitHub. Bump the numeric version in both package files before that commit. Use a higher version for every release, including fixes and rollbacks. Reserve tags beginning with `v` for the stable workflow.

The preview key already exists. [The Swift helper](../scripts/preview-key.swift) reads the private Ed25519 key from the maintainer's login Keychain, under **Relay desktop preview signing key**. It does not sync through iCloud. Maintain a secure, encrypted backup of the signing Mac and verify that the key can be recovered before retiring it. Never export private material into the repository, CI logs or release assets.

The public key in `desktop/preview-public-key.json` is pinned in installed clients. The signing command checks that it matches the Keychain item. If the key is missing or mismatched, stop and recover the original key. Do not run `init` or overwrite the public key for a routine release. Losing this key can require every user to reinstall manually. Only run reviewed code on the signing Mac.

### Build and verify seven installers

Run from the repository root in a fresh checkout. Use the same shell for the following steps. Each build gets a separate output directory to keep the architectures distinct.

```sh
set -eu
unset RELAY_REPO RELAY_MAC_UNIVERSAL RELAY_WIN_PUBLISHER
repo=charliec05/relay
version=$(node -p "require('./package.json').version")
commit=$(git rev-parse HEAD)
test -z "$(git status --porcelain)"
test ! -e dist
npm ci
npm test

RELAY_PREVIEW=1 npm run dist -- --mac dmg --arm64 --x64 --publish never -c.directories.output=dist/mac
RELAY_PREVIEW=1 RELAY_MAC_UNIVERSAL=1 npm run dist -- --mac dmg --universal --publish never -c.directories.output=dist/universal
RELAY_PREVIEW=1 npm run dist -- --win nsis --x64 --publish never -c.directories.output=dist/win-x64
RELAY_PREVIEW=1 npm run dist -- --win nsis --arm64 --publish never -c.directories.output=dist/win-arm64
RELAY_PREVIEW=1 npm run dist -- --linux AppImage --x64 --arm64 --publish never -c.directories.output=dist/linux

mkdir dist/preview
cp dist/mac/*.dmg dist/universal/*.dmg dist/win-x64/*.exe dist/win-arm64/*.exe dist/linux/*.AppImage dist/preview/
node scripts/preview.mjs sign dist/preview
node scripts/preview.mjs verify dist/preview
```

Only the universal Mac build gets `RELAY_MAC_UNIVERSAL=1`. It must request a universal DMG on future upgrades, whichever processor is running. [The preview tool](../scripts/preview.mjs) signs the repository, channel, version and all seven filenames, sizes and SHA-256 digests. Verification checks the signature, checksum list and installer bytes. Rebuild and sign again if any installer changes before publication.

### Review and publish the prerelease

Upload only the seven installers and the two generated metadata files. The release tag must point to the reviewed source commit.

```sh
gh release create "preview-$version" --repo "$repo" --target "$commit" \
  --prerelease --draft --title "Relay $version preview" --generate-notes \
  dist/preview/*.dmg dist/preview/*.exe dist/preview/*.AppImage \
  dist/preview/SHA256SUMS.txt dist/preview/preview.json
```

Review all nine assets, the source commit, release notes and platform warnings. Test the installers on clean machines. Publishing makes the downloads public. The existing preview clients continue to use the previously promoted feed until the website deploys.

```sh
gh release edit "preview-$version" --repo "$repo" --draft=false --prerelease
```

### Promote the verified downloads

Run promotion against the same local files. It rechecks the signed data and compares all nine published filenames, URLs, sizes and digests with GitHub's public API. It also refuses to move the site to an older version. If GitHub is still processing the assets, wait and retry. Investigate any persistent mismatch before proceeding.

```sh
node scripts/preview.mjs promote dist/preview
node scripts/preview.mjs check-site
node --test test/platform.test.mjs test/site.test.mjs
git diff -- site/index.html site/updates/preview.json desktop/SHA256SUMS.txt
```

Review the [download page](https://charliec05.github.io/relay/#download) links, sizes and signing notes. To preview the local page, run `python3 -m http.server 8080 --bind 127.0.0.1 --directory site` in a second terminal. Commit the page, signed feed and pinned checksums together. Use the normal review process if branch protection requires a pull request.

```sh
git add site/index.html site/updates/preview.json desktop/SHA256SUMS.txt
git diff --cached --stat
git commit -m "Promote Relay $version preview"
git push origin HEAD:main
```

Wait for **Publish website** on `main`. Check the [public feed](https://charliec05.github.io/relay/updates/preview.json) and downloads while signed out. Run **Test published installers** from Actions on `main`. Each job downloads one installer, checks its pinned digest and tests startup. Test at least one upgrade from a previous preview, including the restart and retained profile. Clean-run checks do not verify every OS warning or an in-place upgrade.

### Preview trust and platform limits

The preview signature authenticates each update against the key in the installed client. Obtain the first installer through a trusted source. The manifest does not establish a verified publisher with Apple or Microsoft.

- **macOS** uses an ad hoc signature without Apple notarization. Relay opens the verified DMG and quits. The user copies Relay into Applications.
- **Windows** uses an unsigned, per-user NSIS installer. Relay opens the verified installer and quits. Security policy or SmartScreen may block it.
- **Linux** replaces a writable, executable type-2 AppImage in place and schedules a restart. The file and its directory must belong to the user and disallow writes by others. Symlinks and hard-linked targets are rejected. The filesystem must support hard links and atomic rename. If the relaunch helper fails to start, Relay attempts to restore the old file. A failure after shutdown can require manual recovery.

If a platform blocks the preview, offer the local web app. Keep OS protections enabled.

## Stable channel

### Set up the release channel

1. Put the Relay project at the root of a public GitHub repository you control. Include the lockfile and `.github/workflows/release.yml`. Keep `.relay`, credentials, signing files and build output out of Git.
2. Protect version tags and restrict who can modify workflows. Create a GitHub Actions environment named `release`. Limit it to approved tags and require a reviewer where possible. Only approve trusted commits, since signing jobs run the code at the tag.
3. Generate an Ed25519 key pair once on a trusted machine. This example writes a private file with restricted permissions in a separate, secure directory. Run it outside the repository. Preserve a secure backup.

```sh
umask 077
openssl genpkey -algorithm Ed25519 -out relay-signing.pem
openssl pkey -in relay-signing.pem -pubout -outform DER | openssl base64 -A
```

Save the printed public value as the repository **variable** `RELAY_UPDATE_PUBLIC_KEY`. With GitHub CLI authenticated as the release administrator and `RELAY_REPO` set to the actual owner/repository, send the private key directly to the environment secret store.

```sh
openssl pkcs8 -topk8 -nocrypt -in relay-signing.pem -outform DER | openssl base64 -A |
  gh secret set RELAY_UPDATE_PRIVATE_KEY --env release --repo "$RELAY_REPO"
```

4. Add the following **secrets** to the same environment. Keep credentials out of the repository and app.

| Secret | Value |
| --- | --- |
| `RELAY_UPDATE_PRIVATE_KEY` | Base64 PKCS#8 DER Ed25519 signing key from the previous step |
| `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD` | Base64 Developer ID Application certificate with its private key in PKCS#12 format, and its password |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | Apple notarization credentials and developer team |
| `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` | Base64 Windows Authenticode PFX with its private key, and its password |
| `RELAY_WIN_PUBLISHER` | Exact common name on the Windows signing certificate |

The workflow derives `RELAY_REPO` from the repository running it. The desktop app reads this value and the public key from packaged metadata. It needs no GitHub token. Hardware-backed or cloud signing services require different runner and signing configuration than the PFX example.

### Build, review and publish

1. Bump the stable `X.Y.Z` version in `package.json` and the lockfile together. Commit the change. Push a matching `vX.Y.Z` tag on the reviewed commit.
2. GitHub Actions runs offline tests on Linux and builds all three platforms with direct publishing disabled. It checks the installer hashes, signs the three manifests and creates a **draft**. The workflow never publishes the draft automatically.
3. Check all nine assets, signatures and release notes. Install the draft builds on test machines and confirm they start. Publish the reviewed draft as the latest stable release. The GitHub updater reads public releases only. To exercise end-to-end upgrades before a public rollout, build two successive versions using a separate public test repository and separate credentials.
4. From the previous signed build, check for updates, download and restart. Verify the new version and local workspace. For a rollback, ship a corrected release with a higher version.

| Platform | Required draft assets |
| --- | --- |
| macOS | Intel and Apple silicon DMG and ZIP pairs, plus a single `latest-mac.yml` |
| Windows | x64 NSIS installer and `latest.yml` |
| Linux | x86_64 AppImage and `latest-linux.yml` |

### Stable update behavior and limits

The update client accepts only newer stable releases from its packaged GitHub source. The signed data binds the repository, platform, version, filenames, sizes when provided and SHA-512 digests. Relay verifies the downloaded file against the signed digest and checks it again before asking the updater to restart. The client uses full installers. Release notes and arbitrary URLs from the renderer cannot select an installer.

Install the macOS app in a writable Applications folder before updating. macOS also checks the signing identity through Squirrel.Mac. Windows requires the configured Authenticode publisher. Linux updates are for the writable AppImage only. Linux relies on the pinned Ed25519 key for publisher authentication, so verify the initial download through a trusted distribution channel. Losing that key or moving the repository can require a fresh manual installation. Plan a transition signed by the old key before rotating credentials.

See the [electron-builder update guide](https://www.electron.build/docs/features/auto-update/), [code signing guide](https://www.electron.build/docs/features/code-signing/) and [GitHub draft release command](https://cli.github.com/manual/gh_release_create). The lockfile pins electron-builder 26 and electron-updater 6. Relay uses its own manifest signature field with these versions.
