---
name: analyze-project
description: Analyze a repository's structure, technology stack, architecture, and development commands without modifying files.
disable-model-invocation: true
---

# NEXUS Project Analysis

1. Check repository instructions and Git status.
2. Use repo-explorer for bounded read-only discovery if needed.
3. Identify languages, frameworks, manifests, entry points, tests, and build tools.
4. Inspect only representative, relevant files.
5. Do not read secrets, environment files, or generated/dependency directories.
6. Return stack, architecture, key paths, known commands, risks, and unknowns.
7. Do not modify files.
