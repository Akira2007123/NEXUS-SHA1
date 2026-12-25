# Installs NEXUS into ~/.claude, keeping existing settings and instructions.
#
#   .\install\install.ps1                   install or update
#   .\install\install.ps1 -Overwrite        also replace agent and skill files that differ
#   .\install\install.ps1 -Restore FOLDER   go back to a backup made by this installer
#
# If a step fails or is interrupted, the changes made so far are rolled back.
# Keep this file ASCII: Windows PowerShell 5.1 misreads UTF-8 without a BOM.
param([switch]$Overwrite, [string]$Restore)
$ErrorActionPreference = "Stop"
$source = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "../global"))
$target = Join-Path $HOME ".claude"
$backup = Join-Path (Join-Path $target "nexus-backups") ((Get-Date -Format "yyyyMMdd-HHmmss") + "-$PID")
$manifestName = "nexus-backup.txt"
$beginMark = "<!-- NEXUS:BEGIN (managed by the NEXUS installer) -->"
$endMark = "<!-- NEXUS:END -->"
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Read-Text($path) { [IO.File]::ReadAllText($path, $utf8) }
function Read-Base64($path) { [Convert]::ToBase64String([IO.File]::ReadAllBytes($path)) }

# Follows symlinks, so a dotfiles link stays a link and its target is updated.
function Resolve-Link($path) {
  while ($true) {
    $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    if (-not $item -or $item.LinkType -ne "SymbolicLink") { return $path }
    $link = @($item.Target)[0]
    if (-not [IO.Path]::IsPathRooted($link)) { $link = Join-Path (Split-Path $path) $link }
    $path = $link
  }
}

# Replaces the file in one step, so it is never half written.
function Write-File($path, [byte[]]$bytes) {
  $path = Resolve-Link $path
  New-Item -ItemType Directory -Force -Path (Split-Path $path) | Out-Null
  $pending = "$path.nexus-$PID"
  try {
    [IO.File]::WriteAllBytes($pending, $bytes)
    if (Test-Path -LiteralPath $path) { [IO.File]::Replace($pending, $path, [NullString]::Value) }
    else { [IO.File]::Move($pending, $path) }
  } finally {
    if (Test-Path -LiteralPath $pending) { Remove-Item -LiteralPath $pending -Force }
  }
}

# Copies the current files, and records which ones do not exist yet. The manifest is
# written last, so a backup without one is incomplete.
function Save-Backup($files) {
  New-Item -ItemType Directory -Force -Path $backup | Out-Null
  $manifest = foreach ($file in $files) {
    $current = Join-Path $target $file
    if (Test-Path -LiteralPath $current) {
      $copy = Join-Path $backup $file
      New-Item -ItemType Directory -Force -Path (Split-Path $copy) | Out-Null
      [IO.File]::WriteAllBytes($copy, [IO.File]::ReadAllBytes($current))
      "kept $file"
    } else { "added $file" }
  }
  [IO.File]::WriteAllText((Join-Path $backup $manifestName), (@($manifest) -join "`n") + "`n", $utf8)
}

function Read-Manifest($folder) {
  foreach ($line in ((Read-Text (Join-Path $folder $manifestName)) -split "`r?`n")) {
    if (-not $line) { continue }
    if ($line -cnotmatch '^(kept|added) ((CLAUDE\.md|settings\.json)|(agents|skills|nexus)[\\/].+)$' -or $line.Contains("..")) {
      throw "Unexpected line in the backup list: $line"
    }
    [PSCustomObject]@{ Action = $Matches[1]; File = $Matches[2] }
  }
}

# Puts back saved files and removes files that did not exist then.
function Restore-Backup($folder) {
  foreach ($entry in @(Read-Manifest $folder)) {
    $path = Join-Path $target $entry.File
    if ($entry.Action -eq "kept") {
      $saved = Join-Path $folder $entry.File
      if (-not (Test-Path -LiteralPath $path) -or (Read-Base64 $saved) -cne (Read-Base64 $path)) {
        Write-File $path ([IO.File]::ReadAllBytes($saved))
      }
    } else {
      $path = Resolve-Link $path
      if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
    }
  }
}

# Runs the changes, and rolls back if they fail or are interrupted with Ctrl+C.
function Invoke-WithRollback([scriptblock]$changes) {
  $finished = $false
  try {
    & $changes
    $finished = $true
  } finally {
    if (-not $finished) {
      Write-Warning "The change did not finish. Rolling back."
      try {
        Restore-Backup $backup
        Write-Warning "Rolled back. Your files are as they were before."
      } catch {
        Write-Warning "Some files could not be rolled back: $_"
        Write-Warning "When the cause is fixed, run: .\install\install.ps1 -Restore `"$backup`""
      }
    }
  }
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
        throw "Cannot merge ${settingsPath}: $where must be a JSON object. Nothing was changed."
      }
      Merge-Settings $existing.Value $property.Value "$where."
    } elseif ($property.Value -is [Array]) {
      if ($existing.Value -isnot [Array]) {
        throw "Cannot merge ${settingsPath}: $where must be a JSON array. Nothing was changed."
      }
      $known = @($existing.Value | ForEach-Object { ConvertTo-Json -InputObject $_ -Depth 100 -Compress })
      $missing = @($property.Value | Where-Object {
        $known -cnotcontains (ConvertTo-Json -InputObject $_ -Depth 100 -Compress)
      })
      $existing.Value = @($existing.Value) + $missing
    }
  }
}

if ($Restore) {
  if (-not (Test-Path -LiteralPath (Join-Path $Restore $manifestName))) {
    throw "$Restore is not a complete NEXUS backup. Nothing was changed."
  }
  $folder = (Resolve-Path -LiteralPath $Restore).ProviderPath
  Save-Backup @(Read-Manifest $folder | ForEach-Object { $_.File })
  Write-Host "Backup of the current files: $backup"
  Invoke-WithRollback { Restore-Backup $folder }
  Write-Host "Restored $folder. Restart Claude Code."
  return
}

# 1. Prepare everything first, so a problem stops the install before any change.
$warnings = @()
$settingsPath = Join-Path $target "settings.json"
$settings = Read-Text (Join-Path $source "settings.json") | ConvertFrom-Json

# The checked-in hook uses sh. Run the PowerShell version of the check instead.
$shell = if ($PSVersionTable.PSEdition -eq "Core") { "pwsh" } else { "powershell.exe" }
$check = Join-Path (Join-Path $target "nexus") "check-agents.ps1"
$settings.hooks.PreToolUse[0].hooks = @([PSCustomObject]@{
  type = "command"
  command = $shell
  args = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $check)
})

if (Test-Path -LiteralPath $settingsPath) {
  $nexus = $settings
  $existingText = Read-Text $settingsPath
  if (-not $existingText.Trim()) { $existingText = "{}" }
  try { $settings = $existingText | ConvertFrom-Json }
  catch { throw "Cannot merge ${settingsPath}: it is not valid JSON. Nothing was changed." }
  if ($settings -isnot [Management.Automation.PSCustomObject]) {
    throw "Cannot merge ${settingsPath}: the top level must be a JSON object. Nothing was changed."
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
  Merge-Settings $settings $nexus ""
}
$settingsText = (ConvertTo-Json -InputObject $settings -Depth 100) + "`n"

$claudePath = Join-Path $target "CLAUDE.md"
$kept = ""
if (Test-Path -LiteralPath $claudePath) {
  # Drop the block from an earlier install and keep everything else.
  $inside = $false
  $damaged = $false
  $lines = foreach ($line in ((Read-Text $claudePath) -split "`r?`n")) {
    if ($line -ceq $beginMark) { if ($inside) { $damaged = $true }; $inside = $true }
    elseif ($line -ceq $endMark) { if (-not $inside) { $damaged = $true }; $inside = $false }
    elseif (-not $inside) { $line }
  }
  if ($inside -or $damaged) {
    throw "The NEXUS markers in $claudePath are damaged. Nothing was changed. Remove the NEXUS block by hand, then run this again."
  }
  $kept = (@($lines) -join "`n").TrimEnd("`n")
}
$nexusText = (Read-Text (Join-Path $source "CLAUDE.md")).TrimEnd()
$claudeText = "$beginMark`n$nexusText`n$endMark`n"
if ($kept) { $claudeText = "$kept`n`n$claudeText" }

$files = foreach ($folder in "agents", "skills", "nexus") {
  Get-ChildItem -LiteralPath (Join-Path $source $folder) -Recurse -File |
    ForEach-Object { $_.FullName.Substring($source.Length + 1) }
}

$conflicts = @(foreach ($file in $files) {
  $destination = Join-Path $target $file
  if ((Test-Path -LiteralPath $destination) -and
      ((Read-Base64 $destination) -cne (Read-Base64 (Join-Path $source $file)))) { $destination }
})
if ($conflicts.Count -gt 0 -and -not $Overwrite) {
  throw ("These files already exist and differ from the NEXUS versions:`n  " + ($conflicts -join "`n  ") +
    "`nNothing was changed. To back them up and replace them, run: .\install\install.ps1 -Overwrite")
}

# 2. Back up every file that is about to change.
Save-Backup (@("CLAUDE.md", "settings.json") + $files)
Write-Host "Backup of every file that will change: $backup"

# 3. Install.
Invoke-WithRollback {
  foreach ($file in $files) {
    Write-File (Join-Path $target $file) ([IO.File]::ReadAllBytes((Join-Path $source $file)))
  }
  Write-File $claudePath ($utf8.GetBytes($claudeText))
  Write-File $settingsPath ($utf8.GetBytes($settingsText))
}

Write-Host "NEXUS installed in $target. Your existing settings and CLAUDE.md text were kept."
Write-Host "To undo this install: .\install\install.ps1 -Restore `"$backup`""
foreach ($warning in $warnings) { Write-Warning $warning }
if ($kept -match "(?m)^# NEXUS Core .* Universal Engineering Protocol") {
  Write-Warning "CLAUDE.md also contains an older copy of NEXUS. Remove the text above the NEXUS:BEGIN marker, keeping anything you added yourself."
}
Write-Host "Review settings and permissions, then restart Claude Code."
