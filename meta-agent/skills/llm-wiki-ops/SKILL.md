---
name: llm-wiki-ops
version: 2.0.0
category: meta
description: Manage an Agent's own knowledge base (knowledge/): look things up, add entries, curate, detect conflicts, mark entries stale. Covers the two coexisting conventions (structured yaml and prose md), how the index records things, and what belongs in Memory rather than Knowledge. Use this Skill when the user says "add this to the knowledge base", "where is that document from before", "these two sources contradict each other", or "tidy up the knowledge base".
inputs:
  - The question to look up / the material to file (its original source must be citable: a URL, a file, a command output)
  - The target Agent workspace (default = yourself)
outputs:
  - A wiki document with its source and date (filed by topic), or an explicit "not filed" decision
  - One index line + one changelog line
dependencies:
  - knowledge/wiki/ (conclusions), knowledge/raw/ (originals and provenance)
  - knowledge/wiki/wiki_index.md (index), knowledge/wiki/log.md (ledger)
next_skills:
  - self-learn
  - self-audit
---

# Knowledge Ops (look up, file, curate, judge in knowledge/)

## 1. First Know What the Platform Reads

An Agent's knowledge base lives under `knowledge/`, and **two conventions coexist — the platform reads both**:

```text
knowledge/wiki/<uuid>.yaml   structured entries the platform itself writes (id / title / statement / evidence)
knowledge/**/*.md            documents the Meta-Agent's Skills teach Agents to write (prose filed by topic, no frontmatter)
```

When a prose document has no `id` / `title`, the platform projects it into a knowledge entry by "H1 → title, first paragraph → statement, relative path → id" and marks it `kind: "doc"`.
**What this means**: the directory structure is your index and the H1 is the entry title — get those two wrong and the knowledge effectively does not exist.

## 2. Lookup (index first, then back to the source; don't grep the whole disk)

```sh
cd "$AG"
grep -n "<keyword>" knowledge/wiki/wiki_index.md          # 1. is this entry in the index?
grep -rln "<keyword>" knowledge/wiki | head              # 2. which files match
sed -n '1,60p' <matched file>                            # 3. read the conclusion
grep -rn "<same fact>" knowledge/raw | head              # 4. back to the source: does the original say this?
```

**Criterion**: knowledge that exists only in the body text and not in the index cannot be found. A conclusion you look up must lead back to the original via step 4, otherwise mark it "unsourced".

## 3. Filing (three steps; skip one and it is not filed)

1. **The original goes into `knowledge/raw/`**: paste the original text when you can; when you cannot, write the source clearly (URL + fetch time + which command you used).
2. **The conclusion goes into `knowledge/wiki/<topic>/`**: one document answers one question; open with the conclusion, then the basis and its limits; put the **source and date** at the end.
3. **Add one line each to the index and the ledger**:

```sh
# wiki_index.md: - <title> — <one-line conclusion> — <relative path>
# log.md:        <date> <action: added/revised/deprecated> <title> <why>
```

## 4. Judgment (three real branches)

```text
Facts, preferences, agreements that concern the user  → write memory/, not knowledge (knowledge is reusable across tasks)
Technical facts or platform behavior reusable by other tasks → knowledge/wiki
A one-off process record whose conclusion is not settled yet → knowledge/raw or experience/, don't force it into knowledge
```

**Conflict handling**: when two sources contradict each other, silent overwriting is not allowed —
- both are credible but worded differently (different versions or environments) → keep both, each with its scope of applicability;
- one is clearly stale → mark the old entry `status: stale`, say which entry supersedes it, and keep the original for traceability;
- you cannot tell → mark `unresolved`, keep both pieces of evidence, don't guess.

## 5. Curating (periodically, not often)

```sh
ls knowledge/wiki/*/ | head -30       # is the topic split too fine (one document per directory = too fine)
grep -L "source\|http" knowledge/wiki/*/*.md | head   # entries with no source written down
```

- Three or more documents scattered around the same topic → merge them into one, and record in `log.md` where the old ones went.
- A conclusion was refuted → mark it `stale` or just correct it; don't leave two contradictory bodies of text.
- Merging and rewriting are asset changes: go through the learn side of `self-maintain`; do not turn them into a big drive-by rewrite.

## 6. Acceptance

- Spot-check any entry: you can find it from `wiki_index.md`, and from the source at its end you can get back to the original in `raw/`.
- The new entry has a line in `log.md`, and its date and content are from this round.
- No user preferences were written into `knowledge/` (those belong in `memory/`).

## 7. Known Traps

- Writing the conclusion without the source → nobody dares use it next time, so it might as well not exist.
- Treating `wiki_index.md` as body text → once the index bloats nobody reads it; keep the index to one line per entry.
- Taking `raw/` as the conclusion → raw is evidence, not a conclusion; unresolved raw material misleads later tasks.
