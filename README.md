<p align="center">
  <img src="docs/assets/relay.png" alt="Relay — Coding agents that talk to each other." width="100%">
</p>

<p align="center">
  <strong>Pick one lead for each chat. Your other agents can ask each other for help.</strong>
</p>
<p align="center">
  <a href="https://github.com/charliec05/relay/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/charliec05/relay/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-4764af"></a>
  <a href="#quick-start"><img alt="Node.js 22.12 or later" src="https://img.shields.io/badge/node-%E2%89%A522.12-367950"></a>
</p>
<p align="center">
  <a href="README.zh-CN.md">简体中文</a> &nbsp;·&nbsp;
  <a href="https://charliec05.github.io/relay/">Website</a> &nbsp;·&nbsp;
  <a href="https://charliec05.github.io/relay/#download"><strong>Download Relay</strong></a> &nbsp;·&nbsp;
  <a href="#quick-start">Quick start</a> &nbsp;·&nbsp;
  <a href="https://github.com/charliec05/relay/archive/refs/heads/main.zip">Download source</a> &nbsp;·&nbsp;
  <a href="docs/guide.md">User guide</a> &nbsp;·&nbsp;
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

**Relay** is a local workspace for Codex, Claude Code and API or local models. Ask Codex to review a retry policy. Claude can check the logic, ask Qwen about a zero-second delay, then send the finding back to Codex. You get one answer and can open any part of the exchange.

<p align="center">
  <img src="docs/assets/walkthrough.gif" width="100%" alt="A retry policy review in Relay. Open Claude’s conversation to see the direct exchange with Qwen, then inspect tokens by model.">
  <br>
  <sub>Scripted example with sample token counts. <a href="examples/demo.mjs">See the routing example</a> or <a href="docs/assets/handoffs.png">view a still image</a>.</sub>
</p>

## Quick start

**Desktop** · [Download for macOS, Windows or Linux](https://charliec05.github.io/relay/#download). The preview includes Node.js. See [installation and signing details](#desktop).

**Web** · Install [Node.js](https://nodejs.org/) 22.12+ and [Git](https://git-scm.com/). The web app runs directly from the checkout.

```sh
git clone https://github.com/charliec05/relay.git
cd relay
npm start
```

Open [127.0.0.1:43171](http://127.0.0.1:43171). In **Models**, connect a provider or use a signed-in CLI. Choose the lead in the composer and send your first task.

**Want to try the handoffs without an API key?** Run `npm run demo` in the repo. It routes four messages through the real engine using scripted replies, prints the conversation and exits. No model requests or account setup.

## Bring your models

| Connect | How |
| --- | --- |
| <img src="web/icons/codex.svg" width="16" alt=""> Codex &nbsp; <img src="web/icons/claude.svg" width="16" alt=""> Claude Code | Install and sign in to the CLI you use. Refresh **Models**. |
| <img src="web/icons/openrouter.svg" width="16" alt=""> OpenRouter | Paste an inference key, search the catalog available to it and select models. |
| <img src="web/icons/openai.svg" width="16" alt=""> OpenAI &nbsp; <img src="web/icons/gemini.svg" width="16" alt=""> Gemini &nbsp; <img src="web/icons/claude.svg" width="16" alt=""> Anthropic | **Add model** supports Chat Completions, Responses, Gemini and Messages APIs. |
| <img src="web/icons/ollama.svg" width="16" alt=""> Ollama, LM Studio & compatible servers | Point an OpenAI-compatible connection at a local server. Relay probes Ollama on first launch. |

Custom models need to follow Relay’s structured reply format to request files or contact peers. Plain text replies still work for chat. [Connection details](docs/guide.md#other-connections-and-local-data)

## Follow the work

- **Choose the lead per chat.** In Auto, any invited agent can send work directly to another. Use Solo to keep the conversation with one model. Set a call limit in Settings.
- **Open a side conversation.** Hover over a title or double-click it to pin the agent list. Select a name to read its messages. Your lead keeps the main thread.
- **Review a diff.** A project chat starts at Git HEAD in its own worktree. Agents share that folder and take turns editing. You decide what to merge.
- **Check the cost.** Right-click a chat for tokens and reported costs by model. [Usage & budgets](docs/guide.md#usage-and-budgets) separates provider balances from monthly targets you set locally.
- **Schedule a review.** Choose a time and a model. The local timer uses no tokens. [Scheduled tasks](docs/guide.md#schedules) start in Solo and Read only by default. Keep the computer awake and Relay running.

## Desktop

[Choose an installer](https://charliec05.github.io/relay/#download) or take the recommendation for your computer. On a Mac, open the DMG and drag Relay to Applications. On Windows, run the one-click installer for your account. On Linux, allow execution in the AppImage’s properties and open it.

**Preview updates.** Starting with 0.2.2, official desktop previews check for a signed update 15 seconds after launch and every six hours. Click **Update available** in the sidebar to review the download. You choose when to download and install it. If you use an older preview, install the latest version manually once. [Update instructions](docs/guide.md#desktop-preview-updates)

The Mac preview has an ad hoc signature and no Apple notarization. The Windows installer is unsigned. If your system blocks installation, use the [web app](#quick-start).

Developers can also start the desktop app from a source checkout.

```sh
npm ci
npm run desktop
```

Choose **Open in browser** from the desktop menu to use the same chats and schedules in a browser. A standalone `npm start` server has its own profile. Development and default local builds skip update checks. [Build installers](docs/guide.md#build-and-update-the-desktop-app) · [Release channels](desktop/RELEASE.md)

## What stays local?

Relay stores chats and workspaces on your computer. Keys entered in key fields stay in memory and need to be reconnected after a restart. Cloud models receive the context you share with them, including files when access is enabled. In Auto, invited agents may use different providers. A Git worktree separates changes, but it does not sandbox a CLI. [Security and privacy](SECURITY.md)

## Contribute

Run `npm test` for the offline suite. A useful first contribution is a regression test for a provider response, an edge case in scheduling or a reproducible desktop issue.

[Contributor guide](CONTRIBUTING.md) · [Report a bug](https://github.com/charliec05/relay/issues/new?template=bug.yml) · [Suggest a feature](https://github.com/charliec05/relay/issues/new?template=feature.yml) · [Model compatibility](https://github.com/charliec05/relay/issues/new?template=model-compatibility.md) · [Report a security concern privately](https://github.com/charliec05/relay/security/advisories/new)

Relay is available under the [MIT License](LICENSE). [Third-party notices](THIRD_PARTY.md) cover included libraries and icons.
