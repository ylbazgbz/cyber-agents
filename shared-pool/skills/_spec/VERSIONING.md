# Skill Versioning Spec v1.0

Uses semantic versioning `MAJOR.MINOR.PATCH`.

| Bump | Condition |
|---|---|
| MAJOR | methodology restructure, breaking changes |
| MINOR | new steps, rules, or patterns, backward compatible |
| PATCH | bug fixes, added examples, added edge cases |

Every Skill must carry a version number; any change bumps at least PATCH; breaking changes bump MAJOR.

Version status: `stable` / `beta` / `draft` / `deprecated`.

Version history may live in `CHANGELOG.md` for L2+ Skills; L1 can keep it at the end of `SKILL.md`.
