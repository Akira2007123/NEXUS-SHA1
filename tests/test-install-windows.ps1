
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$Installer = Join-Path $Root "install\install.ps1"
$Temp = Join-Path ([IO.Path]::GetTempPath()) ("nexus-install-test-" + [guid]::NewGuid())
$HomeDir = Join-Path $Temp "home"
$OriginalHome = $env:HOME
$OriginalUserProfile = $env:USERPROFILE

$Passed = 0
$Failed = 0

function Assert-True($Condition, $Name) {
    if ($Condition) {
        Write-Host "PASS: $Name" -ForegroundColor Green
        $script:Passed++
    }
    else {
        Write-Host "FAIL: $Name" -ForegroundColor Red
        $script:Failed++
    }
}


function Invoke-Installer([string[]]$Arguments = @()) {
    $env:HOME = $HomeDir
    $env:USERPROFILE = $HomeDir

    $PowerShellExe = if ($PSVersionTable.PSEdition -eq "Desktop") {
        "powershell.exe"
    } else {
        "pwsh"
    }

    $previousPreference = $ErrorActionPreference

    try {
        $ErrorActionPreference = "Continue"

        $output = & $PowerShellExe `
            -NoProfile `
            -File $Installer `
            @Arguments 2>&1 |
            ForEach-Object { $_.ToString() }

        $code = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previousPreference
    }

    return [PSCustomObject]@{
        ExitCode = $code
        Output = ($output | Out-String)
    }
}


try {
    New-Item -ItemType Directory -Path $HomeDir -Force | Out-Null
    $Target = Join-Path $HomeDir ".claude"
    New-Item -ItemType Directory -Path $Target -Force | Out-Null

# Existing user settings
$userSettings = @{
    permissions = @{
        allow = @("Bash(git status *)")
        deny = @("Bash(rm -rf *)")
    }
    customUserValue = "preserve-me"
}

$userSettings |
    ConvertTo-Json -Depth 20 |
    Set-Content (Join-Path $Target "settings.json") -Encoding UTF8

# Existing user instructions
"user-owned instructions - preserve this text" |
    Set-Content (Join-Path $Target "CLAUDE.md") -Encoding UTF8

    $env:HOME = $HomeDir
    $env:USERPROFILE = $HomeDir


    $Target = Join-Path $HomeDir ".claude"

    Write-Host "NEXUS Windows installer smoke tests"
    Write-Host "Temporary HOME: $HomeDir"
    Write-Host ""

    # Fresh installation
    $install = Invoke-Installer

    Assert-True ($install.ExitCode -eq 0) "Fresh installation exits successfully"
    Assert-True (Test-Path (Join-Path $Target "CLAUDE.md")) "CLAUDE.md installed"
    Assert-True (Test-Path (Join-Path $Target "settings.json")) "settings.json installed"
    Assert-True (Test-Path (Join-Path $Target "nexus\check-agents.ps1")) "PowerShell agent hook installed"

# User settings preservation
$installedSettings = Get-Content (Join-Path $Target "settings.json") -Raw |
    ConvertFrom-Json

Assert-True (
    $installedSettings.customUserValue -eq "preserve-me"
) "Custom user setting preserved"

Assert-True (
    $installedSettings.permissions.allow -contains "Bash(git status *)"
) "Existing allow permission preserved"

Assert-True (
    $installedSettings.permissions.deny -contains "Bash(rm -rf *)"
) "Existing deny permission preserved"

# NEXUS hook configuration
$hook = $installedSettings.hooks.PreToolUse[0].hooks[0]

$expectedHookCommand = if (
    $PSVersionTable.PSEdition -eq "Desktop"
) {
    "powershell.exe"
} else {
    "pwsh"
}

Assert-True (
    $hook.type -eq "command" -and
    $hook.command -eq $expectedHookCommand
) "NEXUS hook configured for PowerShell"

Assert-True (
    $hook.args -contains "-File"
) "NEXUS hook script argument configured"
# Overwrite and restore tests
$agentName = "architecture-planner.md"
$installedAgent = Join-Path $Target "agents\$agentName"
$sourceAgent = Join-Path $Root "global\agents\$agentName"

# Simulate user modification
$userAgentContent = "USER-OWNED CONTENT - must be restorable"

Set-Content -Path $installedAgent `
    -Value $userAgentContent `
    -Encoding UTF8

# Installer must refuse overwrite without -Overwrite
$withoutOverwrite = Invoke-Installer

$afterRefusal = Get-Content $installedAgent -Raw

Assert-True (
    $withoutOverwrite.ExitCode -ne 0
) "Overwrite without permission is rejected"

Assert-True (
    $afterRefusal.Trim() -eq $userAgentContent
) "User agent content remains unchanged after rejection"

# Record existing backups
$backupRoot = Join-Path $Target "nexus-backups"

$previousBackups = @(
    Get-ChildItem $backupRoot -Directory -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty FullName
)

# Explicit overwrite
$overwrite = Invoke-Installer -Arguments @("-Overwrite")

Assert-True (
    $overwrite.ExitCode -eq 0
) "Explicit overwrite succeeds"

$expectedAgent = Get-Content $sourceAgent -Raw
$actualAgent = Get-Content $installedAgent -Raw

Assert-True (
    $actualAgent -eq $expectedAgent
) "Overwritten agent matches repository source"

# Find the backup created by overwrite
$overwriteBackup = Get-ChildItem $backupRoot -Directory |
    Where-Object { $_.FullName -notin $previousBackups } |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1

Assert-True (
    $null -ne $overwriteBackup
) "Overwrite creates a backup"

if ($null -ne $overwriteBackup) {
    $restore = Invoke-Installer -Arguments @(
        "-Restore",
        $overwriteBackup.FullName
    )

    Assert-True (
        $restore.ExitCode -eq 0
    ) "Restore command succeeds"

    $restoredAgent = Get-Content $installedAgent -Raw

    Assert-True (
        $restoredAgent.Trim() -eq $userAgentContent
    ) "Restore recovers previous user agent content"
}

# User instructions preservation
$claudeText = Get-Content (Join-Path $Target "CLAUDE.md") -Raw

Assert-True (
    $claudeText.Contains("user-owned instructions - preserve this text")
) "Existing CLAUDE.md content preserved"


            # Verify overwrite backup manifest
    Assert-True (
        $null -ne $overwriteBackup
    ) "Backup directory created"

    if ($null -ne $overwriteBackup) {
        $manifest = Join-Path $overwriteBackup.FullName "nexus-backup.txt"

        Assert-True (
            Test-Path $manifest
        ) "Overwrite backup manifest exists"

        if (Test-Path $manifest) {
            $manifestText = Get-Content $manifest -Raw

            Assert-True (
                $manifestText.StartsWith("NEXUS-BACKUP 2")
            ) "Backup manifest version is valid"

            Assert-True (
                $manifestText.TrimEnd().EndsWith("END")
            ) "Backup manifest is complete"
        }
        }

    Write-Host ""
    Write-Host "Results: $Passed passed, $Failed failed"

    if ($Failed -gt 0) {
        exit 1
    }

    exit 0
}
finally {
    if ($null -eq $OriginalHome) {
        Remove-Item Env:HOME -ErrorAction SilentlyContinue
    }
    else {
        $env:HOME = $OriginalHome
    }

    if ($null -eq $OriginalUserProfile) {
        Remove-Item Env:USERPROFILE -ErrorAction SilentlyContinue
    }
    else {
        $env:USERPROFILE = $OriginalUserProfile
    }

    if (Test-Path $Temp) {
        Remove-Item $Temp -Recurse -Force
    }
}
