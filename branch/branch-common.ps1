# Shared helpers for the branch scripts. Dot-source it: . "$PSScriptRoot\branch-common.ps1"

# Where the till's SQLite database really is. BRANCH_DATABASE_URL in backend\.env is
# usually "file:./branch.db"; Prisma reads a relative path from the folder holding the
# schema (backend\prisma), so the file is backend\prisma\branch.db, not backend\branch.db.
function Get-BranchDbPath([string]$backend) {
    $url = 'file:./branch.db'
    $envFile = Join-Path $backend '.env'
    if (Test-Path $envFile) {
        $line = Get-Content $envFile | Where-Object { $_ -match '^\s*BRANCH_DATABASE_URL\s*=' } | Select-Object -Last 1
        if ($line) { $url = ($line -replace '^\s*BRANCH_DATABASE_URL\s*=\s*', '').Trim().Trim('"').Trim("'") }
    }
    $path = ($url -replace '^file:', '') -replace '\?.*$', ''
    if (-not [IO.Path]::IsPathRooted($path)) { $path = Join-Path (Join-Path $backend 'prisma') $path }
    return [IO.Path]::GetFullPath($path)
}

# The port the till's API listens on (PORT in backend\.env, normally 4000).
function Get-BranchPort([string]$backend) {
    $envFile = Join-Path $backend '.env'
    if (Test-Path $envFile) {
        $line = Get-Content $envFile | Where-Object { $_ -match '^\s*PORT\s*=' } | Select-Object -Last 1
        if ($line) {
            $v = ($line -replace '^\s*PORT\s*=\s*', '').Trim().Trim('"').Trim("'")
            if ($v -match '^\d+$') { return [int]$v }
        }
    }
    return 4000
}
