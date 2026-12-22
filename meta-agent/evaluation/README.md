# Evaluation

Stores the Meta-Agent's Benchmarks and evaluation results.

## When it is needed

**Only quantifiable changes need a Benchmark.** The Agent declares it in item 6 of the Plan and a human confirms it at approval; if it cannot be judged confidently, it counts as not quantifiable.

```text
quantifiable     → freeze the Benchmark and record the Baseline first, then re-measure with the same Benchmark after the change
not quantifiable → skip it, and state the reason in the Plan
```

meta-agent's output is mostly assets and Workspaces, most of which **can be judged mechanically**, so the Evaluators here are mostly deterministic checks with semantic review as a supplement — the exact opposite of downstream creative Agents (image-quality scoring).

## Directory layout

```text
evaluation/
├── README.md
├── _template/
│   └── benchmark.yaml          # copy this to create a new Benchmark
└── <benchmark-name>/
    ├── benchmark.yaml          # the Meta-Agent's asset definition (freeze it before use)
    ├── result-baseline.yaml    # before the change
    └── result-candidate.yaml   # after the change (includes comparison)
```

## benchmark.yaml

```yaml
name: asset-integrity
version: 1
frozen: true            # anything used to compare versions must be true
description: one line saying what is being measured

evaluator:
  type: deterministic | semantic | mixed
  script: evaluation/<name>/check.py     # prints a single line of JSON, see below
  model: <review model for semantic>
  weights: {<dimension>: <weight>}               # required for semantic / mixed
  note: noise note (how much repeated scoring fluctuates)

tasks:
  - id: <task id>
    weight: 1
    check: <deterministic check name, see the table below>
    # or prompt + seed (tasks that need real output)

promotion:
  minDelta: <minimum average-score gain>
  minScore: <absolute floor>
  maxAllowedTaskRegression: <max regression allowed on one task>
  requireNoDeterministicFailure: true
```

Evaluator script contract: a single line of JSON

```json
{"style": 0, "content": 0, "quality": 0, "score": 0}
```

## Available checks (deterministic — prefer these)

| Check | What it verifies |
|---|---|
| `agent-workspace-valid` | `agent.md` exists, `.agent/manifest.yaml` has a non-empty `name`, the Git repository exists |
| `workflow-valid` | `workflows/*/workflow.yaml`: `name` non-empty, at least 1 unit, unit ids unique, every branch target exists |
| `skill-frontmatter` | the front-matter of `skills/*/SKILL.md` parses and carries `name` / `version` / `description` |
| `skill-version-semver` | every Skill's `version` is `MAJOR.MINOR.PATCH` |
| `capability-map-consistency` | every Skill listed in the `agent.md` capability map exists, and everything under `skills/` is listed |

Semantic review is only for quality judgements with no deterministic answer — for example scoring a `SKILL.md` against the ten dimensions in `skills/_spec/QUALITY_CHECKLIST.md`.

## result-baseline.yaml / result-candidate.yaml

```yaml
revision: <git rev-parse --short HEAD, or working-tree (uncommitted)>
benchmark: <name>@<version>
method: one line on how it was produced
date: YYYY-MM-DD
avg_score: <number>
tasks:
  - id: <task id>
    output: <artifact>
    score: <number>
dimension_avg: {<dimension>: <number>}     # only with semantic review
```

candidate additionally records the comparison:

```yaml
comparison:
  delta: <candidate - baseline>
  per_task_delta: {<id>: <number>}
  stability_recheck: <semantic review only — score repeatedly, showing the gain beats the noise>
  regression: <yes/no, plus the specific item>
  verdict: improved | regressed | inconclusive
```

## Freezing and verdicts

```text
Once a Benchmark is frozen it may not change within this evolution; changing it voids it, start over
The Evaluator must be identical for baseline and candidate
```

Promotion requires at least:

```text
candidate average > baseline average, and Δ ≥ minDelta
no single-task regression beyond maxAllowedTaskRegression
no deterministic check failed
```

Any key regression always blocks a "success" verdict; a good overall average is not allowed to hide a single failed item. See `skills/evaluate/SKILL.md` for the details.

## Noise

Semantic reviewers fluctuate (measured at roughly ±3 points). Hold that down with a fixed seed, `temperature=0` and repeated scoring; **the improvement must be significantly larger than the noise to count**, otherwise write `inconclusive`, never improved.
