#!/usr/bin/env bash
# Installs NEXUS into ~/.claude, keeping existing settings and instructions.
#
#   bash install/install.sh                    install or update
#   bash install/install.sh --overwrite        also replace agent and skill files that differ
#   bash install/install.sh --restore FOLDER   go back to a backup made by this installer
#
# If a step fails or is interrupted, the changes made so far are rolled back.
set -euo pipefail
OVERWRITE=false
RESTORE=""
case "${1:-}" in
  "") ;;
  --overwrite) OVERWRITE=true ;;
  --restore) RESTORE="${2:?--restore needs a backup folder}" ;;
  *) echo "Usage: bash install/install.sh [--overwrite | --restore FOLDER]" >&2; exit 2 ;;
esac
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE="$ROOT/global"
TARGET="$HOME/.claude"
BACKUP="$TARGET/nexus-backups/$(date +%Y%m%d-%H%M%S)-$$"
MANIFEST="nexus-backup.txt"
BEGIN_MARK="<!-- NEXUS:BEGIN (managed by the NEXUS installer) -->"
END_MARK="<!-- NEXUS:END -->"
CHANGING=false
PENDING=""

# Follows symlinks, so a dotfiles link stays a link and its target is updated.
resolve() {
  local path="$1" link
  while [[ -L "$path" ]]; do
    link="$(readlink "$path")"
    case "$link" in
      /*) path="$link" ;;
      *) path="$(dirname "$path")/$link" ;;
    esac
  done
  printf '%s\n' "$path"
}

# put SOURCE DESTINATION: replaces the file in one step, so it is never half written.
put() {
  local dst dir
  dst="$(resolve "$2")" && dir="$(dirname "$dst")" && mkdir -p "$dir" &&
    PENDING="$(mktemp "$dir/.nexus.XXXXXX")" || return 1
  if [[ -e "$dst" ]]; then cp -p "$dst" "$PENDING" || return 1; fi
  cat "$1" > "$PENDING" && mv -f "$PENDING" "$dst" && PENDING=""
}

# backup LIST: copies the current files, and records which ones do not exist yet.
# The manifest is written last, so a backup without one is incomplete.
backup() {
  local file
  mkdir -p "$BACKUP"
  chmod 700 "$BACKUP"
  while IFS= read -r file; do
    if [[ -e "$TARGET/$file" ]]; then
      mkdir -p "$BACKUP/$(dirname "$file")"
      cp -pL "$TARGET/$file" "$BACKUP/$file"
      printf 'kept %s\n' "$file"
    else
      printf 'added %s\n' "$file"
    fi
  done < "$1" > "$WORK/manifest"
  cp "$WORK/manifest" "$BACKUP/$MANIFEST"
}

# restore FOLDER: puts back saved files and removes files that did not exist then.
restore() {
  local action file failed=0
  while read -r action file; do
    case "$file" in
      *..*) echo "Skipped an unexpected path in the backup: $file" >&2; failed=1; continue ;;
      CLAUDE.md|settings.json|settings.nexus.json|agents/*|skills/*|nexus/*) ;;
      *) echo "Skipped an unexpected path in the backup: $file" >&2; failed=1; continue ;;
    esac
    case "$action" in
      kept)
        if ! cmp -s "$1/$file" "$TARGET/$file"; then
          put "$1/$file" "$TARGET/$file" || failed=1
        fi ;;
      added) rm -f "$(resolve "$TARGET/$file")" || failed=1 ;;
    esac
  done < "$1/$MANIFEST"
  return "$failed"
}

finish() {
  local status=$?
  trap - EXIT
  trap '' HUP INT TERM
  set +e
  if [[ -n "$PENDING" ]]; then rm -f "$PENDING"; fi
  if [[ "$CHANGING" == true ]]; then
    echo "The change did not finish. Rolling back." >&2
    if restore "$BACKUP"; then
      echo "Rolled back. Your files are as they were before." >&2
    else
      echo "Some files could not be rolled back. When the cause is fixed, run:" >&2
      echo "  bash install/install.sh --restore \"$BACKUP\"" >&2
    fi
    if [[ "$status" == 0 ]]; then status=1; fi
  fi
  rm -rf "$WORK"
  exit "$status"
}
WORK="$(mktemp -d)"
trap finish EXIT
trap 'exit 130' HUP INT TERM

if [[ -n "$RESTORE" ]]; then
  if [[ ! -f "$RESTORE/$MANIFEST" ]]; then
    echo "$RESTORE is not a complete NEXUS backup. Nothing was changed." >&2
    exit 1
  fi
  RESTORE="$(cd "$RESTORE" && pwd)"
  sed -e 's/^kept //' -e 's/^added //' "$RESTORE/$MANIFEST" > "$WORK/changes"
  backup "$WORK/changes"
  echo "Backup of the current files: $BACKUP"
  CHANGING=true
  restore "$RESTORE"
  CHANGING=false
  echo "Restored $RESTORE. Restart Claude Code."
  exit 0
fi

# 1. Prepare everything first, so a problem stops the install before any change.
SETTINGS_FILE=settings.json
: > "$WORK/warnings"
if [[ -e "$TARGET/settings.json" ]]; then
  if command -v python3 >/dev/null 2>&1 && python3 -c '' >/dev/null 2>&1; then
    python3 "$ROOT/install/merge-settings.py" \
      "$TARGET/settings.json" "$SOURCE/settings.json" "$WORK/settings.json" > "$WORK/warnings"
  else
    SETTINGS_FILE=settings.nexus.json
    cp "$SOURCE/settings.json" "$WORK/settings.json"
    if grep -qE '"Bash\((git diff|git log|rg) ?\*\)"' "$TARGET/settings.json"; then
      echo "WARNING: settings.json has broad git or rg rules from NEXUS 1.0.0." > "$WORK/warnings"
    fi
  fi
else
  cp "$SOURCE/settings.json" "$WORK/settings.json"
fi

: > "$WORK/kept.md"
if [[ -e "$TARGET/CLAUDE.md" ]]; then
  # Drop the block from an earlier install and keep everything else.
  if ! awk -v b="$BEGIN_MARK" -v e="$END_MARK" '
    { line = $0; sub(/\r$/, "", line) }
    line == b { if (inside) exit 1; inside = 1; next }
    line == e { if (!inside) exit 1; inside = 0; next }
    !inside { print }
    END { if (inside) exit 1 }
  ' "$TARGET/CLAUDE.md" > "$WORK/kept.md"; then
    echo "The NEXUS markers in $TARGET/CLAUDE.md are damaged. Nothing was changed." >&2
    echo "Remove the NEXUS block by hand, then run this again." >&2
    exit 1
  fi
fi
{
  # $(...) trims trailing blank lines, so repeated installs give the same file.
  kept="$(cat "$WORK/kept.md")"
  if [[ -n "$kept" ]]; then printf '%s\n\n' "$kept"; fi
  printf '%s\n' "$BEGIN_MARK"
  cat "$SOURCE/CLAUDE.md"
  printf '%s\n' "$END_MARK"
} > "$WORK/CLAUDE.md"

(cd "$SOURCE" && find agents skills nexus -type f) > "$WORK/files"

: > "$WORK/conflicts"
while IFS= read -r file; do
  if [[ -e "$TARGET/$file" ]] && ! cmp -s "$SOURCE/$file" "$TARGET/$file"; then
    printf '  %s\n' "$TARGET/$file" >> "$WORK/conflicts"
  fi
done < "$WORK/files"
if [[ -s "$WORK/conflicts" && "$OVERWRITE" != true ]]; then
  echo "These files already exist and differ from the NEXUS versions:" >&2
  cat "$WORK/conflicts" >&2
  echo "Nothing was changed. To back them up and replace them, run:" >&2
  echo "  bash install/install.sh --overwrite" >&2
  exit 1
fi

# 2. Back up every file that is about to change.
{ echo CLAUDE.md; echo "$SETTINGS_FILE"; cat "$WORK/files"; } > "$WORK/changes"
backup "$WORK/changes"
echo "Backup of every file that will change: $BACKUP"

# 3. Install.
CHANGING=true
while IFS= read -r file; do
  put "$SOURCE/$file" "$TARGET/$file"
done < "$WORK/files"
put "$WORK/CLAUDE.md" "$TARGET/CLAUDE.md"
put "$WORK/settings.json" "$TARGET/$SETTINGS_FILE"
CHANGING=false

echo "NEXUS installed in $TARGET. Your existing settings and CLAUDE.md text were kept."
echo "To undo this install: bash install/install.sh --restore \"$BACKUP\""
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
