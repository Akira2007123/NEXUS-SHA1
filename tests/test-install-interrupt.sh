#!/usr/bin/env bash
# Regression test for install.sh: Ctrl+C at any moment, also repeatedly, must leave either
# all of the old files or all of the new ones, and no temporary files. Works in a temporary
# folder and never touches your own ~/.claude. Takes a few minutes.
#
#   bash tests/test-install-interrupt.sh [BASH]
#
# BASH runs the installer. The default is bash, which is version 3.2 on macOS.
set -u
# Programs started in the background can ignore Ctrl+C, and a shell cannot undo that.
if sh -c 'kill -INT $$; exit 0'; then
  echo "Ctrl+C is ignored here, so there is nothing to test. Run this in the foreground." >&2
  exit 1
fi
SHELL_USED="${1:-bash}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
T="$(mktemp -d)" && [ -n "$T" ] && T="$(cd "$T" && pwd -P)" || exit 1
export T
trap 'rm -rf "$T"' EXIT
FAILED=0
mkdir "$T/bin" "$T/cwd"
cd "$T/cwd" || exit 1

# The real tools, with a way to fail or to press Ctrl+C at a chosen moment. Ctrl+C in a
# terminal reaches the installer and everything it started, so the signal goes to the
# installer's own process group. "group" is written only when the installer leads it.
cat > "$T/bin/mv" <<END
#!/bin/sh
for last; do :; done
case "\$last" in
  */nexus-backups/*) ;;
  "\$T/home/"*)
    echo >> "\$T/moves"
    if [ \$((\$(wc -l < "\$T/moves"))) = "\$CHANGE" ]; then
      if [ "\$FAILS" = yes ]; then
        : > "\$T/armed"
        echo "mv: failure made by the test" >&2
        exit 1
      fi
      $(command -v mv) "\$@" && : > "\$T/armed"
      exit
    fi ;;
esac
exec $(command -v mv) "\$@"
END
cat > "$T/bin/mktemp" <<END
#!/bin/sh
out=\$($(command -v mktemp) "\$@") || exit
echo "\$out" >> "\$T/made"
if [ \$((\$(wc -l < "\$T/made"))) = "\$MKTEMP" ]; then
  : > "\$T/pressed"
  kill -INT "-\$(cat "\$T/group")"
fi
echo "\$out"
END
cat > "$T/bin/cp" <<END
#!/bin/sh
for last; do :; done
$(command -v cp) "\$@" || exit
case "\$COPY:\$last" in
  yes:*.partial) : > "\$T/pressed"; kill -INT "-\$(cat "\$T/group")" ;;
esac
END
chmod +x "$T/bin/"*
# Loaded by the installer's bash. Counts its commands once $T/armed exists, and presses
# Ctrl+C before command number FROM, or before that one and every later one.
cat > "$T/step" <<'END'
if [ "$(ps -o pgid= -p $$ | tr -d ' ')" != $$ ]; then
  echo "The installer does not have its own process group." >&2
  exit 99
fi
echo $$ > "$T/group"
STEP=0
step() {
  if [ -e "$T/armed" ]; then
    STEP=$((STEP + 1))
    if [ "$STEP" = "$FROM" ] || { [ "$REPEAT" = yes ] && [ "$STEP" -gt "$FROM" ]; }; then
      : > "$T/pressed"
      kill -INT "-$$"
    fi
  fi
}
set -T
trap '[ "$BASH_SUBSHELL" != 0 ] || step' DEBUG
END

new_home() {
  rm -rf "${T:?}/home" "$T/moves" "$T/made" "$T/armed" "$T/pressed" "$T/group"
  find "$T/cwd" -mindepth 1 -delete
  mkdir -p "$T/home/.claude/agents"
  printf '{"env":{"DUMMY":"1"}}' > "$T/home/.claude/settings.json"
  chmod 600 "$T/home/.claude/settings.json"
  printf '# My own text\n' > "$T/home/.claude/CLAUDE.md"
  printf 'my own version\n' > "$T/home/.claude/agents/repo-explorer.md"
}

# install [NAME=VALUE ...]: runs the installer in its own process group. PIPE=yes sends its
# output through another program, as in "bash install/install.sh | tee log".
install() {
  set -- env HOME="$T/home" PATH="$T/bin:$PATH" BASH_ENV="$T/step" CHANGE=0 FAILS=no FROM=0 \
    REPEAT=no MKTEMP=0 COPY=no PIPE=no "$@" "$SHELL_USED" "$ROOT/install/install.sh" --overwrite
  set -m
  case " $* " in
    *" PIPE=yes "*) "$@" 2>&1 | cat > "$T/out" & ;;
    *) "$@" > "$T/out" 2>&1 & ;;
  esac
  wait 2>/dev/null
  set +m
}

# Sets STATE to old, new or MIXED, and LEFT to the temporary files that remain, or to
# anything that ended up in the current folder. Compares
# files only: a rollback can leave folders that the install created, but empty. Looks only
# at .claude, because Python on macOS keeps a cache elsewhere in the home folder.
inspect() {
  local file
  find "$T/home" -type d -empty -delete
  if diff -r -x nexus-backups "$T/old/.claude" "$T/home/.claude" >/dev/null; then
    STATE=old
  elif diff -r -x nexus-backups "$T/new/.claude" "$T/home/.claude" >/dev/null; then
    STATE=new
  else
    STATE=MIXED
  fi
  LEFT="$(find "$T/home" -name '*.partial')$(ls -A "$T/cwd")"
  while IFS= read -r file; do
    if [ -e "$file" ]; then LEFT="$LEFT $file"; fi
  done < "$T/made"
}

# points NAME WANTED LIST [NAME=VALUE ...]: one run for each command number in LIST, until
# the installer ends before that command. WANTED lists the allowed results.
points() {
  local name="$1" wanted="$2" list="$3" from runs=0 bad=0
  shift 3
  for from in $list; do
    new_home
    install FROM="$from" "$@"
    [ -e "$T/pressed" ] || break
    runs=$((runs + 1))
    inspect
    case " $wanted " in *" $STATE "*) [ -z "$LEFT" ] && continue ;; esac
    bad=$((bad + 1))
    echo "        Ctrl+C at $from: $STATE files, left behind: ${LEFT:-nothing}"
  done
  if [ "$runs" -gt 0 ] && [ "$bad" = 0 ]; then
    echo "ok      $name ($runs runs)"
  else
    echo "FAILED  $name ($bad of $runs runs)"
    FAILED=1
  fi
}

new_home
cp -Rp "$T/home" "$T/old"
install
cp -Rp "$T/home" "$T/new"
rm -rf "$T/new/.claude/nexus-backups"
LAST=$(($(wc -l < "$T/moves")))
inspect
if [ "$LAST" -lt 10 ] || [ -n "$LEFT" ] || ! grep -q 'NEXUS installed' "$T/out"; then
  cat "$T/out"
  echo "FAILED  a normal install does not work here"
  exit 1
fi

START="1 2 3 4 5 6 7 8 9 10 11 12"
points "a change fails, then Ctrl+C" old "$START $(seq 20 9 400)" CHANGE="$LAST" FAILS=yes
points "a change fails, then Ctrl+C again and again" old "$START" \
  CHANGE="$LAST" FAILS=yes REPEAT=yes
points "a change fails, then Ctrl+C also ends the program that shows the output" old "$START" \
  CHANGE="$LAST" FAILS=yes PIPE=yes
points "Ctrl+C again and again from the middle of the changes" old "$START" \
  CHANGE=5 REPEAT=yes
points "Ctrl+C in the middle also ends the program that shows the output" old "$START" \
  CHANGE=5 PIPE=yes
points "Ctrl+C after the last change" "old new" "$(seq 1 200)" CHANGE="$LAST"
points "Ctrl+C while the work folder is made" old 1 MKTEMP=1
points "Ctrl+C while the first temporary copy is made" old 1 MKTEMP=2
points "Ctrl+C while a later temporary copy is made" old 1 MKTEMP=9
points "Ctrl+C while the backup list is saved" old 1 COPY=yes
exit "$FAILED"
