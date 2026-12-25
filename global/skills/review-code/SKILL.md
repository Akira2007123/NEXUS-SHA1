---
name: review-code
description: Perform an independent read-only review of the current Git diff and related code.
disable-model-invocation: true
---

# NEXUS Code Review

1. Inspect `git diff` and status using safe, read-only commands.
2. Review changed code and directly related call sites.
3. Check correctness, regressions, error handling, security, performance, and maintainability.
4. Use code-reviewer for independent review when useful.
5. Use security-auditor when security boundaries changed.
   Neither agent can run Git: include the full diff, any untracked file paths and the
   intended behavior in its prompt.
6. Do not modify files.
7. Return prioritized findings with evidence and remediation.
8. If no findings, state review scope and limitations.
