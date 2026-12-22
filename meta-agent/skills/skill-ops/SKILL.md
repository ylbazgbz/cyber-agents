---
name: skill-ops
version: 2.0.0
category: meta
description: The one and only flow for creating, changing, verifying, and retiring Skills: first decide whether it should exist, then write it against the ten dimensions in _spec, then retest it on a real task and keep a before/after comparison, and finally version it or retire it. Use this Skill when the user says "save this approach as a skill", "this skill doesn't work", "these skills overlap, should they merge", or "go through the skills".
inputs:
  - The approach to capture / the problem to fix (from a real task, not imagination)
  - The target Agent workspace (default = yourself)
outputs:
  - One SKILL.md (with frontmatter), or an explicit "no skill should be created" decision
  - Retest evidence: how the same goal performed before / after
dependencies:
  - skills/_spec/SKILL_SPEC.md (the ten dimensions), _spec/QUALITY_CHECKLIST.md, _spec/SKILL_TEMPLATE.md
  - Single-skill retest: POST /api/agents/<name>/skills/<skill>/run  {"goal":"..."}
next_skills:
  - self-audit
  - self-improve
  - workflow-ops
---

# Skill Ops (creating / changing / verifying / retiring Skills)

## 1. Three Facts You Must Know First

1. **A Skill = one directory + one `SKILL.md`**, and the directory name is the skill name; `skills/_spec/` has no SKILL.md, so it is not a Skill.
2. **Frontmatter only recognizes `name` / `description` / `version` / `category`**. A Skill with no `description` shows up in the capability list as an unexplained entry — effectively invisible.
3. **The body is the prompt fed to the model**: a single-skill run only concatenates "`Skill: <name>` + body + `Goal:`". So writing abstractly = writing nothing; the commands, criteria, and counter-examples you put in are the model's only basis.

## 2. Should It Exist? (clear this gate first, don't skip it)

```text
The same class of task came up 3+ times and you had to rethink the steps each time → create it
It is just a special case of this one task, useless elsewhere                         → don't create it (writing it into knowledge or the experience log is enough)
A Skill already covers it, only the name doesn't fit                                   → change that Skill, don't create a new one (a duplicate entrance costs more than a missing one)
Done in one shot, with no stable method                                                → don't create it
```

**Criterion**: a new Skill must be able to say "in what situation is this used next time"; if it cannot, don't create it.

## 3. Writing (per the ten dimensions of _spec, at least 8 of them)

The ten dimensions required by `skills/_spec/SKILL_SPEC.md`: Scope / Input / Reasoning / Process / Decision / Rules / Examples / Output / Evaluation / Collaboration.
The minimal skeleton that goes into the file:

```markdown
---
name: <matches the directory name>
version: 1.0.0
category: <ops|meta|domain|...>
description: <one line on what it does + when it triggers; must be understandable so others pick it correctly>
inputs: [...]        # required / optional / where they come from
outputs: [...]       # a stable structure, not vague phrasing like "a report"
dependencies: [...]  # commands, paths, prerequisite assets
next_skills: [...]   # which skill usually follows when this one is done
---

## What It Is / Is Not   ← Scope: one line each for responsible and not responsible
## Steps                  ← Process: followable, every step with a command or a criterion
## Decision               ← Decision: IF → THEN → ELSE, with real branches
## Hard Constraints       ← Rules: the few lines that must not be crossed
## Acceptance             ← Evaluation: how you know it was done (re-runnable)
## Traps / Anti-Examples ← Examples: concrete cases you actually hit
```

**Criterion**: hand the "Steps" to someone else and they can reproduce it; hand the "Acceptance" to yourself and you can judge right from wrong. If neither holds, it is not finished.

## 4. Verify (no verification means it is not captured yet)

```sh
# run the skill once: take a real goal and see whether it really produces a usable result
curl -s -X POST "${CYBER_AGENTS_API_BASE}/api/agents/<name>/skills/<skill>/run" \
  -H 'content-type: application/json' -d '{"goal":"<real goal>"}' | head -40
```

- **Run it once before the change and write the result down, then run the same goal again after** — without a before record it is not an improvement, only a change.
- Result regressed → roll back to the pre-change version (the one in git); don't keep piling changes onto a regressed version.
- Whether a Skill gets selected depends on the trigger words in `description`: after writing it, try once how "the user would phrase it", and fix the description if it doesn't match.

## 5. Versioning and Retiring

- Only adding examples / fixing typos → bump patch (1.0.0 → 1.0.1).
- Adding steps, changing criteria, changing the output → bump minor, and state in the text "what differs from the old version".
- Before retiring, confirm nothing references it:

```sh
grep -rn "<skill-name>" agent.md workflows/ knowledge/ skills/ | grep -v "skills/<skill-name>/"
```

  If something references it, fix the reference first, then delete the directory; use `git rm -r` rather than leaving an empty directory behind.

## 6. Boundary with workflow

- A Skill is **method** (callable from any step); a Workflow is **process** (actions + decisions + routing).
- When a Skill needs "multiple steps + decisions + fallback", don't stuff the process into SKILL.md — write a Workflow and keep one part in the Skill.
- Conversely, every `skill:` value in a Workflow step must be an existing skill name (validated at load time).

## 7. Acceptance Checklist (tick each item before delivery)

- [ ] directory name = frontmatter `name`
- [ ] `description` states "what it does + when to use it"
- [ ] has a "not responsible" line
- [ ] the steps contain copyable commands or explicit criteria
- [ ] has an acceptance method, and it can be re-run
- [ ] has at least one real counter-example / trap
- [ ] for changes: a before / after comparison on the same goal is kept
