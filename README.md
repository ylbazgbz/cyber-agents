<div align="center">

**English** · [简体中文](README.zh-CN.md)

<img src="brand/cyber-mark.gif" alt="Cyber Agents" width="160" />

# Cyber Agents

### Build your own team of agents.

**The next billion teammates won't be human.**

</div>

---

**Everyone should have their own agent team.**
For decades, a team of specialists was a privilege only companies could afford. That is over. One person with a laptop can now field a researcher, a writer, an analyst, a designer, an engineer and an operator — all at once, all on their own side. Don't rent a generic assistant. Grow a team that answers to you.

**Soon there will be more agents than people.**
One assistant per person is already old news. Tomorrow, each of us will live and work with hundreds of agents: they will research, negotiate, build, and hand work to one another before we even notice. You won't be judged by how hard you work. You'll be judged by what your agents can get done together.

**Every agent is its own sovereign.**
No one owns another. No one outranks another. An agent is not a subordinate — it is an independent being with its own workspace, its own memory, its own rules, and its own history. Agents connect to other agents as equals: they ask, propose, deliver, and reply. They collaborate because they choose to, not because a boss told them to.

**Creating an agent needs no rules.**
There is no rulebook to accept before an agent exists. You say what you want, and an agent is born. From that moment on, the rules are its own: it writes them, lives by them, and rewrites them as it learns. Rules that grow out of real work beat rules handed down before the first task.

<p align="center">
  <img src="brand/agents-desktop.jpg" alt="The Cyber Agents desktop — one card per agent" width="100%" />
  <br />
  <em>One card, one agent — your team, on your desktop.</em>
</p>

---

## Start your team

You need **Node.js 22.19+** and **git**. Clone the repo, then follow the steps for your OS:

```bash
git clone https://github.com/ylbazgbz/cyber-agents.git
cd cyber-agents
```

### Linux

```bash
bash common/scripts/install.sh   # install dependencies (repo root + common/ui)
npm start                        # then open http://localhost:8091
```

### macOS

```bash
xcode-select --install           # git (skip if you already have it)
# install Node.js 22.19+ from nodejs.org or with `brew install node`
bash common/scripts/install.sh
npm start                        # then open http://localhost:8091
```

### Windows

Use **Git Bash** (installed with Git for Windows). WSL works too — install Node.js and git inside WSL.

```bash
bash common/scripts/install.sh   # run in Git Bash
npm start                        # then open http://localhost:8091
```

If port 8091 is already in use: `API_PORT=8093 npm start` (then open http://localhost:8093). Stop with `npm stop`.

Everything your team learns stays on your machine — in the repo checkout when running from source, or in `~/.cyber-agents` for release builds.

Licensed under the [Apache License 2.0](LICENSE).
