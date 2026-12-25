#!/usr/bin/env bash
# Installs NEXUS into ~/.claude, keeping existing settings and instructions.
# Stops if an agent or skill file would be replaced, unless --overwrite is given.
set -euo pipefail
OVERWRITE=false
case "${1:-}" in
  "") ;;
  --overwrite) OVERWRITE=true ;;
  *) echo "Usage: bash install/install.sh [--overwrite]" >&2; exit 2 ;;
esac
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE="$ROOT/global"
TARGET="$HOME/.claude"
BACKUP="$TARGET/nexus-backups/$(date +%Y%m%d-%H%M%S)-$$"
BEGIN_MARK="<!-- NEXUS:BEGIN (managed by the NEXUS installer) -->"
END_MARK="<!-- NEXUS:END -->"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# 1. Prepare everything first, so a problem stops the install before any change.
SETTINGS_MODE=replace
if [[ -e "$TARGET/settings.json" ]]; then
  if command -v python3 >/dev/null 2>&1 && python3 -c '' >/dev/null 2>&1; then
    python3 "$ROOT/install/merge-settings.py" \
      "$TARGET/settings.json" "$SOURCE/settings.json" "$WORK/settings.json"
  else
    SETTINGS_MODE=manual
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

(cd "$SOURCE" && find agents skills -type f) > "$WORK/files"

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
mkdir -p "$BACKUP"
{ echo CLAUDE.md; echo settings.json; cat "$WORK/files"; } | while IFS= read -r file; do
  if [[ -e "$TARGET/$file" ]]; then
    mkdir -p "$BACKUP/$(dirname "$file")"
    cp -pL "$TARGET/$file" "$BACKUP/$file"
  fi
done

# 3. Install. Writing through cat keeps symlinked dotfiles as symlinks.
while IFS= read -r file; do
  mkdir -p "$TARGET/$(dirname "$file")"
  cat "$SOURCE/$file" > "$TARGET/$file"
done < "$WORK/files"
cat "$WORK/CLAUDE.md" > "$TARGET/CLAUDE.md"
if [[ "$SETTINGS_MODE" == manual ]]; then
  cp "$SOURCE/settings.json" "$TARGET/settings.nexus.json"
else
  cat "$WORK/settings.json" > "$TARGET/settings.json"
fi

echo "NEXUS installed in $TARGET. Your existing settings and CLAUDE.md text were kept."
echo "Backup of every changed file: $BACKUP"
if [[ "$SETTINGS_MODE" == manual ]]; then
  echo "WARNING: Python 3 was not found, so settings.json was NOT changed and the NEXUS"
  echo "permission rules are NOT active. Add them by hand from $TARGET/settings.nexus.json"
fi
if grep -q '^# NEXUS Core — Universal Engineering Protocol' "$WORK/kept.md"; then
  echo "WARNING: CLAUDE.md also contains an older copy of NEXUS. Remove the text above"
  echo "the NEXUS:BEGIN marker, keeping anything you added yourself."
fi
echo "Review settings and permissions, then restart Claude Code."
