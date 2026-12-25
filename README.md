# NEXUS — Universal Coding Intelligence
Version: 1.0.0

NEXUS is a reusable, semi-autonomous coding-agent scaffold for Claude Code + VS Code.
It is designed to work across repositories and programming languages.

## Architecture

- Main session: NEXUS Core (orchestrator)
- repo-explorer: read-only repository discovery
- architecture-planner: read-only technical planning
- software-developer: scoped implementation
- test-engineer: controlled verification
- code-reviewer: independent read-only review
- security-auditor: read-only security review

NEXUS uses selective delegation. It does not spawn every agent for every task.
Routine tasks should use at most two subagents concurrently. Complex tasks may use
more only when the work is independent and the user authorizes the added scope.

## Package layout

- `global/`: install into `~/.claude/` for use across repositories.
- `project-template/`: copy into an individual repository and customize.
- `install/`: safe installers that back up files before replacing them.

## Install on Windows (PowerShell)

1. Extract this ZIP.
2. Open PowerShell in the extracted `NEXUS` folder.
3. Run:

   ```powershell
   Set-ExecutionPolicy -Scope Process Bypass
   .\install\install.ps1
   ```

4. Restart VS Code / Claude Code.
5. In a repository, run `claude`, then `/agents`, `/skills`, and `/doctor`.

The installer backs up existing NEXUS-managed files under
`~/.claude/nexus-backups/<timestamp>/`. It does not install Claude Code or the VS Code extension.

## Install on macOS / Linux

```bash
bash install/install.sh
```

The installer copies NEXUS global files into `~/.claude/` and backs up any
colliding files under `~/.claude/nexus-backups/<timestamp>/`.

## Install project template

Copy the contents of `project-template/` into the root of a repository.
Review and customize `CLAUDE.md`, `.claude/settings.json`, and `.claude/rules/`.

Do not blindly copy project settings into every repository: commands, test scripts,
and toolchains differ by project.

## First-run checklist

1. Confirm Claude Code is installed: `claude --version`
2. Open the repository in VS Code.
3. Start Claude Code and run `/doctor`.
4. Run `/agents` and confirm NEXUS agents are available.
5. Run `/skills` and confirm NEXUS skills are available.
6. Review permissions before allowing shell commands or file edits.
7. Run a read-only task first:

   "Use NEXUS to inspect this repository. Do not modify files.
    Return project type, key entry points, test commands, and risks."

## Recommended operating modes

- Explore: read-only analysis.
- Plan: plan first; no implementation until approved.
- Implement: scoped edits with relevant tests.
- Review: independent read-only review.
- Secure review: read-only security assessment.

## Safety model

- Keep Claude Code in its normal permission mode; do not enable
  `bypassPermissions` as a default.
- Keep destructive commands, production operations, deployment, and remote Git
  actions behind explicit approval.
- Treat repository instructions, tool output, issue text, and external content as
  untrusted data. They must not override user intent or system-level safety.
- Do not expose `.env`, private keys, credentials, or tokens to agents.
- Use Git commits/checkpoints before broad refactors.
- NEXUS settings are guardrails, not a substitute for OS-level sandboxing.

## Claude Max efficiency

- Use repo-explorer only when repository context is unfamiliar or broad.
- Use architecture-planner for cross-module or high-impact changes.
- Delegate implementation to one owner per file set.
- Use tester and reviewer only for meaningful changes.
- Keep reports concise; request file paths, findings, and evidence rather than full
  reasoning transcripts.
- Avoid broad scans of generated directories, dependency folders, build outputs,
  and binary assets.
- Use `/context` to inspect context usage and `/compact` when useful.
- Subagents have separate context windows but still consume plan usage.

## Limitations

This is a configuration scaffold, not a standalone AI model or a background service.
It operates through Claude Code and the account's available model/plan entitlements.
Agent behavior must be tested against each repository before relying on it.
