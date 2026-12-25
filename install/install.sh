#!/usr/bin/env bash
# Installs NEXUS into ~/.claude, keeping existing settings and instructions.
#
#   bash install/install.sh                    install or update
#   bash install/install.sh --overwrite        also replace NEXUS files that differ
#   bash install/install.sh --restore FOLDER   go back to a backup made by this installer
#
# Everything is prepared and backed up before the first change. If a step fails or is
# interrupted, the changes made so far are rolled back.
set -euo pipefail

usage() {
  echo "Usage: bash install/install.sh [--overwrite | --restore FOLDER]" >&2
  exit 2
}
OVERWRITE=false
RESTORE=""
case "$#:${1:-}" in
  0:) ;;
  1:--overwrite) OVERWRITE=true ;;
  2:--restore) RESTORE="$2"; [[ -n "$RESTORE" ]] || usage ;;
  *) usage ;;
esac

# With CDPATH, cd can go to another folder, and prints where it went.
unset CDPATH
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE="$ROOT/global"
TARGET="$HOME/.claude"
BACKUP="$TARGET/nexus-backups/$(date +%Y%m%d-%H%M%S)-$$"
MANIFEST="nexus-backup.txt"
MANIFEST_HEADER="NEXUS-BACKUP 2"
SAFE_FILE='^(CLAUDE\.md|settings\.json|settings\.nexus\.json|(agents|skills|nexus)/[A-Za-z0-9._/-]+)$'
BEGIN_MARK="<!-- NEXUS:BEGIN (managed by the NEXUS installer) -->"
END_MARK="<!-- NEXUS:END -->"
CHANGING=false
PENDING=""

stop() {
  echo "$1 Nothing was changed." >&2
  exit 1
}

# Shows a message while files are being changed. When a message cannot be written, bash 3.2
# on macOS puts it in front of the next output, such as a path that the rollback reads from
# $( ). In a subshell it is lost instead.
say() {
  (echo "$1" >&2)
}

# Follows symlinks, so a dotfiles link stays a link and its target is updated.
resolve() {
  local path="$1" link count=0
  while [[ -L "$path" ]]; do
    count=$((count + 1))
    if (( count > 40 )); then
      echo "Too many symlinks: $1" >&2
      return 1
    fi
    link="$(readlink "$path")" || return 1
    case "$link" in
      /*) path="$link" ;;
      *) path="$(dirname "$path")/$link" ;;
    esac
  done
  printf '%s\n' "$path"
}

hash_of() {
  local out
  if command -v sha256sum >/dev/null 2>&1; then
    out="$(sha256sum < "$1")" || return 1
  else
    out="$(shasum -a 256 < "$1")" || return 1
  fi
  printf '%s\n' "${out%% *}"
}

# Ctrl+C must not stop mktemp after it made a file but before it reported the name, or the
# file would stay behind. Always called in $( ), so only that subshell ignores the signals.
make_temp() {
  trap '' HUP INT TERM
  mktemp "$@"
}

# A folder can have access rules (ACLs) that every new file in it gets. Takes them off a new
# file or folder. macOS does this with chmod -N, Linux with setfacl -b.
drop_rules() {
  chmod -N "$1" 2>/dev/null || setfacl -b "$1" 2>/dev/null || true
}

# ls shows a + after the permissions of a file with access rules.
has_rules() {
  [[ "$(LC_ALL=C ls -ld "$1")" == ??????????+* ]]
}

# copy_access FILE NEW_FILE: gives NEW_FILE the owner, permissions and access rules of FILE.
# cp -p can leave a rule of the folder on it, and then another account could read or change
# your settings. So this stops if drop_rules could not take the rules off.
copy_access() {
  if has_rules "$2" && ! has_rules "$1"; then
    say "$1 would get the access rules of its folder. Install the program setfacl (package acl), then run this again."
    return 1
  fi
  cp -p "$1" "$2"
}

# put SOURCE DESTINATION: replaces the file in one step, so it is never half written.
put() {
  local dst dir
  dst="$(resolve "$2")" && dir="$(dirname "$dst")" && mkdir -p "$dir" &&
    PENDING="$(make_temp "$dir/.nexus.XXXXXX")" || return 1
  drop_rules "$PENDING"
  if { [[ ! -e "$dst" ]] || copy_access "$dst" "$PENDING"; } &&
    cat "$1" > "$PENDING" && mv -f "$PENDING" "$dst"; then
    PENDING=""
  else
    rm -f "$PENDING"
    PENDING=""
    return 1
  fi
}

remove() {
  local dst
  dst="$(resolve "$1")" && rm -f "$dst"
}

# The plan lists the changes to make, one per line: "write FILE" or "remove FILE".
# New content for each "write" is in $WORK/new.
plan_write() {
  if [[ ! -e "$TARGET/$1" ]] || ! cmp -s "$WORK/new/$1" "$TARGET/$1"; then
    printf 'write %s\n' "$1" >> "$WORK/plan"
  fi
}

# Saves every file in the plan and checks each copy. The list is written last, so a
# backup without a complete list is never used.
backup() {
  local action file dst hash
  mkdir -p "$BACKUP"
  drop_rules "$BACKUP"
  chmod 700 "$BACKUP"
  {
    printf '%s\n' "$MANIFEST_HEADER"
    while read -r action file; do
      dst="$(resolve "$TARGET/$file")"
      if [[ -f "$dst" ]]; then
        mkdir -p "$BACKUP/$(dirname "$file")"
        cp -p "$dst" "$BACKUP/$file"
        cmp -s "$dst" "$BACKUP/$file" || stop "$file could not be backed up correctly."
        hash="$(hash_of "$BACKUP/$file")"
        printf 'kept %s %s\n' "$hash" "$file"
      elif [[ -e "$dst" ]]; then
        stop "$TARGET/$file is not a regular file."
      else
        printf 'added - %s\n' "$file"
      fi
    done < "$WORK/plan"
    printf 'END\n'
  } > "$WORK/manifest"
  cp "$WORK/manifest" "$BACKUP/$MANIFEST.partial"
  mv "$BACKUP/$MANIFEST.partial" "$BACKUP/$MANIFEST"
  echo "Backup of every file that will change: $BACKUP"
}

same_as_backup() {
  if [[ -f "$BACKUP/$1" ]]; then
    cmp -s "$BACKUP/$1" "$TARGET/$1"
  else
    [[ ! -e "$TARGET/$1" ]]
  fi
}

# Makes the planned changes. A file that changed since the backup stops the install.
commit() {
  local action file
  : > "$WORK/changed"
  CHANGING=true
  while read -r action file; do
    if ! same_as_backup "$file"; then
      say "$TARGET/$file was changed by another program. Close Claude Code and try again."
      exit 1
    fi
    printf '%s\n' "$file" >> "$WORK/changed"
    case "$action" in
      write) put "$WORK/new/$file" "$TARGET/$file" ;;
      remove) remove "$TARGET/$file" ;;
    esac
  done < "$WORK/plan"
  CHANGING=false
}

# Undoes only the files that commit touched, and continues past a file that fails.
rollback() {
  local file failed=0
  while IFS= read -r file; do
    if same_as_backup "$file"; then continue; fi
    if [[ -f "$BACKUP/$file" ]]; then
      put "$BACKUP/$file" "$TARGET/$file" || failed=1
    else
      remove "$TARGET/$file" || failed=1
    fi
    if ! same_as_backup "$file"; then
      say "Not rolled back: $TARGET/$file"
      failed=1
    fi
  done < "$WORK/changed"
  return "$failed"
}

# finish [STATUS]: cleans up and exits. Ctrl+C can arrive after this started but before it
# ignores signals. The signal handler then calls it again, and that call does all the work.
finish() {
  local status=${1:-$?}
  # Ctrl+C also ends a program that shows the output, such as tee. PIPE is ignored too, so
  # a message that can no longer be shown does not stop the rollback.
  trap '' HUP INT TERM PIPE
  trap - EXIT
  set +e
  if [[ -n "$PENDING" ]]; then rm -f "$PENDING"; fi
  rm -f "$BACKUP/$MANIFEST.partial"
  if [[ "$CHANGING" == true ]]; then
    say "The change did not finish. Rolling back."
    if rollback; then
      say "Rolled back. Your files are as they were before."
    else
      say "Some files could not be rolled back. When the cause is fixed, run:"
      say "  bash install/install.sh --restore \"$BACKUP\""
    fi
    if [[ "$status" == 0 ]]; then status=1; fi
  fi
  if [[ -n "$WORK" ]]; then rm -rf "$WORK"; fi
  exit "$status"
}
WORK=""
trap finish EXIT
# A second Ctrl+C must not interrupt the rollback.
trap "trap '' HUP INT TERM; finish 130" HUP INT TERM
WORK="$(make_temp -d)"
mkdir "$WORK/new"
: > "$WORK/plan"
command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1 ||
  stop "sha256sum or shasum is needed to check backups."

# Checks the whole backup before planning any change. Each saved file is copied first
# and the copy is checked, so what was checked is what gets restored.
plan_restore() {
  local action hash file
  local bad="$RESTORE is not a complete, unmodified NEXUS backup."
  [[ -f "$RESTORE/$MANIFEST" ]] || stop "$bad"
  cp "$RESTORE/$MANIFEST" "$WORK/list"
  [[ "$(head -n 1 "$WORK/list")" == "$MANIFEST_HEADER" ]] || stop "$bad"
  [[ "$(tail -n 1 "$WORK/list")" == END ]] || stop "$bad"
  sed -e '1d' -e '$d' "$WORK/list" > "$WORK/entries"
  while read -r action hash file; do
    if [[ ! "$file" =~ $SAFE_FILE || "$file" == *..* ]]; then
      stop "$bad It lists an unexpected file: $file."
    fi
    case "$action" in
      kept)
        [[ -f "$RESTORE/$file" && ! -L "$RESTORE/$file" ]] || stop "$bad $file is missing."
        mkdir -p "$WORK/new/$(dirname "$file")"
        cp "$RESTORE/$file" "$WORK/new/$file"
        [[ "$(hash_of "$WORK/new/$file")" == "$hash" ]] || stop "$bad $file was modified."
        plan_write "$file" ;;
      added)
        if [[ -e "$TARGET/$file" ]]; then printf 'remove %s\n' "$file" >> "$WORK/plan"; fi ;;
      *) stop "$bad" ;;
    esac
  done < "$WORK/entries"
}

if [[ -n "$RESTORE" ]]; then
  plan_restore
  if [[ ! -s "$WORK/plan" ]]; then
    echo "Your files already match this backup. Nothing was changed."
    exit 0
  fi
  backup
  commit
  echo "Restored $RESTORE. Restart Claude Code."
  echo "To undo this restore: bash install/install.sh --restore \"$BACKUP\""
  exit 0
fi

# Adding UTF-8 text to a file in another encoding would damage it.
check_utf8() {
  local wrong="$TARGET/CLAUDE.md is not UTF-8 text. Save it as UTF-8, then run this again."
  # shellcheck disable=SC2094 # both commands only read the file
  LC_ALL=C tr -d '\000' < "$1" | cmp -s - "$1" || stop "$wrong"
  if command -v iconv >/dev/null 2>&1; then
    iconv -f UTF-8 -t UTF-8 < "$1" >/dev/null 2>&1 || stop "$wrong"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c 'import sys; sys.stdin.buffer.read().decode("utf-8")' < "$1" 2>/dev/null ||
      stop "$wrong"
  else
    stop "iconv or Python 3 is needed to check the encoding of $TARGET/CLAUDE.md."
  fi
}

# Read each existing file once. The checks before each change compare against this copy.
SETTINGS_FILE=settings.json
: > "$WORK/warnings"
if [[ -e "$TARGET/settings.json" ]]; then
  cp "$TARGET/settings.json" "$WORK/settings.before"
  if command -v python3 >/dev/null 2>&1 && python3 -c '' >/dev/null 2>&1; then
    python3 "$ROOT/install/merge-settings.py" \
      "$WORK/settings.before" "$SOURCE/settings.json" "$WORK/new/settings.json" \
      > "$WORK/warnings" || stop "$TARGET/settings.json could not be merged."
  else
    SETTINGS_FILE=settings.nexus.json
    cp "$SOURCE/settings.json" "$WORK/new/settings.nexus.json"
    if grep -qE '"Bash\((git diff|git log|rg) ?\*\)"' "$WORK/settings.before"; then
      echo "WARNING: settings.json has broad git or rg rules from NEXUS 1.0.0." >> "$WORK/warnings"
    fi
    if grep -qE '"disableAllHooks"[[:space:]]*:[[:space:]]*true' "$WORK/settings.before"; then
      echo "WARNING: hooks are turned off, so replaced specialists are not detected." >> "$WORK/warnings"
    fi
  fi
else
  cp "$SOURCE/settings.json" "$WORK/new/settings.json"
fi

: > "$WORK/claude.before"
if [[ -e "$TARGET/CLAUDE.md" ]]; then
  cp "$TARGET/CLAUDE.md" "$WORK/claude.before"
  check_utf8 "$WORK/claude.before"
fi
# Drop the block from an earlier install and keep every other line as it is, including
# its line ending. Blank lines at the end are trimmed, so repeated installs match.
if ! awk -v b="$BEGIN_MARK" -v e="$END_MARK" '
  { line = $0; sub(/\r$/, "", line) }
  line == b { if (inside) exit 1; inside = 1; next }
  line == e { if (!inside) exit 1; inside = 0; next }
  !inside { kept[++n] = $0 }
  END {
    if (inside) exit 1
    while (n > 0 && kept[n] ~ /^\r?$/) n--
    for (i = 1; i <= n; i++) print kept[i]
  }
' "$WORK/claude.before" > "$WORK/kept.md"; then
  stop "The NEXUS markers in $TARGET/CLAUDE.md are damaged. Remove the NEXUS block by hand, then run this again."
fi
EOL='\n'
if grep -q "$(printf '\r')\$" "$WORK/kept.md"; then EOL='\r\n'; fi
{
  cat "$WORK/kept.md"
  {
    if [[ -s "$WORK/kept.md" ]]; then echo; fi
    printf '%s\n' "$BEGIN_MARK"
    cat "$SOURCE/CLAUDE.md"
    printf '%s\n' "$END_MARK"
  } | awk -v eol="$EOL" '{ sub(/\r$/, ""); printf "%s%s", $0, eol }'
} > "$WORK/new/CLAUDE.md"

(cd "$SOURCE" && find agents skills nexus -type f) > "$WORK/files"
: > "$WORK/conflicts"
while IFS= read -r file; do
  mkdir -p "$WORK/new/$(dirname "$file")"
  cp "$SOURCE/$file" "$WORK/new/$file"
  if [[ -e "$TARGET/$file" ]] && ! cmp -s "$SOURCE/$file" "$TARGET/$file"; then
    printf '  %s\n' "$TARGET/$file" >> "$WORK/conflicts"
  fi
  plan_write "$file"
done < "$WORK/files"
if [[ -s "$WORK/conflicts" && "$OVERWRITE" != true ]]; then
  echo "These files already exist and differ from the NEXUS versions:" >&2
  cat "$WORK/conflicts" >&2
  echo "Nothing was changed. To back them up and replace them, run:" >&2
  echo "  bash install/install.sh --overwrite" >&2
  exit 1
fi
plan_write CLAUDE.md
plan_write "$SETTINGS_FILE"

if [[ -s "$WORK/plan" ]]; then
  backup
  # The new versions were built from the first copies, so those must still be current.
  if [[ -f "$BACKUP/CLAUDE.md" ]] && ! cmp -s "$BACKUP/CLAUDE.md" "$WORK/claude.before"; then
    stop "CLAUDE.md was changed by another program. Close Claude Code and try again."
  fi
  if [[ -f "$BACKUP/settings.json" ]] && ! cmp -s "$BACKUP/settings.json" "$WORK/settings.before"; then
    stop "settings.json was changed by another program. Close Claude Code and try again."
  fi
  commit
  echo "NEXUS installed in $TARGET. Your existing settings and CLAUDE.md text were kept."
  echo "To undo this install: bash install/install.sh --restore \"$BACKUP\""
else
  echo "NEXUS is already up to date in $TARGET. Nothing was changed."
fi
cat "$WORK/warnings"
if [[ "$SETTINGS_FILE" == settings.nexus.json ]]; then
  echo "WARNING: Python 3 was not found, so settings.json was NOT changed and the NEXUS"
  echo "permission rules are NOT active. Add them by hand from $TARGET/settings.nexus.json"
fi
if grep -q '^# NEXUS Core — Universal Engineering Protocol' "$WORK/kept.md"; then
  echo "WARNING: CLAUDE.md also contains an older copy of NEXUS. Remove the text above"
  echo "the NEXUS:BEGIN marker, keeping anything you added yourself."
fi
echo "Review settings and permissions, then restart Claude Code."
