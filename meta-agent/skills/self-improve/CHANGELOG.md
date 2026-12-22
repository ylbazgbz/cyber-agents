# self-improve Changelog

```text
3.3.2  Every item in the Plan / Report templates gets an emoji prefix (self-colored, independent of terminal theme),
       plus the constraint "use this exact set of emoji, do not invent or omit any".
3.3.1  Labels in the Plan / Report templates are bolded (Problem · Goal · Changes · Verify · Measure · Risk) so output stands out more;
       the template copy in the design doc now points here instead of being maintained in two places.
3.3.0  Added optional Benchmark / Baseline / Evaluate: quantifiable changes must be proven on the same yardstick,
       non-quantifiable ones must state the reason in the Plan; Plan template gained trigger type and measurement item;
       new Hard Rule "never delete your own self-evolution entry point".
3.2.1  Reworded the invitation at the end of the Plan into normal speech (the old "reply 'approve' to execute" sounded like an order).
3.2.0  Changes take effect in the next turn of this session after Commit (the platform rebuilds the Runtime Session from the agent.md / skills fingerprint);
       behavior retest now happens in the next turn instead of being deferred to a new session by default.
3.1.0  Made explicit that "any change to the Plan invalidates the original approval"; Apply preconditions require a clean state on Plan paths;
       staging / rollback now strictly go path by path per the Plan, with directory-level whitelists and git reset --hard banned.
3.0.0  Skill-first rewrite; dropped Candidate / Benchmark / Baseline / Promotion.
```
