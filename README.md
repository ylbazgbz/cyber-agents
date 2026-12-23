# Cyber Agents ⚡ — Build your own team of agents

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="brand/banner.jpg" alt="Cyber Agents — Build your own team of agents" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue?style=flat-square" alt="License: Apache 2.0"></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%E2%89%A522.19-brightgreen?style=flat-square" alt="Node.js 22.19+"></a>
  <img src="https://img.shields.io/badge/platforms-Linux%20%7C%20macOS%20%7C%20Windows-lightgrey?style=flat-square" alt="Platforms: Linux, macOS, Windows">
</p>

Cyber Agents is an open-source, local-first platform for building your own team of AI agents. Every agent is an independent workspace — its own identity, skills, knowledge, workflows, memory and rules — stored as plain files on your machine and versioned with Git. One card on your desktop, one agent.

**Every agent owns its own assets** — its skills, knowledge, workflows and memory live as plain files in its workspace — and under the hood it is driven by [pi](https://github.com/earendil-works/pi).

**Yours, with no catch.** State, memory and credentials live on your hardware. Models and runtimes are pluggable — swap them without changing your team. There is no account and no hosted service: your agents work for you, on your machine.

<p align="center">
  <img src="brand/agents-desktop.jpg" alt="The Cyber Agents desktop — one card per agent" width="100%">
  <br>
  <em>One card, one agent — your team, on your desktop.</em>
</p>

[Philosophy](#philosophy) · [Install](#install) · [Quick start](#quick-start) · [How it fits together](#how-it-fits-together) · [Security](#security) · [License](LICENSE)

## Install

You need **Node.js 22.19+** and **git**. Clone the repo, then follow the steps for your OS:

```bash
git clone https://github.com/ylbazgbz/cyber-agents.git
cd cyber-agents
```

### Linux

```bash
bash common/scripts/install.sh   # install dependencies (repo root + common/ui)
npm start                        # then open http://localhost:12077
```

### macOS

```bash
xcode-select --install           # git (skip if you already have it)
# install Node.js 22.19+ from nodejs.org or with `brew install node`
bash common/scripts/install.sh
npm start                        # then open http://localhost:12077
```

### Windows

Use **Git Bash** (installed with Git for Windows). WSL works too — install Node.js and git inside WSL.

```bash
bash common/scripts/install.sh   # run in Git Bash
npm start                        # then open http://localhost:12077
```

The default port is **12077**. To use another one: `./start.sh --port 9000` (or `API_PORT=9000 npm start`), then open http://localhost:9000. Stop with `npm stop`.

## Quick start

1. Start the app and open http://localhost:12077.
2. Accept the terms on first run.
3. Add a model key in **Settings → Model providers**.
4. Tell the **meta agent** what you want — it creates your first agent.

Your team's files stay on your machine: in the repo checkout when running from source, or in `~/.cyber-agents` for release builds.

## How it fits together

- Each **agent** is a workspace of plain files: `agent.md`, `skills/`, `knowledge/`, `workflows/` and `memory/` — versioned in Git.
- The **meta agent** creates and operates the other agents.
- **Runtimes and model providers** are pluggable; bring the model you like.
- **Skills, knowledge and workflows** can be shared through the Shared Pool, and overridden per agent.
- **Agents are peers**: they can dispatch work to each other and talk as equals.

## Philosophy

**Everyone should have their own agent team.**
For decades, a team of specialists was a privilege only companies could afford. That is over. One person with a laptop can now field a researcher, a writer, an analyst, a designer, an engineer and an operator — all at once, all on their own side. Don't rent a generic assistant. Grow a team that answers to you.

**The next billion teammates won't be human.**
One assistant per person is already old news. Tomorrow, each of us will live and work with hundreds of agents: they will research, negotiate, build, and hand work to one another before we even notice. You won't be judged by how hard you work. You'll be judged by what your agents can get done together.

**Every agent is its own sovereign.**
No one owns another. No one outranks another. An agent is not a subordinate — it is an independent being with its own workspace, its own memory, its own rules, and its own history. Agents connect to other agents as equals: they ask, propose, deliver, and reply. They collaborate because they choose to, not because a boss told them to.

**Creating an agent needs no rules.**
There is no rulebook to accept before an agent exists. You say what you want, and an agent is born. From that moment on, the rules are its own: it writes them, lives by them, and rewrites them as it learns. Rules that grow out of real work beat rules handed down before the first task.

## Security

Cyber Agents runs on your machine. Agent files, memory, sessions and model keys stay in your local data directory; prompts go only to the model provider you configure. Agents can run commands on your computer with the permissions you grant them — review changes in Git before sharing an agent or workspace.

## Documentation

| Goal | Start here |
| --- | --- |
| Install and run | [Install](#install) · [Quick start](#quick-start) |
| See the whole system | [How it fits together](#how-it-fits-together) |
| Read why we're building this | [Philosophy](#philosophy) |
| Keep your team safe | [Security](#security) |
| Contribute | [Development](#development) · [Community](#community) |

## Development

```bash
npm run typecheck
npm test
npm run build
```

## Community

Issues and pull requests are welcome. If you build an agent worth sharing, open an issue and show it.

## License

Apache License 2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE).

## Acknowledgements

Cyber Agents stands on open-source work. Thank you to:

- [pi](https://github.com/earendil-works/pi) (`@earendil-works/pi-coding-agent`, MIT) — the in-process agent engine behind every agent.
- [ripgrep](https://github.com/BurntSushi/ripgrep) — search in the bundled runtime (prebuilt binaries from [vscode-ripgrep](https://github.com/microsoft/vscode-ripgrep)).
- [dsh](https://github.com/deepseek-ai/deepseek-harness) (`@deepseek-ai/dsh`, MIT) — an optional bundled runtime.
- [Git for Windows](https://github.com/git-for-windows/git) — MinGit bundled with the Windows build.
- UI: [React](https://react.dev), [Vite](https://vite.dev), [TypeScript](https://www.typescriptlang.org), [lucide](https://lucide.dev), [react-markdown](https://github.com/remarkjs/react-markdown) and [remark](https://github.com/remarkjs/remark), [qrcode.react](https://github.com/zpao/qrcode.react).
- Node libraries: [yaml](https://github.com/eemeli/yaml), [undici](https://github.com/nodejs/undici), [croner](https://github.com/hexagon/croner), [fflate](https://github.com/101arrowz/fflate), [TypeBox](https://github.com/sinclairzx81/typebox), [Lark Open Platform SDK](https://github.com/larksuite/node-sdk), [QQ Bot SDK](https://www.npmjs.com/package/@tencent-connect/qqbot-nodejs), and [Vitest](https://vitest.dev).
- And [Node.js](https://nodejs.org) and [Git](https://git-scm.com) themselves.

Every project keeps its own license.
