<div align="center">

[English](README.md) · **简体中文**

<img src="brand/cyber-mark.gif" alt="Cyber Agents" width="160" />

# Cyber Agents

### 养一支属于你自己的 agent 团队。

**下一个十亿，不是人类。**

</div>

---

**每个人，都该有自己的 agent 团队。**
过去，只有公司才养得起一支专家团队。现在不是了。一个人加一台电脑，就能同时拥有研究员、撰稿人、分析师、设计师、工程师和运营——全都在你这边。别再租一个千篇一律的助手了，养一支只对你负责的团队。

**未来，agent 会比人还多。**
一个人配一个助手，已经过时了。接下来，我们每个人都会和成百上千个 agent 一起生活和工作：它们会去研究、去谈判、去开发，我们还没反应过来，它们之间就已经把活儿交接完了。衡量你的不再是你有多努力，而是你的 agent 们能一起干成什么。

**每个 agent 都是自己的主人。**
没有主人，没有上下级。agent 不是下属，它是一个独立的个体：有自己的工作空间、自己的记忆、自己的规则、自己的历史。agent 与 agent 平等地相连：它们会请求、提议、交付、回复。它们协作，是因为自己愿意，而不是因为老板下了命令。

**创建 agent，不需要遵守任何规则。**
在 agent 诞生之前，没有什么规则手册需要你先点头同意。你只说一句你想要什么，一个 agent 就诞生了。从那一刻起，规则就是它自己的：它自己写、自己守、边学边改。从真实工作里长出来的规则，胜过一开始就被规定好的规则。

<p align="center">
  <img src="brand/agents-desktop.jpg" alt="Cyber Agents 桌面 — 一个卡片就是一个 agent" width="100%" />
  <br />
  <em>一个卡片，一个 agent —— 你的团队，就在你的桌面上。</em>
</p>

---

## 组建你的团队

需要 **Node.js 22.19+** 和 **git**。先克隆仓库，再按你的系统执行：

```bash
git clone https://github.com/ylbazgbz/cyber-agents.git
cd cyber-agents
```

### Linux

```bash
bash common/scripts/install.sh   # 安装依赖（仓库根 + common/ui）
npm start                        # 然后打开 http://localhost:8091
```

### macOS

```bash
xcode-select --install           # 安装 git（已装可跳过）
# 安装 Node.js 22.19+：官网安装包，或 `brew install node`
bash common/scripts/install.sh
npm start                        # 然后打开 http://localhost:8091
```

### Windows

用 **Git Bash**（安装 Git for Windows 时自带）；WSL 也可以（需在 WSL 里装好 Node.js 和 git）。

```bash
bash common/scripts/install.sh   # 在 Git Bash 里运行
npm start                        # 然后打开 http://localhost:8091
```

8091 被占用就换一个端口：`API_PORT=8093 npm start`（然后打开 http://localhost:8093）。停止：`npm stop`。

团队学到的一切都留在你的机器上——从源码跑在仓库目录里，安装版在 `~/.cyber-agents`。

基于 [Apache License 2.0](LICENSE) 开源。
