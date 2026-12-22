---
name: self-audit
version: 2.0.0
category: meta
description: Audit an Agent's (default = yourself) capability assets for dangling references, empty shells, template drift, duplicates, broken frontmatter, and workflows that fail to load — every finding comes with a rerunnable command as evidence, and the result is a P0/P1/P2 list. Use this skill when the user says "go over your skills", "check for duplicates or gaps", "is this Agent healthy", or before a large asset overhaul when you need to see where things stand.
inputs:
  - Target Agent workspace (default = yourself)
  - Audit domain (default = skills + workflows + agent.md; optional knowledge / evaluation)
outputs:
  - A P0/P1/P2 graded gap list, each finding with its evidence command line and output
  - An explicit "not audited this time" section
dependencies:
  - Agent workspace layout: agent.md / skills/ / workflows/ / knowledge/ / evaluation/
  - Template source: /path/to/cyber-agents/meta-agent (Meta-Agent) or .../agents/<name>
  - Platform dist's loadWorkflow for judging whether a workflow can load
next_skills:
  - self-improve
  - self-maintain
  - self-upgrade
---

# Self-Audit (audit assets, don't touch them)

## 1. What it is / isn't

```text
Owns      Find the real gaps in capability assets and give a rerunnable command as evidence for each
Does not  Fix (hand to self-improve / self-maintain) · write "I think" as a gap · rule on merging duplicates (that is a human decision)
```

The whole value of an audit lies in **rerunnable evidence**: strip the conclusions, and anyone who runs the commands should see the same facts.
"This skill is poorly written" is not a gap; "this skill is 24 lines, has no inputs/outputs, and running it on its own yields no method" is.

## 2. Six mandatory checks (each with a command)

Variables: `AG=<workspace under audit>`, `TPL=<template source for that Agent>`.

### 2.1 Dangling references (P0)

If agent.md tells you to go read something, that skill must exist.

Look only at the SKILL column of the task table (grepping backticks across the whole file also picks up command words like `git status`, `--agent`, `timeout`, which is too noisy to be useful):

```sh
cd "$AG"
awk -F'|' '/^\|/ {print $(NF-1)}' agent.md | grep -o '`[a-z][a-z0-9-]*`' | tr -d '`' | sort -u |
  while read n; do [ -f "skills/$n/SKILL.md" ] && continue
                   [ -f "$TPL/skills/$n/SKILL.md" ] && echo "missing (in template): $n" || echo "dangling: $n"; done
```

Command words mixed into the table (for example `audit` inside "`self-upgrade` (`audit` with no arguments…)") fall into the second bucket and can be dismissed at a glance.

The reverse case (`skills/` has it, nobody mentions it in the task table) is not a hard failure; note it and ask "do we still need it?".

**Criterion**: dangling = the playbook points at a capability that does not exist = execution reaches that step and reads nothing. Add the skill or drop the reference — pick one, don't leave it in between.

### 2.2 Empty shells (P0/P1)

```sh
wc -l skills/*/SKILL.md | sort -n | head
```

- **<30 lines**: virtually impossible to pass the ten dimensions in `skills/_spec/SKILL_SPEC.md` (Scope / Input / Reasoning / Process / Decision / Rules / Examples / Output / Evaluation / Collaboration, at least 8 required).
- Check against it: missing inputs / outputs / decision branches / acceptance criteria means "the name is there, the capability is not" — it still makes it into the capability list and looks impressive, but when actually invoked the model gets no method.

**Criterion**: a heavily used shell is P0, a rarely used one is P1. Don't rewrite everything at once; write the most used one first.

### 2.3 Template drift (P1)

The template is this Agent's factory configuration: once it drifts, newly created Agents inherit the old defects.

```sh
diff <(ls "$TPL/skills") <(ls "$AG/skills")      # difference at the directory level
md5sum "$TPL/agent.md" "$AG/agent.md"             # is the playbook the same revision
for d in skills/*/; do n=$(basename "$d"); diff -q "$TPL/skills/$n/SKILL.md" "$d/SKILL.md" 2>/dev/null; done
```

**Criterion**: in the template but not in the workspace → missing piece (P1); the workspace has local changes → normal (product of self-evolution), do not overwrite it from the template.

### 2.4 Duplicates (report only, do not merge)

How to catch them: compare level-1/level-2 headings to see whether the same thing is documented twice.

```sh
for n in candidate1 candidate2; do echo "## $n"; grep -m8 '^#\{1,2\} ' skills/$n/SKILL.md; done
```

**Criterion**: what should be merged is "the same thing documented twice"; "different entry points of the same loop" (find / record / land / change) **should not** be merged — cutting entry points costs more than reading one extra skill. Whether to merge is a human decision.

### 2.5 frontmatter (P0)

```sh
for d in skills/*/; do
  [ -f "$d/SKILL.md" ] || { echo "no SKILL.md: $d"; continue; }
  head -8 "$d/SKILL.md" | grep -q '^description:' || echo "missing description: $(basename "$d")"
done
```

The platform only recognizes `name` / `description` / `version` / `category`; a skill without `description` is an unexplained entry in the capability list — effectively invisible.

### 2.6 Can the workflow load (P0)

No matter how tidy the yaml looks, if it does not load it counts as zero.

```sh
node --input-type=module -e '
const e = await import("/path/to/cyber-agents-dev/dist/common/engine/workflow/index.js");
const { readdirSync } = await import("node:fs");
for (const d of readdirSync("workflows")) {
  try { await e.loadWorkflow(`workflows/${d}/workflow.yaml`); console.log("✓", d); }
  catch (err) { console.log("✗", d, err.message.slice(0, 120)); }
}'
```

## 3. Output format

```markdown
## Conclusion (within 3 lines)
The 2–3 most important items: what is broken, and what happens when it breaks.

## P0 hard failures
| Gap | Evidence (command → output) | Fix |

## P1 gets in the way of the work
| Gap | Evidence | Fix |

## P2 polish
| Gap | Evidence | Fix |

## Not audited this time
knowledge content accuracy, evaluation coverage, whether memory is stale… (state the boundary so nobody thinks this was exhaustive)
```

## 4. Acceptance (when does this audit hold up)

- Every gap can be reproduced by a single command, and both the command and its key output go into the table.
- Do at least one reverse check: pick something that looks suspicious but is actually by design, and explain why it is not reported.
- The number of P0s reported matches the fix suggestions one-to-one; if there is no matching action, don't report it as P0.

## 5. Known pitfalls

- **`skills/_spec/` is not a skill** (it has no SKILL.md); skip it when scanning, don't treat every directory as a capability.
- **Being byte-for-byte different from the template is normal**: self-evolution makes the workspace newer than the template. Only "in the template but not in the workspace" counts as a missing piece.
- Don't treat changes shown by `git status` as gaps — someone else may be doing that work right now.
