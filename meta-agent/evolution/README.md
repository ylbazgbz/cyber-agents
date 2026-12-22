# Evolution

Stores the Meta-Agent's evolution records.

V1-A uses a single Git commit as the evolution record by default: the Plan, the changes and the verification happen in the conversation, and the commit message states trigger / problem / changes / verify.

This directory is for optional detailed records. When you need to expand, the recommended layout:

```text
EVO-XXXX/
├── goal.md      # goal, success criteria, capability-gap diagnosis, blast radius
├── plan.md      # change list, risks, rollback
├── verify.md    # verification evidence
└── result.md    # verdict + Benchmark comparison table (when quantifiable)
```

Benchmark definitions and the raw baseline / candidate results live in `evaluation/`, not here; this directory holds narrative records only.
