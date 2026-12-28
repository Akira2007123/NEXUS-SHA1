---
name: implement-feature
description: Plan and implement a scoped software feature with targeted testing and independent review.
disable-model-invocation: true
---

# NEXUS Feature Implementation

Input: feature request and acceptance criteria.

1. Classify risk and scope.
2. Inspect Git status and relevant project instructions.
3. Discover relevant files; delegate to repo-explorer only if useful.
4. Use architecture-planner for cross-module or high-impact design.
5. Present a concise plan when scope or tradeoffs are material.
6. Implement with one write owner per file set.
7. Run targeted tests and type/lint checks where available.
8. Use code-reviewer for significant changes.
9. Use security-auditor for security-sensitive changes. Neither reviewer can run Git:
   include the full diff and any untracked file paths in its prompt.
10. Report files, tests, outcomes, risks, and remaining work.

Ask before destructive actions, production changes, deployments, remote Git actions,
dependency installation, or material scope expansion.
