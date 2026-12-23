# Cyber Agents ⚡ — 养一支属于你自己的 agent 团队

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="brand/banner.jpg" alt="Cyber Agents — 养一支属于你自己的 agent 团队" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue?style=flat-square" alt="License: Apache 2.0"></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%E2%89%A522.19-brightgreen?style=flat-square" alt="Node.js 22.19+"></a>
  <img src="https://img.shields.io/badge/platforms-Linux%20%7C%20macOS%20%7C%20Windows-lightgrey?style=flat-square" alt="Platforms: Linux, macOS, Windows">
</p>

Cyber Agents 是一个开源、本地的多智能体平台，帮你养一支属于自己的 AI agent 团队。每个 agent 都是一个独立的工作空间——身份、技能、知识、工作流、记忆和规则，都是你机器上的普通文件，用 Git 做版本管理。桌面上一个卡片，就是一个 agent。

**每个 agent 都拥有自己的资产**——技能、知识、工作流和记忆都是它工作区里的普通文件——内部由 [pi](https://github.com/earendil-works/pi) 驱动。

**你的，没有套路。** 状态、记忆和凭据都在你自己的硬件上。模型和运行时都是可插拔的——换掉它们不用动你的团队。没有账号，没有托管服务：你的 agent 只为你工作，就在你的机器上。

<p align="center">
  <img src="brand/agents-desktop.jpg" alt="Cyber Agents 桌面 — 一个卡片就是一个 agent" width="100%">
  <br>
  <em>一个卡片，一个 agent —— 你的团队，就在你的桌面上。</em>
</p>

[理念](#理念) · [安装](#安装) · [快速开始](#快速开始) · [整体结构](#整体结构) · [安全](#安全) · [许可](LICENSE)

## 安装

需要 **Node.js 22.19+** 和 **git**。先克隆仓库，再按你的系统执行：

```bash
git clone https://github.com/ylbazgbz/cyber-agents.git
cd cyber-agents
```

### Linux

```bash
bash common/scripts/install.sh   # 安装依赖（仓库根 + common/ui）
npm start                        # 然后打开 http://localhost:12077
```

### macOS

```bash
xcode-select --install           # 安装 git（已装可跳过）
# 安装 Node.js 22.19+：官网安装包，或 `brew install node`
bash common/scripts/install.sh
npm start                        # 然后打开 http://localhost:12077
```

### Windows

用 **Git Bash**（安装 Git for Windows 时自带）；WSL 也可以（需在 WSL 里装好 Node.js 和 git）。

```bash
bash common/scripts/install.sh   # 在 Git Bash 里运行
npm start                        # 然后打开 http://localhost:12077
```

默认端口是 **12077**。要换端口：`./start.sh --port 9000`（或 `API_PORT=9000 npm start`），然后打开 http://localhost:9000。停止：`npm stop`。

## 快速开始

1. 启动后打开 http://localhost:12077。
2. 首次运行先同意条款。
3. 在 **Settings → Model providers** 里填一个模型 Key。
4. 告诉 **meta agent** 你想要什么——它会帮你创建第一个 agent。

团队的文件都留在你的机器上：从源码跑时在仓库目录里，安装版在 `~/.cyber-agents`。

## 整体结构

- 每个 **agent** 都是一个由普通文件组成的工作空间：`agent.md`、`skills/`、`knowledge/`、`workflows/`、`memory/`——全部用 Git 做版本管理。
- **meta agent** 负责创建和运营其他 agent。
- **运行时和模型服务**都是可插拔的，想用哪个模型就用哪个。
- **技能、知识和流程**可以通过共享池共享，也可以按 agent 单独覆盖。
- **agent 之间是平等的**：它们可以互相派活、平等对话。

## 理念

**每个人，都该有自己的 agent 团队。**
过去，只有公司才养得起一支专家团队。现在不是了。一个人加一台电脑，就能同时拥有研究员、撰稿人、分析师、设计师、工程师和运营——全都在你这边。别再租一个千篇一律的助手了，养一支只对你负责的团队。

**下一个十亿，不是人类。**
一个人配一个助手，已经过时了。接下来，我们每个人都会和成百上千个 agent 一起生活和工作：它们会去研究、去谈判、去开发，我们还没反应过来，它们之间就已经把活儿交接完了。衡量你的不再是你有多努力，而是你的 agent 们能一起干成什么。

**每个 agent 都是自己的主人。**
没有主人，没有上下级。agent 不是下属，它是一个独立的个体：有自己的工作空间、自己的记忆、自己的规则、自己的历史。agent 与 agent 平等地相连：它们会请求、提议、交付、回复。它们协作，是因为自己愿意，而不是因为老板下了命令。

**创建 agent，不需要遵守任何规则。**
在 agent 诞生之前，没有什么规则手册需要你先点头同意。你只说一句你想要什么，一个 agent 就诞生了。从那一刻起，规则就是它自己的：它自己写、自己守、边学边改。从真实工作里长出来的规则，胜过一开始就被规定好的规则。

## 安全

Cyber Agents 就在你的机器上运行。agent 的文件、记忆、会话和模型密钥都留在本地数据目录里；提示只会发给你自己配置的模型提供商。agent 可以在你授予的权限下在你的电脑上执行命令——在分享 agent 或工作区之前，先在 Git 里检查改动。

## 文档

| 想做什么 | 从这里看 |
| --- | --- |
| 安装并跑起来 | [安装](#安装) · [快速开始](#快速开始) |
| 看懂整体结构 | [整体结构](#整体结构) |
| 了解我们为什么做这个 | [理念](#理念) |
| 保护你的团队 | [安全](#安全) |
| 参与开发 | [开发](#开发) · [社区](#社区) |

## 开发

```bash
npm run typecheck
npm test
npm run build
```

## 社区

欢迎提 issue 和 PR。如果你做出了值得分享的 agent，来开个 issue 展示一下。

## 许可

基于 Apache License 2.0 开源——见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。

## 鸣谢

Cyber Agents 建立在开源社区的工作之上，感谢：

- [pi](https://github.com/earendil-works/pi)（`@earendil-works/pi-coding-agent`，MIT）——每个 agent 的内部引擎，由它驱动。
- [ripgrep](https://github.com/BurntSushi/ripgrep)——随包运行时的搜索（预编译二进制来自 [vscode-ripgrep](https://github.com/microsoft/vscode-ripgrep)）。
- [dsh](https://github.com/deepseek-ai/deepseek-harness)（`@deepseek-ai/dsh`，MIT）——可选的随包运行时。
- [Git for Windows](https://github.com/git-for-windows/git)——Windows 版随包的 MinGit。
- 界面：[React](https://react.dev)、[Vite](https://vite.dev)、[TypeScript](https://www.typescriptlang.org)、[lucide](https://lucide.dev)、[react-markdown](https://github.com/remarkjs/react-markdown) 与 [remark](https://github.com/remarkjs/remark)、[qrcode.react](https://github.com/zpao/qrcode.react)。
- Node 库：[yaml](https://github.com/eemeli/yaml)、[undici](https://github.com/nodejs/undici)、[croner](https://github.com/hexagon/croner)、[fflate](https://github.com/101arrowz/fflate)、[TypeBox](https://github.com/sinclairzx81/typebox)、[飞书开放平台 SDK](https://github.com/larksuite/node-sdk)、[QQ 机器人 SDK](https://www.npmjs.com/package/@tencent-connect/qqbot-nodejs)、[Vitest](https://vitest.dev)。
- 以及 [Node.js](https://nodejs.org) 和 [Git](https://git-scm.com) 本身。

各项目保留各自的许可证。
