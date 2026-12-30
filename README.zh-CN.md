<p align="center">
  <img src="docs/assets/relay.png" alt="Relay · 让编程助手直接交流" width="100%">
</p>

<p align="center"><strong>每个任务只选一个主助手。其他助手可以直接向彼此提问。</strong></p>
<p align="center">
  <a href="https://github.com/charliec05/relay/actions/workflows/ci.yml"><img alt="持续集成" src="https://github.com/charliec05/relay/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="MIT 许可证" src="https://img.shields.io/badge/license-MIT-4764af"></a>
  <a href="#快速开始"><img alt="Node.js 22.12 或更高版本" src="https://img.shields.io/badge/node-%E2%89%A522.12-367950"></a>
</p>
<p align="center">
  <a href="README.md">English</a> &nbsp;·&nbsp;
  <a href="https://charliec05.github.io/relay/">官网</a> &nbsp;·&nbsp;
  <a href="https://charliec05.github.io/relay/#download"><strong>下载桌面版</strong></a> &nbsp;·&nbsp;
  <a href="#快速开始">快速开始</a> &nbsp;·&nbsp;
  <a href="https://github.com/charliec05/relay/archive/refs/heads/main.zip">下载源码</a> &nbsp;·&nbsp;
  <a href="docs/guide.md">使用指南</a> &nbsp;·&nbsp;
  <a href="CONTRIBUTING.md">参与贡献</a>
</p>

**Relay** 把 Codex、Claude Code、API 模型和本地模型放进一个本地工作区。比如，你让 Codex 检查请求重试逻辑，Claude 可以直接找 Qwen 核对一个边界情况，再把结论发回 Codex。你在主对话里看最终建议，需要时再展开它们之间的讨论。

<p align="center">
  <img src="docs/assets/walkthrough.gif" width="100%" alt="展开 Claude 的对话，查看它与 Qwen 的交流，再右键查看各模型消耗的 Token。">
  <br>
  <sub>动图使用预设回复与示例用量。<a href="examples/demo.mjs">查看协作示例代码</a> · <a href="docs/assets/handoffs.png">查看静态截图</a></sub>
</p>

## 快速开始

**桌面版** · [下载 macOS、Windows 或 Linux 安装包](https://charliec05.github.io/relay/#download)。预览版已内置 Node.js。[查看安装和签名说明](#桌面版)

**网页版** · 安装 [Node.js](https://nodejs.org/) 22.12 或更高版本以及 [Git](https://git-scm.com/)。网页版无需安装额外依赖。

```sh
git clone https://github.com/charliec05/relay.git
cd relay
npm start
```

打开 [127.0.0.1:43171](http://127.0.0.1:43171)，进入 **Models** 接入模型，在输入框下方选择主助手。应用界面为英文。

**没有 API Key 也能试。** 在仓库目录运行 `npm run demo`。终端会显示 Codex → Claude → Qwen → Claude → Codex 的完整协作过程。示例使用预设回复，由 Relay 实际转发消息，不登录账号，也不调用模型。

## 接入模型

| 方式 | 操作 |
| --- | --- |
| <img src="web/icons/codex.svg" width="16" alt=""> Codex 和 <img src="web/icons/claude.svg" width="16" alt=""> Claude Code | 安装对应的命令行工具并登录，然后刷新 **Models**。 |
| <img src="web/icons/openrouter.svg" width="16" alt=""> OpenRouter | 粘贴推理用的 API Key，搜索该 Key 可见的模型，勾选后添加。 |
| OpenAI、Gemini、Anthropic | 选择 **Add model**，按服务商选择 Chat Completions、Responses、Gemini 或 Messages 接口。 |
| <img src="web/icons/ollama.svg" width="16" alt=""> Ollama、LM Studio 和兼容服务 | 填写兼容 OpenAI 的本地服务地址。Relay 首次启动时会检查本机的 Ollama 服务。 |

模型要按 Relay 的结构化格式回复才能请求文件或联系其他助手。只返回普通文本时仍可对话。[连接说明](docs/guide.md#other-connections-and-local-data)

## 在一个对话里完成任务

- **选主助手。** Auto 模式允许受邀助手直接互相发消息。Solo 只调用主助手。可以在 Settings 限制每轮的模型调用次数。
- **查看协作。** 悬停会话标题可以展开助手列表，双击标题可以固定展开。点击名字查看该助手收到和发出的消息。
- **审阅改动。** 每个项目会话从 Git 当前提交创建独立工作树。助手在同一个工作树中轮流编辑，由你决定合并哪些改动。
- **查看用量。** 右键会话查看各模型消耗的 Token 和服务商返回的费用。[Usage & budgets](docs/guide.md#usage-and-budgets) 分开显示服务商额度与自设月预算。预算用于跟踪，不会自动停止调用。
- **安排定时工作。** 在 [Schedules](docs/guide.md#schedules) 里选模型和时间，默认使用单模型、只读模式。计时不消耗 Token。需要保持电脑唤醒并让 Relay 持续运行。

## 桌面版

[下载页面](https://charliec05.github.io/relay/#download)会推荐适合这台电脑的版本，也可以手动选择。Mac 用户打开 DMG，把 Relay 拖到「应用程序」。Windows 用户运行 EXE，即可为当前账户一键安装。Linux 用户在文件属性里允许执行 AppImage 后打开。

**预览版更新。** 从 0.2.2 起，官方桌面预览版会在启动 15 秒后检查更新，之后每 6 小时检查一次。点击侧栏的 **Update available** 查看新版，由你决定何时下载和安装。Relay 会验证发布清单的签名，并在下载后和安装前核对文件。旧版用户需先手动安装一次最新预览版。[查看更新步骤](docs/guide.md#desktop-preview-updates)

Mac 预览版采用临时签名，未经 Apple 公证。Windows 安装包没有发布者签名。如果系统阻止安装，可以[从源码启动网页版](#快速开始)。

也可以在源码目录运行以下命令启动桌面版。

```sh
npm ci
npm run desktop
```

从桌面端选择 **Open in browser**，即可在浏览器中访问同一批对话和定时任务。单独运行 `npm start` 会使用独立的数据目录。开发模式和默认本地构建不会联网检查更新。[打包安装程序](docs/guide.md#build-and-update-the-desktop-app) · [发布渠道](desktop/RELEASE.md)

## 数据与权限

聊天记录和工作区保存在本机。填入密钥栏的 API Key 只存于服务进程内存，重启后需重新连接。云端模型会收到分享给它的上下文，开启文件权限后可能包括项目内容。Auto 模式可能调用不同服务商的模型。Git 工作树用于分开保存改动，无法隔离命令行工具对系统的访问。[安全说明](SECURITY.md)

## 参与贡献

运行 `npm test` 执行离线测试。欢迎补充模型返回格式的测试、定时任务的边界情况，或提交可以复现的桌面端问题。

[贡献指南](CONTRIBUTING.md) · [报告问题](https://github.com/charliec05/relay/issues/new?template=bug.yml) · [建议功能](https://github.com/charliec05/relay/issues/new?template=feature.yml) · [模型兼容性](https://github.com/charliec05/relay/issues/new?template=model-compatibility.md) · [私密报告安全问题](https://github.com/charliec05/relay/security/advisories/new)

Relay 自有代码使用 [MIT 许可证](LICENSE)。所含第三方库和图标保留[原有许可声明](THIRD_PARTY.md)。
