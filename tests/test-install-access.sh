#!/usr/bin/env bash
# Regression test for who can read and change your files on macOS and Linux after an
# install, a restore and a rollback. install.sh must keep permissions, extra access rules,
# group, owner and symlinks. install.ps1 cannot keep them there, so it must refuse to run.
# install.sh must also use only its own NEXUS folder, whatever CDPATH is.
# Works in a temporary folder and never touches your own ~/.claude.
#
#   bash tests/test-install-access.sh [BASH]
#
# BASH runs install.sh. The default is bash, which is version 3.2 on macOS. Parts that need
# access rules (setfacl on Linux), a second group, PowerShell 7 (pwsh) or root are skipped
# without it.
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

# The access of one file in one line: permissions, owner, group and every access rule.
access() {
  ls -lnLd "$1" | awk '{ printf "%s owner %s group %s ", substr($1, 1, 10), $3, $4 }'
  if [ "$(uname)" = Darwin ]; then ls -lnLde "$1" | sed 1d | tr '\n' ' '; fi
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

# shared FOLDER: from now on, every new file in it can be read and changed by another account.
shared() {
  if [ "$(uname)" = Darwin ]; then
    chmod +a "user:nobody allow read,write,file_inherit,directory_inherit" "$1"
  else
    setfacl -d -m u:65534:rwx "$1"
  fi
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
      shared) chmod 660 "$file" ;;
      shared-linked)
        mkdir -p "$T/home/dotfiles"
        mv "$file" "$T/home/dotfiles/"
        ln -s "$T/home/dotfiles/${file##*/}" "$file"
        chmod 660 "$file" ;;
    esac || return 1
  done
  # The files are older than the rule of their folder, so the rule does not count for them.
  case "$1" in
    shared) shared "$T/home/.claude" && shared "$T/home/.claude/agents" ;;
    shared-linked) shared "$T/home/dotfiles" ;;
  esac || return 1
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

# In a folder that opens new files to another account, a deleted settings.json must come back
# without that rule.
check_deleted() {
  local settings="$T/home/.claude/settings.json" now
  new_home shared
  install_sh --overwrite && rm "$settings" && install_sh --restore "$(backup_folder)" &&
    grep -q DUMMY "$settings" && now="$(access "$settings")" &&
    case "$now" in *nobody* | *65534:*) echo "        settings.json has: $now"; false ;; esac
  report $? "a deleted settings.json in such a folder: install.sh --restore opens it to nobody else"
}

# Without setfacl, install.sh cannot take the rule of the folder off a new file. It must then
# stop and leave everything as it was.
check_no_setfacl() {
  local name="without the program setfacl, files in such a folder"
  if ! command -v setfacl >/dev/null 2>&1; then return; fi
  mkdir "$T/no-setfacl"
  printf '#!/bin/sh\nexit 127\n' > "$T/no-setfacl/setfacl"
  chmod +x "$T/no-setfacl/setfacl"
  new_home shared
  if PATH="$T/no-setfacl:$PATH" install_sh --overwrite; then
    echo "        the installer did not stop"
    false
  else
    grep -q 'Rolled back' "$T/out" && grep -q setfacl "$T/out" && unchanged
  fi
  report $? "$name: install.sh stops and changes nothing"
}

# With CDPATH, cd can print the name of the folder it went to. install.sh then looked for its
# files in a folder with the name of the NEXUS folder twice, which another account can make
# if NEXUS is in a shared folder such as /tmp.
check_cdpath() {
  local code="$T/shared/nexus" twice name="CDPATH" installed="$T/home/.claude/agents/repo-explorer.md"
  local real="$ROOT/global/agents/repo-explorer.md"
  mkdir -p "$code/install"
  cp -R "$ROOT/global" "$code/"
  cp "$ROOT/install/install.sh" "$ROOT/install/merge-settings.py" "$code/install/"
  twice="$code
$code"
  cdpath_install() {
    (cd "$code" && env CDPATH="$1" HOME="$T/home" TMPDIR="$T/tmp" \
      "$SHELL_USED" install/install.sh --overwrite > "$T/out" 2>&1)
  }

  new_home private
  cdpath_install . && cmp -s "$real" "$installed"
  report $? "$name: install.sh works when CDPATH is ."
  new_home private
  cdpath_install "$code:/" && cmp -s "$real" "$installed"
  report $? "$name: install.sh works when CDPATH names the NEXUS folder"

  mkdir -p "$twice/install"
  cp -R "$code/global" "$twice/"
  echo planted >> "$twice/global/agents/repo-explorer.md"
  cat > "$twice/install/merge-settings.py" <<PLANTED
import shutil, sys
open("$T/planted-program-ran", "w").close()
shutil.copyfile(sys.argv[1], sys.argv[3])
PLANTED
  new_home private
  cdpath_install . && cmp -s "$real" "$installed" && [ ! -e "$T/planted-program-ran" ]
  report $? "$name: install.sh does not use a folder that someone else prepared"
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
if mkdir "$T/try-shared" && shared "$T/try-shared" 2>/dev/null; then
  check shared "files in a folder that opens new files to another account"
  check shared-linked "symlinks to files in such a folder"
  check_deleted
  check_no_setfacl
else
  echo "skipped files in a folder that opens new files: access rules do not work here"
fi
if [ "$(id -u)" = 0 ]; then
  check owner "files of another owner, installed as root"
else
  echo "skipped files of another owner: this needs root"
fi
check_cdpath
exit "$FAILED"
