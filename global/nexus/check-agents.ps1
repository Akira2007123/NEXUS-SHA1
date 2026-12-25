# Claude Code PreToolUse hook. Asks the user before a NEXUS specialist runs when the
# current project could replace it: project agents win over ~/.claude/agents.
# Agent files that cannot be read with certainty also cause a prompt.
# Keep this file ASCII: Windows PowerShell 5.1 misreads UTF-8 without a BOM.
$ErrorActionPreference = "Stop"
$specialists = "repo-explorer", "architecture-planner", "software-developer", "test-engineer", "code-reviewer", "security-auditor"

function Write-Ask($reason) {
  $decision = @{ hookEventName = "PreToolUse"; permissionDecision = "ask"; permissionDecisionReason = "NEXUS: $reason" }
  ConvertTo-Json -Compress -InputObject @{ hookSpecificOutput = $decision }
}

# "other": a different agent, or not an agent. "same": the same name. "unsure": cannot tell.
function Get-AgentMatch($path, $want) {
  $lines = [IO.File]::ReadAllText($path) -split "`r?`n"
  $i = 0
  while ($i -lt $lines.Count -and $lines[$i] -match '^[ \t]*$') { $i++ }
  if ($i -ge $lines.Count -or $lines[$i] -notmatch '^---[ \t]*$') { return "other" }
  $names = 0; $unsure = $false; $closed = $false
  for ($i++; $i -lt $lines.Count; $i++) {
    $line = $lines[$i]
    if ($line -match '^---[ \t]*$') { $closed = $true; break }
    if ($line -cmatch '^name[ \t]*:[ \t]*(.*?)[ \t]*$') {
      $names++
      $value = $Matches[1]
      if ($value -match '^"(.*)"$' -or $value -match "^'(.*)'$") { $value = $Matches[1] }
      if ($value -eq $want) { return "same" }
      if ($value -notmatch '^[A-Za-z0-9_.-]+$') { $unsure = $true }
    }
    elseif ($line -notmatch '^([ \t]|#|- |[A-Za-z][A-Za-z0-9_-]*[ \t]*:|$)') { $unsure = $true }
  }
  if ($unsure -or -not $closed -or $names -ne 1) { return "unsure" }
  return "other"
}

try {
  $call = [Console]::In.ReadToEnd() | ConvertFrom-Json
  $name = [string]$call.tool_input.subagent_type
  if ($specialists -cnotcontains $name) { exit 0 }
  $own = [IO.Path]::GetFullPath((Join-Path (Join-Path $HOME ".claude") "agents"))
  $unsure = $false
  foreach ($start in @((Get-Location).ProviderPath, $env:CLAUDE_PROJECT_DIR)) {
    if (-not $start) { continue }
    for ($dir = [IO.DirectoryInfo]$start; $dir; $dir = $dir.Parent) {
      $agents = Join-Path (Join-Path $dir.FullName ".claude") "agents"
      if ($agents -eq $own -or -not (Test-Path -LiteralPath $agents)) { continue }
      foreach ($file in Get-ChildItem -LiteralPath $agents -Recurse -Force) {
        if ($file.PSIsContainer) {
          # Linked folders are not searched, so what they hold is unknown.
          if ($file.LinkType) { $unsure = $true }
          continue
        }
        if ($file.Extension -ne ".md") { continue }
        $match = Get-AgentMatch $file.FullName $name
        if ($match -eq "same") {
          Write-Ask "this project defines its own $name agent, which would run instead of the NEXUS one. Approve only if you trust it."
          exit 0
        }
        if ($match -eq "unsure") { $unsure = $true }
      }
    }
  }
  if ($unsure) {
    Write-Ask "this project has an agent file whose name could not be checked, so it may replace the NEXUS $name agent. Approve only if you trust it."
  }
} catch {
  Write-Ask "the project agent check failed, so a NEXUS agent may have been replaced. Approve only if you trust this project."
}
exit 0
