---
name: backup-ops
version: 1.0.0
category: ops
description: Back up / migrate to a new machine / roll back an Agent whose install went wrong — use the platform's built-in agents.js export|import to pack an Agent into a single .zip or install it back. Use this Skill when the user says "back up this agent", "how do I move it to a new computer", "how do I roll back after an upgrade broke it", "export an agent for a colleague", or "bring the conversation history along".
inputs:
  - Action: backup / migrate / roll back / sessions only
  - Target Agent name (default = yourself)
outputs:
  - A .zip (asset snapshot + optional sessions / attachments / memory), or the workspace after an import
dependencies:
  - The platform payload's $ROOT (ships the agents.js CLI)
  - git (both export and import rely on git bundle)
next_skills:
  - self-upgrade
---

# Skill: Backup / Migrate / Roll Back (backup-ops)

## 1. What It Is / Is Not

- **Is**: pack an Agent into a single `.zip` (`export`), or install it back under `agents/` (`import`). Three use cases share the same command set: **backup, migration to a new machine, rollback after a botched install**.
- **Is not** `create-agent` / fork: those create a **new** Agent. This Skill moves an **existing** one.
- **Is not** `self-upgrade`: that one aligns assets with the template. Rollback uses the package from here (or git), not a re-push of the template.
- **Is not** a platform backup: platform-level passwords (`<agentsRoot>/.platform/passwords.json`), model connection keys, and scheduled jobs are not in the package.

## 2. The Two Commands

You don't have to guess `agentsRoot`: **your cwd is `<agentsRoot>/<your-name>`**, so `cd ..` is the agents directory.

```bash
CLI="$ROOT/dist/common/server/cli/agents.js"
node "$CLI" export <name> --out <path-outside-the-workspace>/<name>-$(date +%Y%m%d).zip
node "$CLI" import <file.zip> [--name <new>] [--on-conflict abort|replace|rename] [--no-state]
```

`export`'s `--out` defaults to **cwd** (that is, inside your workspace) — always pass an explicit path outside the workspace: a package kept inside the workspace wastes space and is easily mistaken for an asset.

## 3. What Is in the Package (which decides the switches you flip)

| Content | In the package | Switch |
|---|---|---|
| Assets (`agent.md` / `skills/` / `knowledge/` / `workflows/` / `scripts/` … all tracked files count; untracked files living in the 9 asset directories count too) | `repo.bundle`, **1 commit, no git history** | mandatory; `--no-assets` gives a data-only backup (such a package **cannot be imported back**) |
| Session bodies (`sessions/<id>.json`, `<id>.<exec>.ndjson`) | `sessions/` inside the zip | on by default; `--no-sessions` turns it off |
| Attachment originals (`sessions/attachments/`) | same as above | on by default; `--no-attachments` turns it off (**the only unbounded size**) |
| Memory (`memory/`) | `memory/` inside the zip | on by default; `--no-memory` turns it off |
| Full git history | only with `--with-history` | turn on for whole-machine migration or when the evolution trail must be preserved |
| `artifacts/`, `node_modules/`, `.venv/`, `__pycache__/`, `sessions/env/`, `sessions/workflow-runs/`, `.agent/local.json` | **never in the package** | — |

`--no-state` = drop all three of sessions, attachments, and memory (assets only).

Why a bundle instead of copying the directory: **file modes** are guaranteed by git. A hand-made zip turns `100755` scripts into `644`, so the workspace is immediately dirty after import and **cannot be forked**.

## 4. Five Recipes

**A. Backup** (the kind of asset you would have to rebuild from scratch if lost)

```bash
node "$CLI" export <name> --out ~/backups/agents/<name>-$(date +%Y%m%d).zip
```

A dirty workspace exports just the same: the snapshot is "as it looks right now", the export never touches your index or history, and the contents of the package are still a clean commit.

**B. Migrate to a new machine** (conversations and memory come along)

```bash
# old machine
node "$CLI" export <name> --with-history --out /media/usb/<name>.zip
# new machine
node "$CLI" import /media/usb/<name>.zip
```

The new machine has none of the old machine's model connections → the import wipes that `model` and prompts you to pick one again. That is **expected** (otherwise it would be a dangling reference to a connection that isn't there), not a failed import.

**C. Roll back a botched install or a bad change**

1. First confirm you have a package in hand (**a backup is the precondition for rollback**); if there is no package, use git.
2. `node "$CLI" import <package.zip> --on-conflict replace` — the old one is moved to `<agentsRoot>/.replaced-<name>-<timestamp>` and is **not deleted**; if the install is still not right you can get it back.
3. Only one file broke and you never changed versions: `git revert <commit>` or `git checkout <commit> -- <path>` is smaller and faster. **Never** `git reset --hard`: it wipes other uncommitted work along with it.

**D. Ship assets only, as a template** (the receiver starts from an empty conversation)

```bash
node "$CLI" export <name> --no-state --out ...
```

**E. Check the size before deciding**

`export` prints KB and warnings directly; if the package exceeds 20MB it **names the largest assets**. Attachments are often hundreds of MB — if you only want the conversation, start with `--no-attachments`.

## 5. Judgment Calls and Traps (ordered by how often they bite)

| Situation | What to do |
|---|---|
| An Agent with the same name already exists | Default is `abort` (refuse, no overwrite). Overwrite → `--on-conflict replace` (the old copy is moved to `.replaced-*`); coexist → `--on-conflict rename` (auto-renames to `<name>-2`) or `--name <new-name>` |
| You want to overwrite `meta-agent` by import | The platform **hard-rejects** it. Roll back the Meta-Agent through its own git commits; if you really need a copy, use `--name meta-agent-<x>` |
| The package has no `repo.bundle` | That is a data-only backup from `--no-assets`, and **cannot be imported back** |
| The package has no `skills/self-improve/SKILL.md` | The import is rejected (it could not self-evolve once installed) |
| Some files didn't make it into the package | They are **untracked** files (`work/`, `tmp/`, top-level `*.zip` …) and are only named in warnings. If they really must travel → `git add` and commit first, or move them into an asset directory such as `skills/ knowledge/ scripts/` |
| `--with-history` makes a huge package | Build artifacts from history come along too. Don't enable it unless this is a whole-machine migration |
| Should the workspace be clean after an import | Yes. Rewrites such as renaming and wiping the model are already **committed** by the platform; the import result is a clean, forkable workspace |

## 6. What to Report When Done

- where the package is, how big it is, which parts it carries (assets / sessions / attachments / memory / history);
- how many warnings there are and which excluded files they name;
- import: which Agent it was installed as (whether it was renamed), where the old one was moved (`replace`), whether the model must be re-selected;
- rollback: which revision you returned to, and whether `git status` is clean now.

Don't just say "backed up" — the package path and size are the only things the user can verify on their own.

## 7. Anti-Patterns

- ❌ Hand-rolling `zip -r` over the whole workspace — loses executable bits, packs `.git`'s in-flight index, and leaves a workspace that cannot be forked after import.
- ❌ Leaving the package `--out` inside the workspace.
- ❌ Using `git reset --hard` or deleting the directory and reinstalling for a rollback — it wipes other people's and uncommitted work; `--on-conflict replace` already keeps the old copy.
- ❌ Running `--on-conflict replace` without `export`ing a copy first (an overwrite can be undone, but leaving yourself an out is cheaper).
- ❌ Treating "import" as "create Agent" — creating is a fork, and that belongs to `create-agent`.
- ❌ Assuming the import failed because the model came up empty after migration — that is a promise from the old machine that cannot travel; just select it again.
