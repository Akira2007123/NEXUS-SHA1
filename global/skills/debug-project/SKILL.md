---
name: debug-project
description: Investigate and fix a reported bug using reproduction evidence, focused code tracing, and regression testing.
disable-model-invocation: true
---

# NEXUS Debugging

1. Capture expected vs actual behavior and exact error evidence.
2. Inspect Git status; preserve existing user changes.
3. Locate the smallest relevant code path.
4. Form a testable root-cause hypothesis.
5. Reproduce with the narrowest safe test or command.
6. Implement the smallest root-cause fix.
7. Add a regression test where practical.
8. Run targeted verification.
9. Report cause, changed files, test evidence, and unresolved uncertainty.

Do not make unrelated refactors or destructive environment changes.
