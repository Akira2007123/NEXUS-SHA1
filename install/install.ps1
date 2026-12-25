$ErrorActionPreference = "Stop"
$source = Join-Path $PSScriptRoot "..\global"
$target = Join-Path $HOME ".claude"
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$backup = Join-Path $target ("nexus-backups\" + $stamp)

New-Item -ItemType Directory -Force -Path $target | Out-Null
New-Item -ItemType Directory -Force -Path $backup | Out-Null

$items = @(
  @{ From = "CLAUDE.md"; To = "CLAUDE.md" },
  @{ From = "settings.json"; To = "settings.json" },
  @{ From = "agents"; To = "agents" },
  @{ From = "skills"; To = "skills" }
)

foreach ($item in $items) {
  $src = Join-Path $source $item.From
  $dst = Join-Path $target $item.To
  if (Test-Path $dst) {
    $backupDst = Join-Path $backup $item.To
    New-Item -ItemType Directory -Force -Path (Split-Path $backupDst) | Out-Null
    Copy-Item -Recurse -Force $dst $backupDst
  }
  if (Test-Path $src -PathType Container) {
    New-Item -ItemType Directory -Force -Path $dst | Out-Null
    Copy-Item -Recurse -Force (Join-Path $src "*") $dst
  } else {
    Copy-Item -Force $src $dst
  }
}
Write-Host "NEXUS global files installed in $target"
Write-Host "Existing colliding files backed up to $backup"
Write-Host "Review settings and permissions, then restart Claude Code."
