# Update a branch till to the latest code, safely.
#
# Data (products, prices, users, stock) already arrives on its own through the
# sync runner. This is only for code changes, which need a rebuild.
#
#   .\update-branch.ps1              update now
#   .\update-branch.ps1 -Check       say whether an update is available, change nothing
#   .\update-branch.ps1 -Schedule    switch on automatic updates (registers the task only)
#
# Rolls back to the previous commit and database if the till does not come back.
#
# Automatic runs happen at 03:20 as SYSTEM with nobody watching. A laptop that was
# switched off at 03:20 catches up shortly after it is next turned on. Each unattended
# run is written to backend\logs\update.log.

param(
    [switch]$Check,
    [switch]$Schedule
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot/..").Path
$backend = Join-Path $root 'backend'
$frontend = Join-Path $root 'frontend'
$services = @('BookshopBranchApi', 'BookshopBranchSync')
. (Join-Path $PSScriptRoot 'branch-common.ps1')
$dbPath = Get-BranchDbPath $backend
$dbDir = Split-Path $dbPath
$dbLeaf = Split-Path $dbPath -Leaf
# Written while an update is under way. If it is still there when the next run starts,
# that update was cut off part-way (power loss, the task's time limit) and is undone.
$marker = Join-Path $backend 'update-in-progress.txt'

function Say($msg, $colour = 'Cyan') { Write-Host $msg -ForegroundColor $colour }

function Test-Admin {
    ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()
    ).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# Windows PowerShell does not stop when an outside program (git, npm, node) fails, so
# every one goes through here and a failure becomes an error the rollback can catch.
# Unattended runs keep the command output, so update.log shows why a step failed.
function Invoke-Step($what, [scriptblock]$cmd) {
    $global:LASTEXITCODE = 0
    if ($script:unattended) { & $cmd | Out-Host } else { & $cmd | Out-Null }
    if ($LASTEXITCODE -ne 0) { throw "$what failed (exit code $LASTEXITCODE)" }
}

# Stop the services and wait until they really have, so the database file is let go.
function Stop-Till {
    foreach ($s in $services) {
        if (Get-Service -Name $s -ErrorAction SilentlyContinue) { Stop-Service $s -Force -ErrorAction SilentlyContinue }
    }
    for ($i = 0; $i -lt 30; $i++) {
        $running = @($services | Where-Object { (Get-Service -Name $_ -ErrorAction SilentlyContinue).Status -notin @('Stopped', $null) })
        if ($running.Count -eq 0) { break }
        Start-Sleep -Seconds 1
    }
    Start-Sleep -Seconds 2
}

# --- switch on automatic updates: register the task and stop there ----------
if ($Schedule) {
    if (-not (Test-Admin)) { Write-Host 'Scheduling needs an elevated PowerShell.' -ForegroundColor Red; exit 1 }
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' `
        -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
    # 03:20 so it lands well after closing and well before opening.
    $trigger = New-ScheduledTaskTrigger -Daily -At 3:20am
    # A laptop that was off at 03:20 runs it soon after it is switched on (once, not
    # repeatedly); on battery too; waits for a network; never two at once; at most 2 hours.
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -RunOnlyIfNetworkAvailable `
        -ExecutionTimeLimit (New-TimeSpan -Hours 2)
    Register-ScheduledTask -TaskName 'BookshopBranchUpdate' -Action $action -Trigger $trigger `
        -Settings $settings -RunLevel Highest -User 'SYSTEM' -Force | Out-Null
    Say 'Automatic updates on: nightly at 03:20, or soon after start-up if the laptop was off (task BookshopBranchUpdate).' 'Green'
    return
}

# Keep a record of every unattended run, so it can be checked afterwards. Only then: in a
# console window the transcript would carry on recording whatever is typed after the end.
$script:unattended = -not [Environment]::UserInteractive
if ($unattended) {
    $logDir = Join-Path $backend 'logs'
    New-Item -ItemType Directory -Force -Path $logDir | Out-Null
    $logFile = Join-Path $logDir 'update.log'
    if ((Test-Path $logFile) -and (Get-Item $logFile).Length -gt 2MB) { Move-Item $logFile "$logFile.old" -Force }
    try { Start-Transcript -Path $logFile -Append | Out-Null } catch { }
    Say "=== automatic update run $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ==="
    # SYSTEM needs git and node on the machine-wide PATH; record what it found.
    foreach ($tool in 'git', 'node', 'npm') {
        $found = Get-Command $tool -ErrorAction SilentlyContinue
        if (-not $found) { Write-Host "$tool is not on the PATH for SYSTEM. Install it for all users." -ForegroundColor Red; exit 1 }
    }
    Say "  $(git --version), node $(node -v)"
}

# The scheduled task runs as SYSTEM, which does not own this folder, and git refuses
# to work in a folder owned by someone else ("dubious ownership"). Trust this one.
# (Needs Git for Windows 2.31 or later.)
$env:GIT_CONFIG_COUNT = '1'
$env:GIT_CONFIG_KEY_0 = 'safe.directory'
$env:GIT_CONFIG_VALUE_0 = ($root -replace '\\', '/')

# Returns $true when every step worked.
function Rebuild-Quietly {
    try {
        Set-Location $backend
        $env:BRANCH_BUILD = '1'
        Invoke-Step 'schema generation' { node scripts/gen-sqlite-schema.mjs }
        Invoke-Step 'prisma generate' { npx prisma generate --schema prisma/schema.sqlite.prisma }
        Invoke-Step 'API build' { npm run build }
        Set-Location $frontend
        Invoke-Step 'web app build' { npm run build }
        return $true
    }
    catch {
        Write-Host "Rebuild during rollback failed: $($_.Exception.Message)" -ForegroundColor Red
        return $false
    }
    finally {
        Remove-Item Env:\BRANCH_BUILD -ErrorAction SilentlyContinue
        Set-Location $root
    }
}

# Put back the given commit and database, rebuild, restart. Used on failure and to undo
# an update that was cut off.
function Restore-To($commit, $backup, $reason) {
    Write-Host "`n$reason" -ForegroundColor Red
    Write-Host 'Rolling back.' -ForegroundColor Red
    $good = $true
    Stop-Till
    Set-Location $root
    $global:LASTEXITCODE = 0
    git reset --hard $commit --quiet
    if ($LASTEXITCODE -ne 0) { $good = $false; Write-Host "Could not put the code back to $commit." -ForegroundColor Red }
    if ($backup -and (Test-Path $backup)) {
        # A leftover journal would be replayed into the restored file.
        foreach ($x in '-journal', '-wal', '-shm') { Remove-Item "$dbPath$x" -Force -ErrorAction SilentlyContinue }
        $copied = $false
        for ($i = 0; $i -lt 5 -and -not $copied; $i++) {
            try { Copy-Item $backup $dbPath -Force; $copied = $true } catch { Start-Sleep -Seconds 3 }
        }
        if (-not $copied) { $good = $false; Write-Host "Could not put the database back from $backup." -ForegroundColor Red }
    }
    if ($good -and -not (Rebuild-Quietly)) { $good = $false }
    # Whatever happened, try to bring the till back up.
    foreach ($s in $services) { Start-Service $s -ErrorAction SilentlyContinue }
    if (-not $good) {
        # Keep the marker so the next run tries the repair again.
        Write-Host 'The rollback did not complete. The till needs attention; the next run will try again.' -ForegroundColor Red
        exit 2
    }
    Remove-Item $marker -Force -ErrorAction SilentlyContinue
    Write-Host "Rolled back to $($commit.Substring(0,7))." -ForegroundColor Yellow
    exit 1
}

# --- an earlier update that never finished? ---------------------------------
if ((Test-Path $marker) -and -not $Check) {
    if (-not (Test-Admin)) {
        Write-Host 'An earlier update did not finish. Run this from an elevated PowerShell to repair it.' -ForegroundColor Red
        exit 1
    }
    $parts = @("$(Get-Content $marker -Raw)".Trim() -split '\|')
    if ($parts.Count -eq 2 -and $parts[0] -match '^[0-9a-f]{40}$') {
        Restore-To $parts[0] $parts[1] 'The previous update was interrupted before it finished.'
    }
    # Unreadable (cut off while being written, before anything changed): just drop it.
    Write-Host 'Ignoring an unreadable marker from an earlier run.' -ForegroundColor Yellow
    Remove-Item $marker -Force -ErrorAction SilentlyContinue
}

# --- is an update even available? ------------------------------------------
Push-Location $root
try {
    $global:LASTEXITCODE = 0
    git fetch --quiet origin develop
    if ($LASTEXITCODE -ne 0) {
        Write-Host 'Could not reach GitHub to check for updates (no internet?). Nothing changed.' -ForegroundColor Yellow
        exit 1
    }
    $local = (git rev-parse HEAD).Trim()
    $remote = (git rev-parse origin/develop).Trim()
    $behind = (git rev-list --count "$local..$remote").Trim()
}
finally { Pop-Location }

if ($local -eq $remote) {
    Say "Already up to date ($($local.Substring(0,7))). Nothing to do." 'Green'
    return
}
if ($Check) {
    Say "$behind update(s) available: $($local.Substring(0,7)) -> $($remote.Substring(0,7))" 'Yellow'
    Push-Location $root
    try { git --no-pager log --oneline "$local..$remote" | ForEach-Object { "    $_" } }
    finally { Pop-Location }
    return
}

# --- elevation is needed to stop and start the services ---------------------
if (-not (Test-Admin)) {
    Write-Host 'Run this from an elevated PowerShell (right-click > Run as administrator).' -ForegroundColor Red
    exit 1
}

# Keep the last few database backups, discard the rest. Done first, so a run of failed
# updates cannot fill the disk.
Get-ChildItem $dbDir -Filter "$dbLeaf.*.bak" | Sort-Object LastWriteTime -Descending |
    Select-Object -Skip 4 | Remove-Item -Force -ErrorAction SilentlyContinue

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$dbBackup = "$dbPath.$stamp.bak"

Say "Updating $($local.Substring(0,7)) -> $($remote.Substring(0,7))"

# --- stop, so nothing writes to the database mid-update ---------------------
Stop-Till
if (Test-Path $dbPath) {
    try { Copy-Item $dbPath $dbBackup -Force }
    catch {
        # No backup, no update: bring the till straight back up as it was.
        foreach ($s in $services) { Start-Service $s -ErrorAction SilentlyContinue }
        Write-Host "Could not back up the database ($($_.Exception.Message)). Nothing changed." -ForegroundColor Red
        exit 1
    }
    Say "  database backed up to $dbBackup"
}
else { Write-Host "  no database found at $dbPath - nothing to back up" -ForegroundColor Yellow }
# Written whole then moved into place, so it is never half a file.
Set-Content -Path "$marker.tmp" -Value "$local|$dbBackup"
Move-Item "$marker.tmp" $marker -Force

try {
    Push-Location $root
    $lockBefore = (Get-FileHash "$backend\package-lock.json").Hash + (Get-FileHash "$frontend\package-lock.json").Hash
    # Move to exactly the commit checked above (fetched already), not whatever is newest now.
    Invoke-Step 'git update' { git merge --ff-only --quiet $remote }
    $lockAfter = (Get-FileHash "$backend\package-lock.json").Hash + (Get-FileHash "$frontend\package-lock.json").Hash
    $now = (git rev-parse HEAD).Trim()
    Pop-Location
    if ($now -ne $remote) { throw "the code is at $($now.Substring(0,7)), not $($remote.Substring(0,7)) (local changes on this machine?)" }

    if ($lockBefore -ne $lockAfter) {
        Say '  dependencies changed - installing'
        Push-Location $backend;  Invoke-Step 'npm install (backend)' { npm install --no-audit --no-fund }; Pop-Location
        Push-Location $frontend; Invoke-Step 'npm install (web app)' { npm install --no-audit --no-fund }; Pop-Location
    }

    Say '  rebuilding the branch database schema and API'
    Push-Location $backend
    $env:BRANCH_BUILD = '1'
    Invoke-Step 'schema generation' { node scripts/gen-sqlite-schema.mjs }
    Invoke-Step 'prisma generate' { npx prisma generate --schema prisma/schema.sqlite.prisma }
    Invoke-Step 'database update' { npx prisma db push --schema prisma/schema.sqlite.prisma --skip-generate }
    Invoke-Step 'API build' { npm run build }
    Remove-Item Env:\BRANCH_BUILD -ErrorAction SilentlyContinue
    Pop-Location

    Say '  rebuilding the web app'
    Push-Location $frontend; Invoke-Step 'web app build' { npm run build }; Pop-Location
}
catch {
    Remove-Item Env:\BRANCH_BUILD -ErrorAction SilentlyContinue
    Set-Location $root
    Restore-To $local $dbBackup "Update failed: $($_.Exception.Message)"
}

foreach ($s in $services) { Start-Service $s -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 6

# --- does the till actually answer? ----------------------------------------
$port = Get-BranchPort $backend
$ok = $false
for ($i = 0; $i -lt 5 -and -not $ok; $i++) {
    try {
        $r = Invoke-WebRequest -Uri "http://127.0.0.1:$port/health" -UseBasicParsing -TimeoutSec 8
        if ($r.StatusCode -eq 200) { $ok = $true }
    }
    catch { Start-Sleep -Seconds 3 }
}
if (-not $ok) { Restore-To $local $dbBackup "The till did not answer on http://127.0.0.1:$port/health after the update." }

foreach ($s in $services) {
    $state = (Get-Service -Name $s -ErrorAction SilentlyContinue).Status
    if ($state -ne 'Running') { Restore-To $local $dbBackup "$s is $state after the update." }
}

Remove-Item $marker -Force -ErrorAction SilentlyContinue
Say "`nUpdated to $($remote.Substring(0,7)). Both services running, till answering." 'Green'
