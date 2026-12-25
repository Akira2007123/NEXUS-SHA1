#!/bin/sh
# Claude Code PreToolUse hook. Asks the user before a NEXUS specialist runs when the
# current project could replace it: project agents win over ~/.claude/agents.
# Agent files that cannot be read with certainty also cause a prompt.
input=$(cat)
name=$(printf '%s' "$input" | tr '\n' ' ' |
  sed -n 's/.*"subagent_type"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')
case "$name" in
  repo-explorer|architecture-planner|software-developer|test-engineer|code-reviewer|security-auditor) ;;
  *) exit 0 ;;
esac

ask() {
  printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"NEXUS: %s"}}\n' "$1"
  exit 0
}

# Exit 0: a different agent, or not an agent. 1: the same name. 2: cannot tell.
check_file() {
  awk -v want="$name" '
    { sub(/\r$/, "") }
    NR == 1 { sub(/^\357\273\277/, "") }
    !started && /^[ \t]*$/ { next }
    !started { if ($0 !~ /^---[ \t]*$/) exit; started = 1; next }
    /^---[ \t]*$/ { closed = 1; exit }
    /^name[ \t]*:/ {
      names++
      value = $0
      sub(/^name[ \t]*:[ \t]*/, "", value)
      sub(/[ \t]+$/, "", value)
      if (value ~ /^".*"$/ || value ~ /^\047.*\047$/) value = substr(value, 2, length(value) - 2)
      if (value !~ /^[A-Za-z0-9_.-]+$/) unsure = 1
      if (tolower(value) == want) same = 1
      next
    }
    /^[ \t]*$/ || /^[ \t]/ || /^#/ || /^- / || /^[A-Za-z][A-Za-z0-9_-]*[ \t]*:/ { next }
    { unsure = 1 }
    END {
      if (!started) exit 0
      if (same) exit 1
      if (unsure || !closed || names != 1) exit 2
      exit 0
    }
  ' "$1"
}

own=$(cd "$HOME/.claude/agents" 2>/dev/null && pwd -P)
for start in "$PWD" "${CLAUDE_PROJECT_DIR:-$PWD}"; do
  dir=$(cd "$start" 2>/dev/null && pwd -P) || continue
  while :; do
    agents="${dir%/}/.claude/agents"
    if [ -d "$agents" ] && [ "$(cd "$agents" && pwd -P)" != "$own" ]; then
      # macOS runs this with bash 3.2, which needs the "(" before each pattern inside $( ).
      found=$(find -L "$agents" -type f -name '*.md' 2>/dev/null | while IFS= read -r file; do
        check_file "$file"
        case $? in
          (0) ;;
          (1) echo same; break ;;
          (*) echo unsure ;;
        esac
      done)
      case "$found" in
        *same*) ask "this project defines its own $name agent, which would run instead of the NEXUS one. Approve only if you trust it." ;;
        *unsure*) ask "this project has an agent file whose name could not be checked, so it may replace the NEXUS $name agent. Approve only if you trust it." ;;
      esac
    fi
    [ "$dir" = / ] && break
    dir=$(dirname "$dir")
  done
done
exit 0
