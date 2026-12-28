#!/bin/sh
# Regression test for global/nexus/check-agents.sh, the check that Claude Code runs before
# a NEXUS specialist. Works in a temporary folder and never touches your own ~/.claude.
#
#   sh tests/test-check-agents.sh [SHELL]
#
# SHELL runs the check. The default is /bin/sh, as in Claude Code. On macOS that is bash
# 3.2, which rejects some scripts that newer shells accept, so run this on a Mac too.
shell=${1:-/bin/sh}
check="$(cd "$(dirname "$0")/.." && pwd)/global/nexus/check-agents.sh"
work=$(mktemp -d) || exit 1
trap 'rm -rf "$work"' EXIT
project="$work/project"
mkdir -p "$work/home" "$project/.claude/agents"
failed=0

# expect RESULT AGENT CASE: RESULT is "run" (no objection) or "ask" (ask the user).
expect() {
  out=$(cd "$project" && printf '{"tool_name":"Agent","tool_input":{"subagent_type":"%s"}}' "$2" |
    HOME="$work/home" CLAUDE_PROJECT_DIR="$project" "$shell" "$check" 2>&1)
  code=$?
  case "$code:$out" in
    0:) got=run ;;
    0:*'"permissionDecision":"ask"'*) got=ask ;;
    *) got="exit $code: $out" ;;
  esac
  if [ "$got" = "$1" ]; then
    echo "ok      $2, $3: $1"
  else
    echo "FAILED  $2, $3: expected $1, got $got"
    failed=1
  fi
}

for name in repo-explorer architecture-planner software-developer test-engineer \
  code-reviewer security-auditor general-purpose; do
  expect run "$name" "project without agents"
done
printf -- '---\nname: other\n---\n' > "$project/.claude/agents/other.md"
expect run code-reviewer "project with an unrelated agent"
printf -- '---\nname: code-reviewer\n---\n' > "$project/.claude/agents/mine.md"
expect ask code-reviewer "project with its own agent of that name"
expect run test-engineer "project that replaces another specialist"
printf -- '---\nname: "code reviewer!"\n---\n' > "$project/.claude/agents/odd.md"
expect ask test-engineer "project with an agent whose name cannot be checked"
expect run general-purpose "project with all of these agents"
exit "$failed"
