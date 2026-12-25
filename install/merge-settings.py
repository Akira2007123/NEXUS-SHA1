"""Merge NEXUS settings into existing Claude Code settings.

Usage: merge-settings.py EXISTING NEXUS OUTPUT

Every existing setting and rule is kept. Missing NEXUS settings and rules are added.
EXISTING is never written. Prints a warning for each existing setting that weakens
the NEXUS approval rules. Exits non-zero if EXISTING is unusable, which includes text
that is not UTF-8 and repeated keys, because merging would lose data.
"""
import codecs
import json
import sys

# The first three were installed by NEXUS 1.0.0.
BROAD_RULES = {
    "Bash(git diff *)", "Bash(git log *)", "Bash(rg *)",
    "Bash", "Bash(*)", "Bash( *)", "Bash(git *)", "Bash(find *)",
    "Bash(python *)", "Bash(python3 *)", "Bash(node *)", "Bash(npm *)", "Bash(npm run *)",
    "PowerShell", "PowerShell(*)", "PowerShell( *)", "PowerShell(git *)",
}
LOOSE_MODES = ("auto", "bypassPermissions")


def merge(existing, nexus, path=""):
    if not isinstance(existing, dict):
        raise ValueError(f"{path or 'the top level'} must be a JSON object")
    for key, value in nexus.items():
        where = f"{path}.{key}" if path else key
        if key not in existing:
            existing[key] = value
        elif isinstance(value, dict):
            merge(existing[key], value, where)
        elif isinstance(value, list):
            if not isinstance(existing[key], list):
                raise ValueError(f"{where} must be a JSON array")
            existing[key].extend(item for item in value if item not in existing[key])
    return existing


def reject_repeats(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("an object repeats a key, and merging would drop one of the values")
    return result


def find_warnings(settings):
    if not isinstance(settings, dict):
        return []
    warnings = []
    if settings.get("disableAllHooks"):
        warnings.append(
            "your settings turn hooks off (disableAllHooks), so NEXUS cannot detect a "
            "project that replaces its specialists")
    permissions = settings.get("permissions", {})
    if not isinstance(permissions, dict):
        return warnings
    allow = permissions.get("allow", [])
    warnings += [
        f"your allow rule {rule} is broad and can skip approval prompts"
        for rule in (allow if isinstance(allow, list) else [])
        if isinstance(rule, str) and rule.replace(":*)", " *)") in BROAD_RULES
    ]
    if permissions.get("defaultMode") in LOOSE_MODES:
        warnings.append(
            f"your default mode is {permissions['defaultMode']}, so NEXUS left auto and "
            "bypass modes available. Commands without a NEXUS rule may run unprompted")
    return warnings


def main():
    existing_path, nexus_path, output_path = sys.argv[1:]
    with open(nexus_path, encoding="utf-8") as f:
        nexus = json.load(f)
    try:
        with open(existing_path, "rb") as f:
            raw = f.read()
        text = raw.decode("utf-8-sig")
        existing = json.loads(text, object_pairs_hook=reject_repeats) if text.strip() else {}
        warnings = find_warnings(existing)
        if isinstance(existing, dict) and isinstance(existing.get("permissions"), dict):
            if existing["permissions"].get("defaultMode") in LOOSE_MODES:
                # The user chose this mode, so do not switch it off.
                del nexus["permissions"]["disableAutoMode"]
                del nexus["permissions"]["disableBypassPermissionsMode"]
        merged = merge(existing, nexus)
    except ValueError as error:
        sys.exit(f"Cannot merge settings.json: {error}")
    # Keep a byte order mark if the file had one.
    encoding = "utf-8-sig" if raw.startswith(codecs.BOM_UTF8) else "utf-8"
    with open(output_path, "w", encoding=encoding) as f:
        json.dump(merged, f, indent=2, ensure_ascii=False)
        f.write("\n")
    for warning in warnings:
        print(f"WARNING: {warning}.")


if __name__ == "__main__":
    main()
