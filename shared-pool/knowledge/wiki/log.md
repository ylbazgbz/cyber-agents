# Knowledge Log

## 2026-08-26 Binary division of labor formalized
- Core operating pattern distilled from past workflows into concepts/agent-executes-script-judges.md
- Core mechanism: the Agent owns execution and methodology, scripts / Gates own step-by-step acceptance; anything short of the bar is fixed in the same Session and re-checked.

## 2026-08-26 Mechanism review and binary division alignment
- Mechanism fixes completed: execution entry point, single source of configuration, Session continuation, Experience/Evaluation records.

## 2026-08-27 Pi Runtime knowledge added
- Pi Runtime architecture and integration analysis added to the knowledge base.

## 2026-08-27 TypeScript Workflow implementation
- TypeScript Workflow prototype and Pi SDK integration exploration completed.

## 2026-10-31 Workflow mechanism raised to spec 3 (2 Actions × 4 judges)
- Workflows are standardized on `spec: 3`: only two Actions exist (run / skill) and four judges (exit / ai / panel / human); misspelled keys, a skill missing `outputs`, and nonexistent check names all fail at load time.
- The platform ships `platform check|commit|rollback` with 7 checks; the criteria library holds 7 built-in entries and can be extended via `<agent>/criteria/*.yaml`.
- The engine owns commit ⊆ writeset, append-only history, definition-change invalidation, and rollback-on-failure; the writeset is decided by `writeset: human|panel`.
- The old dialect (no spec) stays supported read-only; `skills/workflow-ops` is raised to 3.0.0 with a migration mapping table.

## 2026-11-20 New skill local-tts (pure-CPU audio) + voice catalog knowledge
- Source: single-machine practice on host 14X (no GPU; Piper installed at `/data/tts`, MOSS-TTS-Nano landed afterwards and was measured), contributed to the pool by 音色工坊.
- Skill: `skills/local-tts` (pool root) — the Piper/MOSS routing table, the live voice lookup command, the synthesis command, the ASR-transcript acceptance wording, the 6 high-frequency traps, and §0 machine-change probing.
- Knowledge: `knowledge/wiki/tts/voice-catalog.md` (MOSS 18 built-in voices + 4 Piper + cloning + a voice-choice decision table, with source and confidence marked).
- Pool v33→v34.

---

## 2026-12-19 New knowledge: A2A protocol (outbound + inbound)
- Source: platform source `common/engine/a2a/`, `common/server/routes/a2a.ts` (line numbers checked 2026-12-19), plus single-machine and cross-machine measurements between home 14X ↔ office office-host.
- Knowledge: `knowledge/wiki/platform/a2a-protocol.md` — outbound/inbound endpoints, Bearer auth and off by default, v0.3 wire format + v1.0 method-name compatibility, the ssh -R/-L cross-machine recipe, limits and test provenance.
- Pool v56→v57.
