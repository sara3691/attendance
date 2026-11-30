param(
    [Parameter(Mandatory=$true)][string]$DumpFile,
    [string]$TargetDb = "attendance_restore_verify"
)

$ErrorActionPreference = "Stop"
$pgHost = if ($env:POSTGRES_HOST) { $env:POSTGRES_HOST } else { "localhost" }
$pgPort = if ($env:POSTGRES_PORT) { $env:POSTGRES_PORT } else { "5432" }
$pgUser = if ($env:POSTGRES_USER) { $env:POSTGRES_USER } else { "attendance_user" }

$shaFile = "${DumpFile}.sha256"
if (Test-Path $shaFile) {
    $expected = (Get-Content $shaFile).Split(" ")[0].Trim().ToLower()
    $actual = (Get-FileHash -Path $DumpFile -Algorithm SHA256).Hash.ToLower()
    if ($expected -ne $actual) {
        throw "Checksum mismatch for $DumpFile! Expected $expected, got $actual."
    }
    Write-Host "Checksum verified."
}

Write-Host "Restoring $DumpFile into database $TargetDb..."
& pg_restore "--host=$pgHost" "--port=$pgPort" "--username=$pgUser" "--dbname=$TargetDb" "--clean" "--if-exists" "--no-owner" $DumpFile
if ($LASTEXITCODE -ne 0) { throw "pg_restore failed with exit code $LASTEXITCODE" }
Write-Host "Restore completed."
