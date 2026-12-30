# Releasing Relay

Local builds do not contact an update server. To deliver new versions inside Relay, distribute a signed release build first. Existing local builds need a one-time manual install of that version. No repository, credentials or update service ships with this source tree.

## Set up the release channel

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

## Build, review and publish

1. Bump the stable `X.Y.Z` version in `package.json` and the lockfile together. Commit the change. Push a matching `vX.Y.Z` tag on the reviewed commit.
2. GitHub Actions runs offline tests on Linux and builds all three platforms with direct publishing disabled. It checks the installer hashes, signs the three manifests and creates a **draft**. The workflow never publishes the draft automatically.
3. Check all nine assets, signatures and release notes. Install the draft builds on test machines and confirm they start. Publish the reviewed draft as the latest stable release. The GitHub updater reads public releases only. To exercise end-to-end upgrades before a public rollout, build two successive versions using a separate public test repository and separate credentials.
4. From the previous signed build, check for updates, download and restart. Verify the new version and local workspace. For a rollback, ship a corrected release with a higher version.

| Platform | Required draft assets |
| --- | --- |
| macOS | Intel and Apple silicon DMG and ZIP pairs, plus a single `latest-mac.yml` |
| Windows | x64 NSIS installer and `latest.yml` |
| Linux | x86_64 AppImage and `latest-linux.yml` |

## Website downloads

The [download page](https://charliec05.github.io/relay/#download) links to a specific public release so prereleases and signed updates stay separate. After publishing a new desktop build, update the tag, version, filenames, rounded sizes in MiB, checksums link and signing notes in `site/index.html`. Check that every supported architecture has a public asset. If the platform list changes, update `site/platform.js` and the website tests as well.

Preview the page with `python3 -m http.server 8080 --bind 127.0.0.1 --directory site`. Run `node --test test/platform.test.mjs test/site.test.mjs`. Pushing website changes to main deploys only the contents of `site/` to GitHub Pages. Verify downloads while signed out.

For the preview channel, commit the local build’s `desktop/SHA256SUMS.txt` alongside the links. Run **Test published installers** from Actions on main. Each temporary machine downloads its own build without credentials, verifies the pinned digest and checks startup. Windows runs the normal one-click setup. macOS checks the bundle after copying it from its DMG. Linux uses a virtual display and the AppImage extraction option so the runner does not need FUSE. Test browser warnings, publisher identity and desktop integration separately on end-user systems.

## Update behavior and limits

Relay checks after 15 seconds and every six hours while running. The desktop menu also offers a manual check. Download and installation require separate user actions. Installation waits for running tasks to finish and requires another click if a task is active. Normal quit does not install a pending update.

The update client accepts only newer stable releases from its packaged GitHub source. The signed data binds the repository, platform, version, filenames, sizes when provided and SHA-512 digests. Relay verifies the downloaded file against the signed digest and checks it again before asking the updater to restart. The client uses full installers. Release notes and arbitrary URLs from the renderer cannot select an installer.

Install the macOS app in a writable Applications folder before updating. macOS also checks the signing identity through Squirrel.Mac. Windows requires the configured Authenticode publisher. Linux updates are for the writable AppImage only. Linux relies on the pinned Ed25519 key for publisher authentication, so verify the initial download through a trusted distribution channel. Losing that key or moving the repository can require a fresh manual installation. Plan a transition signed by the old key before rotating credentials.

See the [electron-builder update guide](https://www.electron.build/docs/features/auto-update/), [code signing guide](https://www.electron.build/docs/features/code-signing/) and [GitHub draft release command](https://cli.github.com/manual/gh_release_create). The lockfile pins electron-builder 26 and electron-updater 6. Relay uses its own manifest signature field with these versions.
