"""Merge NEXUS permission rules into existing Claude Code settings.

Usage: merge-settings.py EXISTING NEXUS OUTPUT

Every existing setting and rule is kept. NEXUS rules that are missing are added.
EXISTING is never written. Exits non-zero, with no output file, if it is unusable.
"""
import json
import sys


def merge(existing, nexus):
    if not isinstance(existing, dict):
        raise ValueError("the top level must be a JSON object")
    permissions = existing.setdefault("permissions", {})
    if not isinstance(permissions, dict):
        raise ValueError('"permissions" must be a JSON object')
    for kind, rules in nexus["permissions"].items():
        current = permissions.setdefault(kind, [])
        if not isinstance(current, list):
            raise ValueError(f'"permissions.{kind}" must be a JSON array')
        current.extend(rule for rule in rules if rule not in current)
    return existing


def main():
    existing_path, nexus_path, output_path = sys.argv[1:]
    with open(nexus_path, encoding="utf-8") as f:
        nexus = json.load(f)
    try:
        with open(existing_path, encoding="utf-8-sig") as f:
            text = f.read()
        merged = merge(json.loads(text) if text.strip() else {}, nexus)
    except ValueError as error:
        sys.exit(f"Cannot merge {existing_path}: {error}")
    with open(output_path, "w", encoding="utf-8") as f:
        json.dump(merged, f, indent=2, ensure_ascii=False)
        f.write("\n")


if __name__ == "__main__":
    main()
