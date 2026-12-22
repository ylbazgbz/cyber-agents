# Skill Standard Template v1.0

Start new Skills from this template. Trim as needed; keep the core structure consistent.

## How to Use

```text
L1: SKILL.md
L2: SKILL.md + rules.md + checklist.md
L3: add framework / patterns / examples / references
L4: multiple files, multiple knowledge sets, multiple modes, multiple sub-Skills
```

## Standard Structure

```markdown
---
name: <skill-name>
version: 1.0.0
category: <category>
level: L1|L2|L3|L4
description: <one-line description>
inputs:
  - <input>
outputs:
  - <output>
dependencies:
  - <dependency>
next_skills:
  - <next skill>
---

# Skill: <skill-name>

## 1. Purpose
## 2. Scope
## 3. When to Use
## 4. Inputs
## 5. Outputs
## 6. Core Principles
## 7. Knowledge
## 8. Thinking Framework
## 9. Process
## 10. Decision Rules
## 11. Information State
## 12. Constraints
## 13. Patterns
## 14. Anti-Patterns
## 15. Edge Cases
## 16. Quality Criteria
## 17. Checklist
## 18. Examples
## 19. Failure Handling
## 20. Collaboration
## 21. Evolution
```

Every Skill must make explicit: what it owns, what it does not own, its inputs, outputs, execution flow, decision rules, constraints, and acceptance criteria.
