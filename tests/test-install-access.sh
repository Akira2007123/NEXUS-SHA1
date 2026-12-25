#!/usr/bin/env bash
# Regression test for who can read and change your files on macOS and Linux after an
# install, a restore and a rollback. install.sh must keep permissions, extra access rules,
# group, owner and symlinks. install.ps1 cannot keep them there, so it must refuse to run.
# Works in a temporary folder and never touches your own ~/.claude.
#
#   bash tests/test-install-access.sh [BASH]
#
# BASH runs install.sh. The default is bash, which is version 3.2 on macOS. Parts that need
# setfacl (Linux), a second group, PowerShell 7 (pwsh) or root are skipped without it.
# shellcheck disable=SC2012 # ls works the same on macOS, and the test chose all names
set -u
SHELL_USED="${1:-bash}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
T="$(mktemp -d)" && [ -n "$T" ] && T="$(cd "$T" && pwd -P)" || exit 1
trap 'rm -rf "$T"' EXIT
FAILED=0
FILES="settings.json CLAUDE.md agents/repo-explorer.md"
umask 022
mkdir "$T/bin" "$T/tmp"

# The real mv, except that the first change of settings.json, the last file, is made and
# then reported as failed. The rollback must bring back every file, this one included.
cat > "$T/bin/mv" <<END
#!/bin/sh
for last; do :; done
$(command -v mv) "\$@" || exit
case "\$last" in
  */nexus-backups/*) ;;
  */settings.json)
    if [ ! -e "$T/failed" ]; then
      : > "$T/failed"
      echo "mv: failure made by the test" >&2
      exit 1
    fi ;;
esac
END
chmod +x "$T/bin/mv"

report() {
  if [ "$1" = 0 ]; then
    echo "ok      $2"
  else
    echo "FAILED  $2"
    FAILED=1
  fi
}

# The access of one file in one line: permissions, owner, group and, on Linux, every rule.
access() {
  ls -lnLd "$1" | awk '{ printf "%s owner %s group %s ", substr($1, 1, 10), $3, $4 }'
  if command -v getfacl >/dev/null 2>&1; then getfacl -nLcp "$1" | tr '\n' ' '; fi
}

# Every file and symlink outside the backups, with its content and access.
state() {
  (cd "$T/home" && find . -name nexus-backups -prune -o ! -type d -print | LC_ALL=C sort) |
    while IFS= read -r file; do
      if [ -L "$T/home/$file" ]; then
        echo "$file -> $(readlink "$T/home/$file")"
      else
        echo "$file $(cksum < "$T/home/$file") $(access "$T/home/$file")"
      fi
    done
}

# new_home CASE: a home folder whose existing files have the access that CASE names.
new_home() {
  local file
  rm -rf "${T:?}/home" "$T/failed"
  mkdir -p "$T/home/.claude/agents"
  printf '{"env":{"DUMMY":"1"}}' > "$T/home/.claude/settings.json"
  printf '# My own text\n' > "$T/home/.claude/CLAUDE.md"
  printf 'my own version\n' > "$T/home/.claude/agents/repo-explorer.md"
  for file in $FILES; do
    file="$T/home/.claude/$file"
    chmod 600 "$file"
    case "$1" in
      private) ;;
      linked)
        mkdir -p "$T/home/dotfiles"
        mv "$file" "$T/home/dotfiles/"
        ln -s "$T/home/dotfiles/${file##*/}" "$file" ;;
      group) chgrp "$GROUP" "$file" && chmod 640 "$file" ;;
      rule) setfacl -m "u:65534:r,g::-" "$file" ;;
      owner) chown 65534:65534 "$file" ;;
    esac || return 1
  done
  state > "$T/before"
}

install_sh() {
  env HOME="$T/home" TMPDIR="$T/tmp" "$SHELL_USED" "$ROOT/install/install.sh" "$@" > "$T/out" 2>&1
}
install_ps1() {
  env HOME="$T/home" TMPDIR="$T/pwsh" XDG_CACHE_HOME="$T/pwsh" XDG_CONFIG_HOME="$T/pwsh" \
    XDG_DATA_HOME="$T/pwsh" POWERSHELL_TELEMETRY_OPTOUT=1 POWERSHELL_UPDATECHECK=Off \
    pwsh -NoProfile -File "$ROOT/install/install.ps1" "$@" > "$T/out" 2>&1
}
unchanged() {
  state > "$T/after"
  cmp -s "$T/before" "$T/after" && return
  echo "        files differ, for example:"
  diff "$T/before" "$T/after" | grep '^[<>]' | head -n 4
  return 1
}
# The newest backup.
backup_folder() { ls -dt "$T/home/.claude/nexus-backups/"* | head -n 1; }

# same_access: each existing file and its backup copy have the access from before.
same_access() {
  local file backup result=0
  backup="$(backup_folder)"
  for file in $FILES; do
    [ "$(access "$T/home/.claude/$file")" = "$(cat "$T/access-${file##*/}")" ] ||
      { echo "        $file has other access than before"; result=1; }
    [ "$(access "$backup/$file")" = "$(cat "$T/access-${file##*/}")" ] ||
      { echo "        the backup copy of $file has other access"; result=1; }
    grep -q -i nexus "$T/home/.claude/$file" || { echo "        $file was not installed"; result=1; }
  done
  [ "$(cd "$T/home" && find . -type l | wc -l)" = "$LINKS" ] ||
    { echo "        a symlink was replaced"; result=1; }
  return "$result"
}

# refused [OPTION ...]: install.ps1 must stop, name install.sh and leave every file alone.
refused() {
  local code=0 result=0 backups
  backups="$(ls "$T/home/.claude/nexus-backups" 2>/dev/null)"
  install_ps1 "$@" || code=$?
  [ "$code" = 1 ] || { echo "        exit code $code instead of 1"; result=1; }
  grep -q 'install/install\.sh' "$T/out" || { echo "        does not name install.sh"; result=1; }
  [ "$(ls "$T/home/.claude/nexus-backups" 2>/dev/null)" = "$backups" ] ||
    { echo "        made a backup folder"; result=1; }
  unchanged || result=1
  return "$result"
}

# check CASE NAME: install, restore and a failed install, each with its own fresh files.
check() {
  local name="$2" file
  if [ "$PWSH" = yes ]; then
    new_home "$1" && refused -Overwrite
    report $? "$name: install.ps1 refuses and changes nothing"
  fi

  new_home "$1" || { report 1 "$name: the test files could not be made"; return; }
  LINKS="$(cd "$T/home" && find . -type l | wc -l)"
  for file in $FILES; do access "$T/home/.claude/$file" > "$T/access-${file##*/}"; done
  install_sh --overwrite && same_access
  report $? "$name: install.sh keeps their access, also for the backup copies"
  install_sh --restore "$(backup_folder)" && unchanged
  report $? "$name: install.sh --restore brings back content and access"
  if [ "$PWSH" = yes ]; then
    # The newest backup now holds the installed files, so restoring it would change them.
    refused -Restore "$(backup_folder)"
    report $? "$name: install.ps1 -Restore refuses and changes nothing"
  fi

  new_home "$1"
  if PATH="$T/bin:$PATH" install_sh --overwrite; then
    echo "        the failure made by the test did not stop the installer"
    false
  else
    grep -q 'Rolled back' "$T/out" && unchanged && [ -z "$(ls -A "$T/tmp")" ]
  fi
  report $? "$name: a failed install brings back content and access"
}

PWSH=no
if command -v pwsh >/dev/null 2>&1; then
  PWSH=yes
  mkdir "$T/pwsh"
else
  echo "skipped install.ps1: PowerShell 7 (pwsh) was not found"
fi
check private "private files"
check linked "symlinks to private files"
GROUP="$(id -G | tr ' ' '\n' | grep -v -x "$(id -g)" | head -n 1)"
if [ -z "$GROUP" ] && [ "$(id -u)" = 0 ]; then GROUP=65534; fi
if [ -n "$GROUP" ]; then
  check group "files of another group"
else
  echo "skipped files of another group: this account has only one group"
fi
if command -v setfacl >/dev/null 2>&1 && : > "$T/try" && setfacl -m u:65534:r "$T/try" 2>/dev/null; then
  check rule "files with an extra access rule"
else
  echo "skipped files with an extra access rule: setfacl does not work here"
fi
if [ "$(id -u)" = 0 ]; then
  check owner "files of another owner, installed as root"
else
  echo "skipped files of another owner: this needs root"
fi
exit "$FAILED"
