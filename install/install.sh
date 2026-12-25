#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE="$ROOT/global"
TARGET="$HOME/.claude"
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP="$TARGET/nexus-backups/$STAMP"

mkdir -p "$TARGET" "$BACKUP"

for item in CLAUDE.md settings.json agents skills; do
  if [[ -e "$TARGET/$item" ]]; then
    cp -a "$TARGET/$item" "$BACKUP/$item"
  fi
  if [[ -d "$SOURCE/$item" ]]; then
    mkdir -p "$TARGET/$item"
    cp -a "$SOURCE/$item/." "$TARGET/$item/"
  else
    cp -f "$SOURCE/$item" "$TARGET/$item"
  fi
done

echo "NEXUS installed in $TARGET"
echo "Existing colliding files backed up to $BACKUP"
echo "Review settings and permissions, then restart Claude Code."
