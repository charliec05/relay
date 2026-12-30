# Security policy

## Report a vulnerability

Use [GitHub’s private reporting form](https://github.com/charliec05/relay/security/advisories/new) for issues involving credentials, private conversations, workspace access, scheduled actions or update integrity. If the form is unavailable, open a [blank issue](https://github.com/charliec05/relay/issues/new) asking for a private contact. Leave all technical details out of the public issue.

Include the Relay version or commit, operating system, web or desktop mode, a minimal example using disposable data, and what information or permissions could be affected. Keep real keys, private source code, profile directories and raw transcripts out of the report. Revoke any credential that was exposed.

## What Relay can access

- **Local service.** Relay listens on `127.0.0.1` for personal use. Keep it on a trusted device. Local processes can reach the service. Do not expose it through a public tunnel or shared proxy.
- **Stored data.** Chats, schedules and working copies persist locally. The web profile defaults to `.relay/`. Desktop stores its profile in Relay’s application data folder. Keys entered in the API key fields stay in server memory. Text in prompts, URLs and model settings can persist. CLI sign-ins use each tool’s own credential storage.
- **Model access.** In Auto mode, invited models can receive conversation context and pass information to one another. File access can send project content to a provider. Use Solo for a single model and review provider settings before sharing sensitive work.
- **Local execution.** A Git worktree separates edits. It does not isolate a CLI from the operating system. Use trusted projects and review generated changes before running them. Scheduled tasks can run while the window is closed.

## Desktop updates

Official desktop previews from 0.2.2 onward fetch the [preview manifest](https://charliec05.github.io/relay/updates/preview.json) over HTTPS 15 seconds after launch and every six hours while running. Choosing **Download update** fetches the installer from GitHub Releases, which may redirect to `release-assets.githubusercontent.com`. These requests expose normal network metadata such as your IP address. Relay sends no model credentials, chat content or workspace files to the update service.

Relay verifies the manifest’s Ed25519 signature using the public key bundled with the app. It checks the installer’s size and SHA-256 digest after download and again before opening or installing it. Both download and installation require your approval. Get the first installer from the [project website](https://charliec05.github.io/relay/#download). The Mac preview is ad hoc signed without Apple notarization. The Windows preview lacks a publisher signature.

The signed stable channel is separate. Development sessions and default local builds skip update checks. See the [release guide](desktop/RELEASE.md) for the signing process.
