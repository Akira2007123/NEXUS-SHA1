
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$Hook = Join-Path $Root "global/nexus/check-agents.ps1"
$Temp = Join-Path ([IO.Path]::GetTempPath()) ("nexus-agent-test-" + [guid]::NewGuid())

$Passed = 0
$Failed = 0

function Assert-Equal($Expected, $Actual, $Name) {
    if ($Expected -eq $Actual) {
        Write-Host "PASS: $Name" -ForegroundColor Green
        $script:Passed++
    }
    else {
        Write-Host "FAIL: $Name (expected '$Expected', got '$Actual')" -ForegroundColor Red
        $script:Failed++
    }
}

function Invoke-Hook($Agent, $ProjectAgents, $InputText = $null) {
    $Project = Join-Path $Temp "project"
    $Claude = Join-Path $Project ".claude"
    $Agents = Join-Path $Claude "agents"

    New-Item -ItemType Directory -Path $Project -Force | Out-Null

    if (Test-Path $Claude) {
        Remove-Item $Claude -Recurse -Force
    }

    if ($ProjectAgents) {
        New-Item -ItemType Directory -Path $Agents -Force | Out-Null

        foreach ($entry in $ProjectAgents.GetEnumerator()) {
            Set-Content -LiteralPath (Join-Path $Agents $entry.Key) -Value $entry.Value
        }
    }

    $payload = if ($null -ne $InputText) {
        $InputText
    }
    else {
        @{ tool_input = @{ subagent_type = $Agent } } |
            ConvertTo-Json -Compress -Depth 5
    }

    $oldLocation = Get-Location
    $oldProjectDir = $env:CLAUDE_PROJECT_DIR

    try {
        Set-Location $Project
        $env:CLAUDE_PROJECT_DIR = $null

        $PowerShellExe = if ($PSVersionTable.PSEdition -eq "Desktop") {
            "powershell.exe"
        } else {
            "pwsh"
        }

        $output = $payload | & $PowerShellExe -NoProfile -File $Hook 2>&1
        $text = ($output | Out-String).Trim()

        if (-not $text) {
            return "run"
        }

        try {
            $json = $text | ConvertFrom-Json -ErrorAction Stop

            if ($json.hookSpecificOutput.permissionDecision -eq "ask") {
                return "ask"
            }

            return "run"
        }
        catch {
            return "invalid"
        }
    }
    finally {
        Set-Location $oldLocation
        $env:CLAUDE_PROJECT_DIR = $oldProjectDir
    }
}

try {
    if (-not (Test-Path $Hook)) {
        throw "Hook not found: $Hook"
    }

    New-Item -ItemType Directory -Path $Temp -Force | Out-Null

    Write-Host "Running NEXUS Windows agent hook tests..."
    Write-Host ""

    Assert-Equal "run" (Invoke-Hook "repo-explorer" $null) "No project agents"
    Assert-Equal "run" (Invoke-Hook "general-purpose" $null) "General-purpose agent"

    $other = @{
        "other.md" = "---`nname: unrelated-agent`n---`nOther agent"
    }

    Assert-Equal "run" (Invoke-Hook "repo-explorer" $other) "Unrelated project agent"

    $same = @{
        "same.md" = "---`nname: repo-explorer`n---`nProject override"
    }

    Assert-Equal "ask" (Invoke-Hook "repo-explorer" $same) "Same-name project specialist"

    $uncertain = @{
        "uncertain.md" = "---`nname: invalid name with spaces`n---`nUnknown agent"
    }

    Assert-Equal "ask" (Invoke-Hook "repo-explorer" $uncertain) "Uncertain agent name"

    Assert-Equal "ask" (Invoke-Hook "repo-explorer" $null "{ invalid json") "Invalid JSON input"

    Write-Host ""
    Write-Host "Results: $Passed passed, $Failed failed"

    if ($Failed -gt 0) {
        exit 1
    }

    exit 0
}
finally {
    if (Test-Path $Temp) {
        Remove-Item $Temp -Recurse -Force
    }
}
