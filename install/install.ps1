# Installs NEXUS into ~/.claude, keeping existing settings and instructions.
#
#   .\install\install.ps1                   install or update
#   .\install\install.ps1 -Overwrite        also replace NEXUS files that differ
#   .\install\install.ps1 -Restore FOLDER   go back to a backup made by this installer
#
# Everything is prepared and backed up before the first change. If a step fails or you
# press Ctrl+C, the changes made so far are rolled back.
# Windows only. On macOS and Linux, use install/install.sh.
# Exit codes: 0 completed, 130 cancelled with Ctrl+C and nothing changed, 1 failed.
# Keep this file ASCII: Windows PowerShell 5.1 misreads UTF-8 without a BOM.
[CmdletBinding(PositionalBinding = $false)]
param([switch]$Overwrite, [string]$Restore)
$ErrorActionPreference = "Stop"
# On macOS and Linux, PowerShell cannot copy a file's extra access rules, group and owner.
# Files that were private could then be read by other accounts.
if ($PSVersionTable.PSEdition -eq "Core" -and -not $IsWindows) {
  throw "This installer is only for Windows. Nothing was changed. On macOS and Linux, run: bash install/install.sh"
}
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
$posixModes = $PSVersionTable.PSEdition -eq "Core" -and -not $IsWindows -and
  @([IO.File].GetMethods().Name) -contains "GetUnixFileMode"

# How far the run got: unchanged, changing, then completed, rolled back or incomplete.
# "completed" is set in one step after the last change. From then on the run is a success,
# even if Ctrl+C arrives.
$state = "unchanged"
$cancelled = $false
# What to say once the run is completed.
$messages = New-Object "System.Collections.Generic.List[string]"

# While the installer runs, Ctrl+C arrives as a key press, so it can only stop the
# installer at a safe point. Without a console, Ctrl+C ends the script and rollback runs.
$held = $false
$previous = $false
function Test-CtrlC {
  while ($held -and [Console]::KeyAvailable) {
    if ([int][Console]::ReadKey($true).KeyChar -eq 3) { return $true }
  }
  $false
}
function Stop-IfCancelled {
  if (Test-CtrlC) {
    $script:cancelled = $true
    throw "Cancelled with Ctrl+C."
  }
}

# Windows access rules, as SDDL text. macOS and Linux use file modes instead.
$core = $PSVersionTable.PSEdition -eq "Core"
$windowsAccess = -not $core -or $IsWindows
if ($windowsAccess) { $security = New-Object System.Security.AccessControl.FileSecurity }

function Get-Access($path) {
  if ($core) { $found = [IO.FileSystemAclExtensions]::GetAccessControl([IO.FileInfo]$path, "Access") }
  else { $found = [IO.File]::GetAccessControl($path, "Access") }
  $found.GetSecurityDescriptorSddlForm("Access")
}

# The rules that apply, whether they were set on the file or inherited from its folder.
function Get-Rules($access) { $access -replace '^D:[A-Z]*', '' -replace ';ID;', ';;' }

function Test-SameRules($a, $b) { (Get-Rules $a) -ceq (Get-Rules $b) }

# True if $a allows nothing that $b does not allow.
function Test-NoWider($a, $b) {
  $rulesA = (Get-Rules $a).Split(")")
  $rulesB = (Get-Rules $b).Split(")")
  foreach ($rule in $rulesA) { if ($rule -cnotmatch '^\(X?D;' -and $rulesB -cnotcontains $rule) { return $false } }
  foreach ($rule in $rulesB) { if ($rule -cmatch '^\(X?D;' -and $rulesA -cnotcontains $rule) { return $false } }
  $true
}

# Gives a file the access in $access, and checks it.
function Set-Access($path, $access) {
  # Inherited rules can differ in another folder. Then the second try sets them directly.
  foreach ($try in $access, "D:P$(Get-Rules $access)") {
    $security.SetSecurityDescriptorSddlForm($try, "Access")
    if ($core) { [IO.FileSystemAclExtensions]::SetAccessControl([IO.FileInfo]$path, $security) }
    else { [IO.File]::SetAccessControl($path, $security) }
    if (Test-SameRules (Get-Access $path) $access) { return }
  }
  throw "$path cannot be given the access it needs."
}

# Creates an empty file with the access in $access. Content is added only after this, so
# accounts that cannot read the original can never read the copy.
function New-EmptyFile($path, $access) {
  [IO.File]::WriteAllBytes($path, [byte[]]@())
  $now = Get-Access $path
  if ($now.StartsWith("D:P") -ne $access.StartsWith("D:P") -or -not (Test-SameRules $now $access)) {
    Set-Access $path $access
  }
}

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
# exist. After holds the new bytes, or null to remove it. Saved is the backup copy that a
# restore takes the content from. Access and NewAccess are the Windows access rules now and
# after the change, or null for a new file, which inherits them.
function New-Change($file) {
  $path = Resolve-Link (Join-Path $target $file)
  if ([IO.Directory]::Exists($path)) { throw "$path is not a regular file. Nothing was changed." }
  $before = $null
  $access = $null
  if ([IO.File]::Exists($path)) {
    $before = [IO.File]::ReadAllBytes($path)
    if ($windowsAccess) { $access = Get-Access $path }
  }
  [PSCustomObject]@{
    File = $file; Path = $path; Temp = "$path.nexus-$PID"
    Before = $before; After = $null; Saved = $null; Touched = $false
    Access = $access; NewAccess = $access
  }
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
    Stop-IfCancelled
    if ($null -eq $change.Before) {
      $list += "added - $($change.File)"
      continue
    }
    $copy = Join-Path $backup $change.File
    New-Item -ItemType Directory -Force -Path (Split-Path $copy) | Out-Null
    if ($windowsAccess) { New-EmptyFile $copy $change.Access }
    # Copying first keeps the file's permissions on macOS and Linux.
    [IO.File]::Copy($change.Path, $copy, $windowsAccess)
    [IO.File]::WriteAllBytes($copy, $change.Before)
    if (-not (Test-Same ([IO.File]::ReadAllBytes($copy)) $change.Before) -or
        ($windowsAccess -and -not (Test-SameRules (Get-Access $copy) $change.Access))) {
      throw "$($change.File) could not be backed up correctly. Nothing was changed."
    }
    $list += "kept $(Get-Hash $change.Before) $($change.File)"
  }
  $list += "END"
  $listPath = Join-Path $backup $manifestName
  try {
    [IO.File]::WriteAllText("$listPath.partial", ($list -join "`n") + "`n", $utf8)
    [IO.File]::Move("$listPath.partial", $listPath)
  } finally {
    if ([IO.File]::Exists("$listPath.partial")) { [IO.File]::Delete("$listPath.partial") }
  }
  Write-Host "Backup of every file that will change: $backup"
}

# Puts back every file that was touched. It can run again if Ctrl+C ended it early.
#
# This runs in a finally block, where PowerShell can stop early if anything writes output.
# So it calls only methods and functions that return nothing or whose result is stored.
function Undo-Changes($changes) {
  $failed = $false
  if ($state -cne "unchanged") { [Console]::Error.WriteLine("The change did not finish. Rolling back.") }
  foreach ($change in $changes) {
    # Check the file, put it back if it differs, then check it again. Keep going after
    # an error, so one locked file does not stop the others.
    $restored = -not $change.Touched
    try {
      for ($pass = 1; $pass -le 2 -and -not $restored; $pass++) {
        $exists = [IO.File]::Exists($change.Path)
        $restored = $exists -eq ($null -ne $change.Before)
        if ($restored -and $exists) {
          $restored = Test-Same ([IO.File]::ReadAllBytes($change.Path)) $change.Before
          if ($restored -and $windowsAccess) { $restored = Test-SameRules (Get-Access $change.Path) $change.Access }
        }
        if ($pass -eq 1 -and -not $restored) {
          if ($null -eq $change.Before) {
            [IO.File]::Delete($change.Path)
          } else {
            if ($windowsAccess) { New-EmptyFile $change.Temp $change.Access }
            [IO.File]::Copy([IO.Path]::Combine($backup, $change.File), $change.Temp, $true)
            [IO.File]::WriteAllBytes($change.Temp, $change.Before)
            if ($exists) { [IO.File]::Replace($change.Temp, $change.Path, [NullString]::Value) }
            else { [IO.File]::Move($change.Temp, $change.Path) }
            if ($windowsAccess -and -not (Test-SameRules (Get-Access $change.Path) $change.Access)) {
              Set-Access $change.Path $change.Access
            }
          }
        }
      }
    } catch {
      $restored = $false
    }
    if (-not $restored) {
      $failed = $true
      [Console]::Error.WriteLine("Not rolled back: " + $change.Path)
    }
    try {
      if ([IO.File]::Exists($change.Temp)) {
        # Windows refuses to delete a read-only file.
        [IO.File]::SetAttributes($change.Temp, [IO.FileAttributes]::Normal)
        [IO.File]::Delete($change.Temp)
      }
    } catch {
      [Console]::Error.WriteLine("Delete this temporary file by hand: " + $change.Temp)
    }
  }
  if ($failed) {
    [Console]::Error.WriteLine("Some files could not be rolled back. When the cause is fixed, run: .\install\install.ps1 -Restore `"" + $backup + "`"")
    $script:state = "incomplete"
  } elseif ($state -cne "unchanged") {
    [Console]::Error.WriteLine("Rolled back. Your files are as they were before.")
    $script:state = "rolled back"
  }
}

# Makes the changes, and rolls them back if one fails.
function Invoke-Changes($changes) {
  $undone = $false
  try {
    try {
      # Write every new version beside its target first. A read-only folder or a full disk
      # then stops the installer before any file has changed.
      foreach ($change in $changes) {
        Stop-IfCancelled
        if ($null -eq $change.After) { continue }
        $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($change.Path))
        if ($change.NewAccess) { New-EmptyFile $change.Temp $change.NewAccess }
        # Copying first keeps the file's permissions on macOS and Linux.
        $exists = [IO.File]::Exists($change.Path)
        if ($exists) { [IO.File]::Copy($change.Path, $change.Temp, $true) }
        elseif ($change.Saved) { [IO.File]::Copy($change.Saved, $change.Temp, $true) }
        if ($change.Saved -and $posixModes) {
          # A restore never gives more access than the backup or the current file has.
          $mode = [IO.File]::GetUnixFileMode($change.Saved)
          if ($exists) { $mode = $mode -band [IO.File]::GetUnixFileMode($change.Path) }
          [IO.File]::SetUnixFileMode($change.Temp, $mode)
        }
        [IO.File]::WriteAllBytes($change.Temp, $change.After)
      }
      foreach ($change in $changes) {
        Stop-IfCancelled
        $exists = [IO.File]::Exists($change.Path)
        $now = $null
        if ($exists) { $now = [IO.File]::ReadAllBytes($change.Path) }
        if (-not (Test-Same $now $change.Before)) {
          throw "$($change.Path) was changed by another program. Close Claude Code and try again."
        }
        $script:state = "changing"
        $change.Touched = $true
        if ($null -eq $change.After) {
          [IO.File]::Delete($change.Path)
          continue
        }
        if ($exists) {
          # Replacing a file keeps the access of the replaced one, so set that first.
          if ($change.NewAccess -cne $change.Access) { Set-Access $change.Path $change.NewAccess }
          [IO.File]::Replace($change.Temp, $change.Path, [NullString]::Value)
        } else {
          [IO.File]::Move($change.Temp, $change.Path)
        }
        if ($change.NewAccess -and -not (Test-SameRules (Get-Access $change.Path) $change.NewAccess)) {
          # Without administrator rights, replacing a file can add a rule for its old owner.
          Set-Access $change.Path $change.NewAccess
        }
      }
      Stop-IfCancelled
      $script:state = "completed"
    } finally {
      if ($state -cne "completed") { Undo-Changes $changes }
      $undone = $true
    }
  } finally {
    # Ctrl+C can end the block above, but only once. Then this does the whole rollback.
    if (-not $undone -and $state -cne "completed") { Undo-Changes $changes }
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
      $change.Saved = $saved
      if ($windowsAccess) {
        # A restore brings back the original access, unless the file now allows less.
        $savedAccess = Get-Access $saved
        if ($null -eq $change.Before -or -not (Test-NoWider $change.Access $savedAccess)) {
          $change.NewAccess = $savedAccess
        }
      }
    } elseif ($action -cne "added") { throw $bad }
    if (-not (Test-Same $change.Before $change.After) -or $change.NewAccess -cne $change.Access) { $change }
  }
}

function Restore-Backup {
  if (-not (Test-Path -LiteralPath $Restore -PathType Container)) {
    throw "$Restore is not a folder. Nothing was changed."
  }
  $folder = (Resolve-Path -LiteralPath $Restore).ProviderPath
  $changes = @(Read-Backup $folder)
  if ($changes.Count -eq 0) {
    $messages.Add("Your files already match this backup. Nothing was changed.")
    $script:state = "completed"
    return
  }
  $messages.Add("Restored $folder. Restart Claude Code.")
  $messages.Add("To undo this restore: .\install\install.ps1 -Restore `"$backup`"")
  Save-Backup $changes
  Invoke-Changes $changes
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

# PowerShell keeps only one value when an object repeats a name, so stop instead. The text
# must be valid JSON, where a string followed by a colon is always a name.
function Assert-UniqueNames($text) {
  $objects = New-Object System.Collections.Stack
  foreach ($match in [regex]::Matches($text, '("(?:\\.|[^"\\])*")(\s*:)?|[{}]')) {
    if ($match.Value -ceq "{") {
      $objects.Push((New-Object "System.Collections.Generic.HashSet[string]" ([StringComparer]::OrdinalIgnoreCase)))
    } elseif ($match.Value -ceq "}") {
      $null = $objects.Pop()
    } elseif ($match.Groups[2].Success) {
      $name = ConvertFrom-Json $match.Groups[1].Value
      if (-not $objects.Peek().Add($name)) {
        throw "Cannot merge settings.json: it repeats the name `"$name`" in the same object (ignoring upper and lower case), and merging would lose a value. Nothing was changed."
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

function Install-Nexus {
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
    # PowerShell also accepts some text that is not JSON, such as names without quotes.
    if ($withoutStrings -cnotmatch '\A(?>[\s{}\[\],:"]|true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)*\z') {
      throw "Cannot merge settings.json: it is not valid JSON. Nothing was changed."
    }
    Assert-UniqueNames $existingText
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
    $kept = $keptText.ToString()
    if (-not $kept.Trim($newlines)) { $kept = "" }
    $kept = $kept -replace '(\r?\n)(?:\r?\n)*\z', '$1'
  }
  $eol = if ($kept.Contains("`r`n")) { "`r`n" } else { "`n" }
  $nexusText = $utf8.GetString([IO.File]::ReadAllBytes((Join-Path $source "CLAUDE.md"))).TrimEnd()
  $claudeText = ("$beginMark`n$nexusText`n$endMark`n" -replace "`r?`n", $eol)
  if ($kept) {
    if (-not $kept.EndsWith("`n", [StringComparison]::Ordinal)) { $kept += $eol }
    $claudeText = $kept + $eol + $claudeText
  }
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
    $messages.Add("NEXUS installed in $target. Your existing settings and CLAUDE.md text were kept.")
    $messages.Add("To undo this install: .\install\install.ps1 -Restore `"$backup`"")
  } else {
    $messages.Add("NEXUS is already up to date in $target. Nothing was changed.")
  }
  if ($kept -match "(?m)^# NEXUS Core .* Universal Engineering Protocol") {
    $warnings += "CLAUDE.md also contains an older copy of NEXUS. Remove the text above the NEXUS:BEGIN marker, keeping anything you added yourself."
  }
  foreach ($warning in $warnings) { $messages.Add("WARNING: $warning") }
  $messages.Add("Review settings and permissions, then restart Claude Code.")

  if ($changes.Count -gt 0) {
    Save-Backup $changes
    Invoke-Changes $changes
  } else {
    $script:state = "completed"
  }
}

function Show-Messages {
  while ($messages.Count -gt 0) {
    if ($messages[0].StartsWith("WARNING: ")) { Write-Warning $messages[0].Substring(9) }
    else { Write-Host $messages[0] }
    $messages.RemoveAt(0)
  }
}

# Says how a cancelled run ended. Only an incomplete rollback counts as a failure.
$tooLate = "Ctrl+C came after the change was completed, so nothing was cancelled."
function Get-CancelText {
  if ($state -ceq "unchanged") { "Cancelled with Ctrl+C. Nothing was changed." }
  elseif ($state -ceq "rolled back") { "Cancelled with Ctrl+C. The changes made so far were rolled back." }
  else { "Cancelled with Ctrl+C, but some files could not be rolled back. See above." }
}
function Get-CancelCode { if ($state -ceq "incomplete") { 1 } else { 130 } }

$ended = $false
try {
  if (-not [Console]::IsInputRedirected) {
    $previous = [Console]::TreatControlCAsInput
    [Console]::TreatControlCAsInput = $true
    $held = $true
  }
} catch {
  # This host has no console, such as PowerShell ISE.
  $held = $false
}
try {
  if ($restoring) { Restore-Backup } else { Install-Nexus }
  if (Test-CtrlC) { $messages.Add($tooLate) }
  Show-Messages
  $ended = $true
  # Without this, Ctrl+C while PowerShell closes can turn a success into exit code 1.
  exit 0
} catch {
  $ended = $true
  if (-not $cancelled) { throw }
  [Console]::Error.WriteLine((Get-CancelText))
  exit (Get-CancelCode)
} finally {
  if ($held) { [Console]::TreatControlCAsInput = $previous }
  if (-not $ended) {
    # Ctrl+C ended the script. PowerShell then exits with 0, which is only right if the
    # change was completed.
    if ($state -ceq "completed") {
      foreach ($message in $messages) { [Console]::Out.WriteLine($message) }
      [Console]::Out.WriteLine($tooLate)
    } else {
      $text = Get-CancelText
      [Console]::Error.WriteLine($text)
      # Without a console there is no window that this could close.
      if (-not $held -and $Host.Name -ceq "ConsoleHost") {
        $code = Get-CancelCode
        $Host.SetShouldExit($code)
      }
    }
  }
}
