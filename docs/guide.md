# Relay user guide

[Project home](../README.md) · [简体中文](../README.zh-CN.md)

A local workspace for conversations between coding agents. Choose a lead for each chat. The lead can invite collaborators, who can talk to each other and return their results to the lead.

## Start

Start a blank chat without Git or install Git to work on a repository. Plain folders support named file reads and edits. Automatic file lists, diffs and project worktrees require Git. After installing Git, start a new chat to use these features. Connect a model under **Models** or use a locally signed-in CLI.

**Web** · Install Node.js 22.12 or later. Run `npm start` here and open [Relay](http://127.0.0.1:43171). On macOS you can also double-click **启动 Relay.command**. No dependency install is required for the web app. Keep the Terminal window open. Close a browser tab to leave jobs running, press the square button to stop one run or use Control + C in Terminal to stop Relay.

**Desktop** · [Download Relay](https://charliec05.github.io/relay/#download) for your computer. On macOS, open the DMG for your processor and drag Relay to Applications. On Windows, run the per-user installer to install and open Relay. On Linux, make the AppImage executable and open it. Desktop includes its own Node.js runtime. The Mac preview has an ad hoc signature and no Apple notarization. The Windows preview installer is unsigned. Use the web app if your system blocks installation.

The desktop app starts a local server on a private loopback port. Choose **Open in browser** in the Relay menu or the tray to use the same chats, keys, schedules and workspaces in both windows. The separate `npm start` server uses a different profile. There is no cloud sync. Closing the desktop window with active work or enabled schedules keeps Relay running in the tray where available. Use **Quit Relay** to stop the service.

## Work with agents

- Select **New chat** and use the model selector in the lower left of the composer to choose the lead. You can change the lead between messages.
- **Auto** lets the lead invite eligible collaborators. Only invited participants receive the task, recent conversation and instructions addressed to them. They can pass work directly to another agent. **Solo** calls only the lead.
- Hover briefly over a title to reveal its collaborators. Double-click to keep the list open. Select a name to read its messages, then select **Back to chat**.
- Try asking the lead to create a small JavaScript function and have a second model review it. For an explicit handoff, tell the lead which model should send its draft to which reviewer.
- A blank chat starts with an empty folder. A project chat gets a worktree based on the selected repository’s HEAD. Existing uncommitted changes stay in the original checkout. Agents in the same chat share one folder. Review **Changes** and open the folder before committing or merging yourself.
- In **Can edit**, agents take turns to avoid simultaneous writes. In **Read only**, up to four collaborators can run concurrently. Separate chats can run at the same time. **Settings** controls the maximum number of model calls per message. The default is eight, including follow-up reads and the lead’s final reply.
- Use trusted repositories and providers. Git worktrees separate edits but do not provide virtual machine isolation. CLI tools rely on their own permission controls. File filters cannot detect every secret.

## OpenRouter

1. Choose **Models → OpenRouter → Connect** or **Connect OpenRouter** in the lead selector.
2. Paste a regular inference key in the password field. A paste triggers discovery. For manual input, press **Connect**. Only metadata is requested during discovery.
3. Browse the key’s text model catalog. Search by name or provider and optionally select **Free only**. The list shows context windows and published input/output prices per million tokens. Provider availability, limits, fees for other features and actual credits can still affect inference.
4. Check the models you want to add. Automatic collaboration is enabled by default for selected models and can send them your chat context. File access is opt-in. Review both controls before selecting **Add models**. Pick a lead with the play button or the composer.
5. **Browse** reopens the catalog. Refresh to recheck access and spending. **Change key** updates the shared connection for all linked models. **Disconnect** clears the in-memory key while keeping the model configurations. Reconnect after restarting the server.

Discovery uses the [key-filtered model catalog](https://openrouter.ai/docs/api_reference/models) and [current key limits](https://openrouter.ai/docs/api_reference/limits). Key spending and remaining limits apply across uses of that key. They do not measure account credit balance or a single chat. No fallback to the public catalog is used when discovery fails.

## Chat usage

Hover over a chat title for about one second for a summary. Right-click it or choose **… → Usage** for per-model input, output, total tokens and USD cost. All collaborators and the final lead response count. The figures come from model responses, including [OpenRouter usage accounting](https://openrouter.ai/docs/cookbook/administration/usage-accounting). Model names use the response ID when available, otherwise the configured ID or CLI default label.

- An em dash means the provider did not report a figure. Explicit zero charges show as $0.00.
- An asterisk marks a partial sum. A leading ≈ marks a cost that includes estimates. Claude Code estimates are not subscription invoices.
- Interrupted requests can consume quota even if no usage is returned. Conversations without recorded usage cannot be backfilled. Data is local to this Relay installation.

## Usage and budgets

Choose **Usage & budgets** in the sidebar and select a model. Refresh to request a new balance. The provider panel uses the configured key and sends no chat prompts.

| Connection | Data shown |
| --- | --- |
| OpenRouter | Spend against the current key limit, remaining amount and percentage when a positive cap is available. Account credits, workspace limits and daily free requests appear when the key exposes them. All models using the same key share the same provider figures. |
| DeepSeek | Available balances from `https://api.deepseek.com` or its `/v1` base |
| Kimi | Available balance for `https://api.moonshot.ai/v1` or `https://api.moonshot.cn/v1` |
| Other APIs and CLI sign-ins | Locally recorded usage and optional monthly targets. Relay has no subscription totals for these connections. |

A balance alone cannot indicate a percentage spent. Under **Recorded in Relay**, set monthly targets in USD or tokens for a single agent or **All agents**. Empty fields clear targets. These track this installation's recorded use across chats for the current UTC month, including scheduled and archived chats. They do not enforce spending limits. For older chats Relay imports only recorded totals with a single UTC date and an identifiable agent. Unreported values remain unknown.

## Schedules

1. Open **Schedules → New schedule**. Select the lead, enter the prompt and choose a one-time, daily, weekly or repeating interval of at least five minutes. Use the local time on this computer.
2. Optionally choose a Git repository. Each run starts a new chat with its own workspace based on the latest commit at launch. The defaults are **Solo** and **Read only**. Enable collaborators and editing only when appropriate.
3. Choose **Create schedule**. The local clock checks every 15 seconds for free. Only task execution uses the selected model. Choose a low-cost or local model to limit spending. A run can make several calls, subject to the limit in Settings.
4. Pause, resume, edit or remove a schedule from **Schedules**. **Run now** starts a real task and consumes a one-time schedule. **History** links to the latest ten runs.

Relay must be running on an awake computer. Overlapping triggers are skipped. Runs more than a minute late are marked missed, with no automatic catch-up. Schedules persist locally. API keys stay in memory, so reconnect them after each service restart or update. A task with an unavailable lead fails without switching to a different model.

## Other connections and local data

Codex and Claude Code use their local sign-ins. Run `codex login` or `claude auth login` and refresh **Models** when needed. Local sign-in status cannot guarantee remote authorization. Codex can run commands. Claude Code is limited to file tools here.

**Add model** also supports OpenAI-compatible Chat Completions, OpenAI Responses, Anthropic Messages, Gemini, Ollama and LM Studio. Use a versioned base URL and load model IDs or enter one manually. On first startup Relay checks the local Ollama service and adds its first available model, if any.

API agents can read filtered text and diffs when file access is enabled. In edit mode they can create or replace up to 10 files and 128 KiB per batch. They cannot run commands directly. Handoffs and file operations depend on the model following a structured JSON format. Plain text responses are displayed as text.

Relay binds to 127.0.0.1. The standalone web version keeps chats, prompts, usage and configuration in `.relay/state.json` and workspaces in `.relay/workspaces/`. Desktop keeps these under `workspace` in Relay's OS application data folder. API keys entered through the key fields stay in server memory. Never place keys in chat text, model names or URLs. Archive hides a chat and retains its files. For standalone web, `RELAY_PORT` and `RELAY_DATA_DIR` control the port and data directory. Run only one server per directory. Treat the local profile as private and never include it in a distributed build.

## Desktop preview updates

Official previews from 0.2.2 onward check for updates 15 seconds after launch and every six hours while running. If you use an earlier version, [install the latest preview](https://charliec05.github.io/relay/#download) manually once.

1. Click **Update available** in the sidebar or open **Settings → Desktop updates** to check manually.
2. Choose **Download update**. Relay verifies the [signed release information](../SECURITY.md#desktop-updates) and checks the file after download and again before opening or installing it.
3. Save drafts and let running tasks finish. If Relay reports a busy task, click the install button again once the task ends.

| Platform | Finish the update |
| --- | --- |
| macOS | Choose **Open disk image**. Relay quits. Drag the new app into Applications, replace the previous copy and reopen Relay. |
| Windows | Choose **Open installer**. Relay quits and the installer updates the app for your account. |
| Linux | Choose **Restart and install** to replace the running AppImage and relaunch Relay. Keep the executable in a writable folder you own. |

Reconnect API keys after restarting, especially if scheduled tasks use them.

### Verify the first installer

With Node.js and a trusted copy of the source matching the current download page, run `node scripts/preview.mjs verify-file /path/to/installer` from the project root. Keep the original filename. This checks the project signature and file digest offline. Operating system publisher checks still apply.

## Build and update the desktop app

Run `npm ci` in the project root, then `npm run desktop` to develop. The following local builds use Electron and electron-builder. Run the command for the target OS on a matching build host. Packages go to `dist/`.

```sh
npm run dist -- --mac --arm64 --x64 --publish never
npm run dist -- --win nsis --x64 --publish never
npm run dist -- --linux AppImage --x64 --publish never
```

Development sessions and the default local builds above do not contact an update service. The official preview and signed stable channels are separate. See the [release guide](../desktop/RELEASE.md) for packaging and signing.

## Tests

Run `npm test` for offline tests using disposable Git repositories, local CLI substitutes and simulated HTTP responses. See [THIRD_PARTY.md](../THIRD_PARTY.md) for included libraries and licenses.
