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
- `install/`: installers that merge NEXUS into existing configuration and back up
  every file they change.
- `tests/`: regression tests for the installers and the specialist check. They use
  temporary folders only and are not installed.
- `runtime/`: the TypeScript foundation of the future Core Engine. It does not run agents
  yet and is not installed. See `runtime/README.md`.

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

The installer does not install Claude Code or the VS Code extension.

## Install on macOS / Linux

```bash
bash install/install.sh
```

`install.ps1` is only for Windows and stops here, because PowerShell cannot keep the group,
owner and extra access rules of your files on macOS and Linux.

Merging `settings.json` needs Python 3. Without it, the installer leaves an existing
`settings.json` alone, warns you, and saves the rules as `settings.nexus.json` for you
to add by hand.

## What the installers change

- `settings.json`: your settings and rules stay. Missing NEXUS rules are added.
  An `ask` or `deny` rule from NEXUS wins over a matching `allow` rule of yours.
- `CLAUDE.md`: your text stays, with its line endings. NEXUS goes in a block between
  `NEXUS:BEGIN` and `NEXUS:END`, which later installs replace. Write your own text
  outside it.
- `agents/`, `skills/` and `nexus/`: if a file with the same name as a NEXUS file exists and is
  different, the installer lists it and stops without changing anything. Run it again
  with `--overwrite` (`-Overwrite` in PowerShell) to replace those files. You also need
  this to update an earlier NEXUS install. Other files are never touched.

An existing `CLAUDE.md` or `settings.json` must be UTF-8 text. If it uses another
encoding, or `settings.json` has comments or repeats a name in the same object, the
installer stops without changing anything.
Close Claude Code before installing. If a file changes while the installer runs, it stops.

Every file that changes is first copied to `~/.claude/nexus-backups/<timestamp>/`. The
copies can contain anything your settings contain, including keys, so delete old ones
when you no longer need them. The PowerShell installer gives each copy the same Windows
access rules as the original, and a restore brings those rules back.

If your `.claude` folder has access rules (ACLs) that open new files to another account,
`install.sh` does not pass them on to the files it replaces or to the backup. On Linux it
needs the program `setfacl` for that (package `acl`), and stops without it.

The installers warn if hooks are turned off, and about broad allow rules, including the
`git diff`, `git log` and `rg` rules from NEXUS 1.0.0. They do not remove them. Use
`/permissions` to do that.

### Undo or recover

If an install fails or you press Ctrl+C before the last change, it rolls back what it
changed. If the computer or terminal stopped before a rollback could finish, or to undo a
finished install, run:

```bash
bash install/install.sh --restore ~/.claude/nexus-backups/<timestamp>
```

```powershell
.\install\install.ps1 -Restore "$HOME\.claude\nexus-backups\<timestamp>"
```

This checks the whole backup first and refuses one that is incomplete or modified. It then
puts back the saved files, removes the ones that install added, and backs up the current
files, so a restore can be undone too. The check finds damage, not deliberate tampering, so
only restore backups made on your own computer.

The PowerShell installer exits with 0 if the change was completed, 130 if you cancelled it
and nothing stayed changed, and 1 if it failed. If Ctrl+C comes after the last change, the
change counts as completed. In about the first half second, while PowerShell itself starts,
Ctrl+C can be ignored or can stop it with 0, so also check the last message.

### Known limitations of `install.sh`

None of these loses a file or gives anyone else access.

- **Ctrl+C right after the last change:** the change is complete and stays, but the
  installer exits with 130 and does not say so. Any warnings are not shown either. Run the
  same command again: if it says that nothing was changed, the change was complete. You can
  undo it with the backup folder that the installer named.
- **Files you deleted after an install:** a restore brings back the content, but with
  permissions 0600, also if other accounts could read the file before. A deleted symlink
  comes back as a normal file. The copy in the backup folder still has the old permissions.
  Do not run the installer with `sudo`: files that it creates would belong to root, and
  you could not read them.
- **Read-only files:** if a file that must change is read-only, for example 0400, the
  installer stops and rolls back. The error names a temporary file, `.nexus.` and six
  characters, in the same folder. Run `chmod u+w` on your own file, then install again.
- **Locked files on macOS:** if a file that must change is locked (`chflags uchg`), the
  installer rolls back but leaves a hidden, locked copy named `.nexus.` and six characters
  in the same folder. It has the permissions of your file and can contain your settings.
  Run `chflags nouchg` on both, then delete the copy.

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
- `settings.json` prompts before common commands that delete files, push, change Git
  remotes or repository visibility, install dependencies, run external scripts, run
  migrations, publish, deploy, or use credentials. It denies reads of common secret
  files.
- These rules match command text. They miss other forms of a command, such as
  `/bin/rm` or `sh -c "..."`, and a recursive `grep` or a script can still read a
  denied file. Enable Claude Code's sandbox if you need stronger isolation.
- `settings.json` turns off auto and bypass modes, so Claude Code asks about commands that
  no rule covers. If one of them is already your default mode, the installer leaves it on
  and warns you.
- `settings.json` blocks `claude` commands, so an agent cannot start a session that acts
  as NEXUS Core. Run them in your own terminal instead.
- A hook asks before a NEXUS specialist runs if the project has its own agent with the
  same name. It does not see agents from `--add-dir`, `--agents` or managed settings, and
  a trusted project can turn hooks off in its own settings.
- Connected services: tools whose names suggest a change, such as `create`, `delete`,
  `deploy` or `execute`, always ask. Names are the only signal, so check a new server's
  tools and add rules for any that are missed. The six specialists cannot use connected
  services. Add a server to an agent's `tools` list only when a project needs it.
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
