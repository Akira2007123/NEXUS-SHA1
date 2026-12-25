# Installs NEXUS into ~/.claude, keeping existing settings and instructions.
# Stops if an agent or skill file would be replaced, unless -Overwrite is given.
# Keep this file ASCII: Windows PowerShell 5.1 misreads UTF-8 without a BOM.
param([switch]$Overwrite)
$ErrorActionPreference = "Stop"
$source = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "../global"))
$target = Join-Path $HOME ".claude"
$backup = Join-Path (Join-Path $target "nexus-backups") ((Get-Date -Format "yyyyMMdd-HHmmss") + "-$PID")
$beginMark = "<!-- NEXUS:BEGIN (managed by the NEXUS installer) -->"
$endMark = "<!-- NEXUS:END -->"
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Read-Text($path) { [IO.File]::ReadAllText($path, $utf8) }
function Read-Base64($path) { [Convert]::ToBase64String([IO.File]::ReadAllBytes($path)) }
function Write-Text($path, $text) { [IO.File]::WriteAllText($path, $text, $utf8) }

# 1. Prepare everything first, so a problem stops the install before any change.
$settingsPath = Join-Path $target "settings.json"
$settingsText = Read-Text (Join-Path $source "settings.json")
if (Test-Path -LiteralPath $settingsPath) {
  $nexus = $settingsText | ConvertFrom-Json
  $existingText = Read-Text $settingsPath
  if (-not $existingText.Trim()) { $existingText = "{}" }
  try { $settings = $existingText | ConvertFrom-Json }
  catch { throw "Cannot merge ${settingsPath}: it is not valid JSON. Nothing was changed." }
  if ($settings -isnot [Management.Automation.PSCustomObject]) {
    throw "Cannot merge ${settingsPath}: the top level must be a JSON object. Nothing was changed."
  }
  if (-not $settings.PSObject.Properties["permissions"]) {
    $settings | Add-Member -NotePropertyName permissions -NotePropertyValue ([PSCustomObject]@{})
  }
  if ($settings.permissions -isnot [Management.Automation.PSCustomObject]) {
    throw "Cannot merge ${settingsPath}: permissions must be a JSON object. Nothing was changed."
  }
  foreach ($kind in $nexus.permissions.PSObject.Properties) {
    $current = @()
    if ($settings.permissions.PSObject.Properties[$kind.Name]) {
      if ($settings.permissions.($kind.Name) -isnot [Array]) {
        throw "Cannot merge ${settingsPath}: permissions.$($kind.Name) must be a JSON array. Nothing was changed."
      }
      $current = @($settings.permissions.($kind.Name))
    }
    $missing = @($kind.Value | Where-Object { $current -cnotcontains $_ })
    $settings.permissions | Add-Member -Force -NotePropertyName $kind.Name -NotePropertyValue @($current + $missing)
  }
  $settingsText = (ConvertTo-Json -InputObject $settings -Depth 100) + "`n"
}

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

$files = foreach ($folder in "agents", "skills") {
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
New-Item -ItemType Directory -Force -Path $backup | Out-Null
foreach ($file in @("CLAUDE.md", "settings.json") + $files) {
  $current = Join-Path $target $file
  if (Test-Path -LiteralPath $current) {
    $copy = Join-Path $backup $file
    New-Item -ItemType Directory -Force -Path (Split-Path $copy) | Out-Null
    [IO.File]::WriteAllBytes($copy, [IO.File]::ReadAllBytes($current))
  }
}

# 3. Install.
foreach ($file in $files) {
  $destination = Join-Path $target $file
  New-Item -ItemType Directory -Force -Path (Split-Path $destination) | Out-Null
  [IO.File]::WriteAllBytes($destination, [IO.File]::ReadAllBytes((Join-Path $source $file)))
}
Write-Text $claudePath $claudeText
Write-Text $settingsPath $settingsText

Write-Host "NEXUS installed in $target. Your existing settings and CLAUDE.md text were kept."
Write-Host "Backup of every changed file: $backup"
if ($kept -match "(?m)^# NEXUS Core .* Universal Engineering Protocol") {
  Write-Warning "CLAUDE.md also contains an older copy of NEXUS. Remove the text above the NEXUS:BEGIN marker, keeping anything you added yourself."
}
Write-Host "Review settings and permissions, then restart Claude Code."
