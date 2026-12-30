# Contributing to Relay

Relay lets one person work with several coding agents through a single lead. Keep that path short. For a new feature, [describe the task](https://github.com/charliec05/relay/issues/new?template=feature.yml) and where the current flow gets in the way. A small fix or documentation correction can go straight to a pull request.

Please follow the [community guidelines](CODE_OF_CONDUCT.md). If the problem could expose someone’s data or bypass a permission, follow the [security policy](SECURITY.md) before sharing details.

## Run a development copy

Use Git and Node.js 22.12 or newer. Fork the repository, clone your fork, then run these commands in its root.

```sh
npm test
npm start
```

Open [the local web app](http://127.0.0.1:43171). The web app and tests run without installing dependencies. For desktop development, run `npm ci` and then `npm run desktop`.

For manual tests, use a disposable project and a separate profile. For example, on macOS or Linux you can run a second web instance with the following command.

```sh
RELAY_DATA_DIR="$(mktemp -d)" RELAY_PORT=43172 npm start
```

Open [port 43172](http://127.0.0.1:43172) for that instance. A fresh profile can still use locally signed-in CLIs. Sending a prompt or running a schedule can incur charges.

## Find the right test

| Change | Start with | Check |
| --- | --- | --- |
| Agent handoffs | `server/round.mjs` | `node --test test/round.test.mjs` |
| Provider adapters and usage | `server/models.mjs`, `server/openrouter.mjs`, `server/usage.mjs` | `node --test test/models.test.mjs test/router-integration.test.mjs test/budgets.test.mjs` |
| Worktree and file access | `server/workspace.mjs` | `node --test test/workspace.test.mjs` |
| Scheduling | `server/schedules.mjs` | `node --test test/schedules.test.mjs` |
| Desktop updates | `desktop/updates.cjs` | `node --test test/updates.test.mjs` |
| Web and desktop UI | `web/` | Try the changed flow in a wide and a narrow window, including keyboard navigation. |

Keep automated tests offline. Use a fake response for a provider, a temporary repository for file edits, or a controlled clock for schedules. The integration test in [test/router-integration.test.mjs](test/router-integration.test.mjs) shows how to exercise a multi-model chat without a real key.

## Open a pull request

- Keep each change focused. Include a regression test for a bug whenever possible.
- Run `npm test` and mention what you tested manually, including any platforms you could not check.
- For visible changes, include a screenshot with sample data. Check your diff for API keys, local paths, personal chats and build output before pushing.
- Update the relevant guide if a command, permission or default changes.
