param(
    [string]$BackupDir = ".\backups",
    [int]$RetentionDays = 30
)

$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null

$pgHost = if ($env:POSTGRES_HOST) { $env:POSTGRES_HOST } else { "localhost" }
$pgPort = if ($env:POSTGRES_PORT) { $env:POSTGRES_PORT } else { "5432" }
$pgDb   = if ($env:POSTGRES_DB)   { $env:POSTGRES_DB }   else { "attendance_db" }
$pgUser = if ($env:POSTGRES_USER) { $env:POSTGRES_USER } else { "attendance_user" }

$timestamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
$dumpFile = Join-Path $BackupDir "${pgDb}_${timestamp}.dump"

Write-Host "Creating PostgreSQL custom backup at $dumpFile..."
& pg_dump "--host=$pgHost" "--port=$pgPort" "--username=$pgUser" "--format=custom" "--no-owner" "--file=$dumpFile" $pgDb
if ($LASTEXITCODE -ne 0) { throw "pg_dump failed with exit code $LASTEXITCODE" }

$hash = (Get-FileHash -Path $dumpFile -Algorithm SHA256).Hash.ToLower()
"$hash  $(Split-Path -Leaf $dumpFile)" | Out-File -FilePath "${dumpFile}.sha256" -Encoding ascii
Write-Host "SHA-256 checksum written to ${dumpFile}.sha256"

$cutoff = (Get-Date).AddDays(-$RetentionDays)
Get-ChildItem -Path $BackupDir -Filter "*.dump*" | Where-Object { $_.LastWriteTime -lt $cutoff } | Remove-Item -Force
