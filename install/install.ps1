# Installs NEXUS into ~/.claude, keeping existing settings and instructions.
#
#   .\install\install.ps1                   install or update
#   .\install\install.ps1 -Overwrite        also replace NEXUS files that differ
#   .\install\install.ps1 -Restore FOLDER   go back to a backup made by this installer
#
# Everything is prepared and backed up before the first change. If a step fails, the
# changes made so far are rolled back.
# Keep this file ASCII: Windows PowerShell 5.1 misreads UTF-8 without a BOM.
[CmdletBinding(PositionalBinding = $false)]
param([switch]$Overwrite, [string]$Restore)
$ErrorActionPreference = "Stop"
$restoring = $PSBoundParameters.ContainsKey("Restore")
if ($restoring -and ($Overwrite -or -not $Restore)) {
  throw "Usage: .\install\install.ps1 [-Overwrite | -Restore FOLDER]"
}

$source = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "../global"))
$target = Join-Path $HOME ".claude"
$backup = Join-Path (Join-Path $target "nexus-backups") ((Get-Date -Format "yyyyMMdd-HHmmss") + "-$PID")
$manifestName = "nexus-backup.txt"
$manifestHeader = "NEXUS-BACKUP 2"
$safeFile = '^(CLAUDE\.md|settings\.json|settings\.nexus\.json|(agents|skills|nexus)/[A-Za-z0-9._/-]+)\z'
$beginMark = "<!-- NEXUS:BEGIN (managed by the NEXUS installer) -->"
$endMark = "<!-- NEXUS:END -->"
# Strict: throws on bytes that are not UTF-8 instead of replacing them.
$utf8 = New-Object System.Text.UTF8Encoding($false, $true)
$newlines = [char[]]"`r`n"

function Get-Hash([byte[]]$bytes) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace("-", "").ToLowerInvariant() }
  finally { $sha.Dispose() }
}

# Follows symlinks, so a dotfiles link stays a link and its target is updated.
function Resolve-Link($path) {
  $start = $path
  for ($count = 0; $count -le 40; $count++) {
    $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    if (-not $item -or $item.LinkType -ne "SymbolicLink") { return $path }
    $link = @($item.Target)[0]
    if (-not [IO.Path]::IsPathRooted($link)) { $link = Join-Path (Split-Path $path) $link }
    $path = $link
  }
  throw "Too many symlinks: $start. Nothing was changed."
}

# Describes one file to change. Before holds its current bytes, or null if it does not
# exist. After holds the new bytes, or null to remove it.
function New-Change($file) {
  $path = Resolve-Link (Join-Path $target $file)
  if ([IO.Directory]::Exists($path)) { throw "$path is not a regular file. Nothing was changed." }
  $before = $null
  if ([IO.File]::Exists($path)) { $before = [IO.File]::ReadAllBytes($path) }
  [PSCustomObject]@{ File = $file; Path = $path; Before = $before; After = $null; Touched = $false }
}

function Test-Same($a, $b) {
  if ($null -eq $a -or $null -eq $b) { return ($null -eq $a) -and ($null -eq $b) }
  [Convert]::ToBase64String($a) -ceq [Convert]::ToBase64String($b)
}

# Saves every file that will change and checks each copy. The list is written last, so
# a backup without a complete list is never used.
function Save-Backup($changes) {
  New-Item -ItemType Directory -Force -Path $backup | Out-Null
  $list = @($manifestHeader)
  foreach ($change in $changes) {
    if ($null -eq $change.Before) {
      $list += "added - $($change.File)"
      continue
    }
    $copy = Join-Path $backup $change.File
    New-Item -ItemType Directory -Force -Path (Split-Path $copy) | Out-Null
    # Copying first keeps the file's permissions on macOS and Linux.
    [IO.File]::Copy($change.Path, $copy)
    [IO.File]::WriteAllBytes($copy, $change.Before)
    if (-not (Test-Same ([IO.File]::ReadAllBytes($copy)) $change.Before)) {
      throw "$($change.File) could not be backed up correctly. Nothing was changed."
    }
    $list += "kept $(Get-Hash $change.Before) $($change.File)"
  }
  $list += "END"
  $listPath = Join-Path $backup $manifestName
  [IO.File]::WriteAllText("$listPath.partial", ($list -join "`n") + "`n", $utf8)
  [IO.File]::Move("$listPath.partial", $listPath)
  Write-Host "Backup of every file that will change: $backup"
}

# Makes the changes, and rolls them back if one fails.
#
# After Ctrl+C, PowerShell can end a finally block early if anything in it writes output.
# So Ctrl+C is held back while files change, and the code from here to the end of the
# function makes only .NET calls that return nothing or whose result is stored.
function Invoke-Changes($changes) {
  $finished = $false
  $failed = $false
  $held = $false
  $previous = $false
  try {
    $previous = [Console]::TreatControlCAsInput
    [Console]::TreatControlCAsInput = $true
    $held = $true
  } catch {
    # There is no console to hold Ctrl+C on. Rollback still runs.
    $held = $false
  }
  try {
    foreach ($change in $changes) {
      $path = $change.Path
      $exists = [IO.File]::Exists($path)
      $same = $exists -eq ($null -ne $change.Before)
      if ($same -and $exists) {
        $same = [Convert]::ToBase64String([IO.File]::ReadAllBytes($path)) -ceq [Convert]::ToBase64String($change.Before)
      }
      if (-not $same) { throw "$path was changed by another program. Close Claude Code and try again." }
      $change.Touched = $true
      if ($null -eq $change.After) {
        [IO.File]::Delete($path)
      } else {
        $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
        if ($exists) { [IO.File]::Copy($path, "$path.nexus-$PID", $true) }
        [IO.File]::WriteAllBytes("$path.nexus-$PID", $change.After)
        if ($exists) { [IO.File]::Replace("$path.nexus-$PID", $path, [NullString]::Value) }
        else { [IO.File]::Move("$path.nexus-$PID", $path) }
      }
    }
    $finished = $true
  } finally {
    if (-not $finished) {
      [Console]::Error.WriteLine("The change did not finish. Rolling back.")
      foreach ($change in $changes) {
        if ($change.Touched) {
          $path = $change.Path
          try {
            if ([IO.File]::Exists("$path.nexus-$PID")) { [IO.File]::Delete("$path.nexus-$PID") }
            if ($null -eq $change.Before) {
              if ([IO.File]::Exists($path)) { [IO.File]::Delete($path) }
            } else {
              [IO.File]::Copy([IO.Path]::Combine($backup, $change.File), "$path.nexus-$PID", $true)
              [IO.File]::WriteAllBytes("$path.nexus-$PID", $change.Before)
              if ([IO.File]::Exists($path)) { [IO.File]::Replace("$path.nexus-$PID", $path, [NullString]::Value) }
              else { [IO.File]::Move("$path.nexus-$PID", $path) }
            }
          } catch {
            # Keep going, so one locked file does not stop the others.
            $failed = $true
            [Console]::Error.WriteLine("Not rolled back: " + $path)
          }
        }
      }
      if ($failed) {
        [Console]::Error.WriteLine("When the cause is fixed, run: .\install\install.ps1 -Restore `"" + $backup + "`"")
      } else {
        [Console]::Error.WriteLine("Rolled back. Your files are as they were before.")
      }
    }
    if ($held) { [Console]::TreatControlCAsInput = $previous }
  }
}

# Checks the whole backup before planning any change, and returns the changes to make.
function Read-Backup($folder) {
  $bad = "$folder is not a complete, unmodified NEXUS backup. Nothing was changed."
  $listPath = Join-Path $folder $manifestName
  if (-not [IO.File]::Exists($listPath)) { throw $bad }
  $lines = @([IO.File]::ReadAllText($listPath, $utf8).TrimEnd($newlines) -split "`r?`n")
  if ($lines.Count -lt 2 -or $lines[0] -cne $manifestHeader -or $lines[-1] -cne "END") { throw $bad }
  for ($i = 1; $i -lt $lines.Count - 1; $i++) {
    $action, $hash, $file = $lines[$i] -split " ", 3
    if ($file -cnotmatch $safeFile -or $file.Contains("..")) { throw "$bad It lists an unexpected file: $file" }
    $change = New-Change $file
    if ($action -ceq "kept") {
      $saved = Join-Path $folder $file
      if (-not [IO.File]::Exists($saved)) { throw "$bad $file is missing." }
      $change.After = [IO.File]::ReadAllBytes($saved)
      if ((Get-Hash $change.After) -cne $hash) { throw "$bad $file was modified." }
    } elseif ($action -cne "added") { throw $bad }
    if (-not (Test-Same $change.Before $change.After)) { $change }
  }
}

if ($restoring) {
  if (-not (Test-Path -LiteralPath $Restore -PathType Container)) {
    throw "$Restore is not a folder. Nothing was changed."
  }
  $folder = (Resolve-Path -LiteralPath $Restore).ProviderPath
  $changes = @(Read-Backup $folder)
  if ($changes.Count -eq 0) {
    Write-Host "Your files already match this backup. Nothing was changed."
    return
  }
  Save-Backup $changes
  Invoke-Changes $changes
  Write-Host "Restored $folder. Restart Claude Code."
  Write-Host "To undo this restore: .\install\install.ps1 -Restore `"$backup`""
  return
}

# Decodes a user's file without losing anything, or stops. Remembers a byte order mark.
function Read-UserText($change) {
  $bytes = $change.Before
  $wrong = "$($change.Path) is not UTF-8 text. Save it as UTF-8, then run this again. Nothing was changed."
  if ([Array]::IndexOf($bytes, [byte]0) -ge 0) { throw $wrong }
  try { $text = $utf8.GetString($bytes) } catch { throw $wrong }
  $mark = $text.Length -gt 0 -and $text[0] -eq [char]0xFEFF
  if ($mark) { $text = $text.Substring(1) }
  [PSCustomObject]@{ Text = $text; Mark = $mark }
}

function Get-UserBytes($text, $mark) {
  if ($mark) { $text = [string][char]0xFEFF + $text }
  return , $utf8.GetBytes($text)
}

# Adds missing NEXUS settings and list entries. Existing values always stay.
function Merge-Settings($current, $new, $path) {
  foreach ($property in $new.PSObject.Properties) {
    $where = "$path$($property.Name)"
    $existing = $current.PSObject.Properties[$property.Name]
    if (-not $existing) {
      $current | Add-Member -NotePropertyName $property.Name -NotePropertyValue $property.Value
    } elseif ($property.Value -is [Management.Automation.PSCustomObject]) {
      if ($existing.Value -isnot [Management.Automation.PSCustomObject]) {
        throw "Cannot merge settings.json: $where must be a JSON object. Nothing was changed."
      }
      Merge-Settings $existing.Value $property.Value "$where."
    } elseif ($property.Value -is [Array]) {
      if ($existing.Value -isnot [Array]) {
        throw "Cannot merge settings.json: $where must be a JSON array. Nothing was changed."
      }
      $known = @($existing.Value | ForEach-Object { ConvertTo-Json -InputObject $_ -Depth 100 -Compress })
      $missing = @($property.Value | Where-Object {
        $known -cnotcontains (ConvertTo-Json -InputObject $_ -Depth 100 -Compress)
      })
      $existing.Value = @($existing.Value) + $missing
    }
  }
}

$warnings = @()
$settingsChange = New-Change "settings.json"
$settings = $utf8.GetString([IO.File]::ReadAllBytes((Join-Path $source "settings.json"))) | ConvertFrom-Json

# The checked-in hook uses sh. Run the PowerShell version of the check instead.
$shell = if ($PSVersionTable.PSEdition -eq "Core") { "pwsh" } else { "powershell.exe" }
$check = Join-Path (Join-Path $target "nexus") "check-agents.ps1"
$settings.hooks.PreToolUse[0].hooks = @([PSCustomObject]@{
  type = "command"
  command = $shell
  args = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $check)
})

$settingsMark = $false
if ($null -ne $settingsChange.Before) {
  $nexus = $settings
  $existing = Read-UserText $settingsChange
  $settingsMark = $existing.Mark
  $existingText = $existing.Text
  if (-not $existingText.Trim()) { $existingText = "{}" }

  # PowerShell 7 drops comments, and before 7.5 it can rewrite dates. Stop instead.
  $withoutStrings = [regex]::Replace($existingText, '"(\\.|[^"\\])*"', '""')
  if ($withoutStrings -match '//|/\*') {
    throw "settings.json contains comments, which this installer would remove. Nothing was changed."
  }
  $options = @{}
  if ((Get-Command ConvertFrom-Json).Parameters.ContainsKey("DateKind")) { $options.DateKind = "String" }
  elseif ($PSVersionTable.PSEdition -eq "Core" -and $existingText -match '"\d{4}-\d{2}-\d{2}T') {
    throw "settings.json contains a date that this PowerShell version could rewrite. Use PowerShell 7.5 or later, or Windows PowerShell 5.1. Nothing was changed."
  }
  try { $settings = $existingText | ConvertFrom-Json @options }
  catch { throw "Cannot merge settings.json: it is not valid JSON. Nothing was changed." }
  if ($settings -isnot [Management.Automation.PSCustomObject]) {
    throw "Cannot merge settings.json: the top level must be a JSON object. Nothing was changed."
  }

  # The first three were installed by NEXUS 1.0.0.
  $broadRules = @(
    "Bash(git diff *)", "Bash(git log *)", "Bash(rg *)",
    "Bash", "Bash(*)", "Bash( *)", "Bash(git *)", "Bash(find *)",
    "Bash(python *)", "Bash(python3 *)", "Bash(node *)", "Bash(npm *)", "Bash(npm run *)",
    "PowerShell", "PowerShell(*)", "PowerShell( *)", "PowerShell(git *)"
  )
  foreach ($rule in @($settings.permissions.allow)) {
    if ($rule -is [string] -and $broadRules -ccontains $rule.Replace(":*)", " *)")) {
      $warnings += "Your allow rule $rule is broad and can skip approval prompts."
    }
  }
  $mode = $settings.permissions.defaultMode
  if ("auto", "bypassPermissions" -ccontains $mode) {
    # The user chose this mode, so do not switch it off.
    $nexus.permissions.PSObject.Properties.Remove("disableAutoMode")
    $nexus.permissions.PSObject.Properties.Remove("disableBypassPermissionsMode")
    $warnings += "Your default mode is $mode, so NEXUS left auto and bypass modes available. Commands without a NEXUS rule may run unprompted."
  }
  if ($settings.disableAllHooks) {
    $warnings += "Your settings turn hooks off (disableAllHooks), so NEXUS cannot detect a project that replaces its specialists."
  }
  Merge-Settings $settings $nexus ""
}
$settingsText = (ConvertTo-Json -InputObject $settings -Depth 100) + "`n"
$settingsChange.After = Get-UserBytes $settingsText $settingsMark

# Drop the block from an earlier install and keep every other line as it is, including
# its line ending. Blank lines at the end are trimmed, so repeated installs match.
$claudeChange = New-Change "CLAUDE.md"
$claudeMark = $false
$kept = ""
if ($null -ne $claudeChange.Before) {
  $existing = Read-UserText $claudeChange
  $claudeMark = $existing.Mark
  $inside = $false
  $damaged = $false
  $keptText = New-Object System.Text.StringBuilder
  foreach ($match in [regex]::Matches($existing.Text, '[^\n]*\n|[^\n]+\z')) {
    $line = $match.Value.TrimEnd($newlines)
    if ($line -ceq $beginMark) { if ($inside) { $damaged = $true }; $inside = $true }
    elseif ($line -ceq $endMark) { if (-not $inside) { $damaged = $true }; $inside = $false }
    elseif (-not $inside) { $null = $keptText.Append($match.Value) }
  }
  if ($inside -or $damaged) {
    throw "The NEXUS markers in $($claudeChange.Path) are damaged. Nothing was changed. Remove the NEXUS block by hand, then run this again."
  }
  $kept = $keptText.ToString().TrimEnd($newlines)
}
$eol = if ($kept.Contains("`r`n")) { "`r`n" } else { "`n" }
$nexusText = $utf8.GetString([IO.File]::ReadAllBytes((Join-Path $source "CLAUDE.md"))).TrimEnd()
$claudeText = ("$beginMark`n$nexusText`n$endMark`n" -replace "`r?`n", $eol)
if ($kept) { $claudeText = $kept + $eol + $eol + $claudeText }
$claudeChange.After = Get-UserBytes $claudeText $claudeMark

$changes = @(foreach ($folder in "agents", "skills", "nexus") {
  foreach ($item in Get-ChildItem -LiteralPath (Join-Path $source $folder) -Recurse -File) {
    $change = New-Change ($item.FullName.Substring($source.Length + 1).Replace("\", "/"))
    $change.After = [IO.File]::ReadAllBytes($item.FullName)
    $change
  }
})
$conflicts = @($changes | Where-Object { $null -ne $_.Before -and -not (Test-Same $_.Before $_.After) } |
  ForEach-Object { $_.Path })
if ($conflicts.Count -gt 0 -and -not $Overwrite) {
  throw ("These files already exist and differ from the NEXUS versions:`n  " + ($conflicts -join "`n  ") +
    "`nNothing was changed. To back them up and replace them, run: .\install\install.ps1 -Overwrite")
}

$changes = @(($changes + $claudeChange + $settingsChange) |
  Where-Object { -not (Test-Same $_.Before $_.After) })
if ($changes.Count -gt 0) {
  Save-Backup $changes
  Invoke-Changes $changes
  Write-Host "NEXUS installed in $target. Your existing settings and CLAUDE.md text were kept."
  Write-Host "To undo this install: .\install\install.ps1 -Restore `"$backup`""
} else {
  Write-Host "NEXUS is already up to date in $target. Nothing was changed."
}
foreach ($warning in $warnings) { Write-Warning $warning }
if ($kept -match "(?m)^# NEXUS Core .* Universal Engineering Protocol") {
  Write-Warning "CLAUDE.md also contains an older copy of NEXUS. Remove the text above the NEXUS:BEGIN marker, keeping anything you added yourself."
}
Write-Host "Review settings and permissions, then restart Claude Code."
