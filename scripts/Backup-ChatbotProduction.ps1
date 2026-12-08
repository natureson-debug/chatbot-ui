[CmdletBinding()]
param(
    [string]$DatabasePath = 'C:\AI\chatbot-ui\data\chatbot.db',
    [string]$AttachmentDirectory = 'C:\AI\chatbot-ui\data\attachments',
    [string]$ConfigurationDirectory = 'C:\AI\config',
    [string]$BackupRoot = 'C:\AI\backups',
    [string]$NodeExecutable = 'node'
)

$ErrorActionPreference = 'Stop'
$worker = Join-Path $PSScriptRoot 'backup-chatbot-production.cjs'
foreach ($requiredPath in @($worker, $DatabasePath, $AttachmentDirectory, $ConfigurationDirectory)) {
    if (-not (Test-Path -LiteralPath $requiredPath)) { throw 'Backup input is missing or unavailable.' }
}
if (-not (Test-Path -LiteralPath $DatabasePath -PathType Leaf)) { throw 'Database input is unavailable.' }
foreach ($directory in @($AttachmentDirectory, $ConfigurationDirectory)) {
    if (-not (Test-Path -LiteralPath $directory -PathType Container)) { throw 'Backup input directory is unavailable.' }
}

$arguments = @(
    $worker,
    '--db', [IO.Path]::GetFullPath($DatabasePath),
    '--attachments', [IO.Path]::GetFullPath($AttachmentDirectory),
    '--config', [IO.Path]::GetFullPath($ConfigurationDirectory),
    '--backup-root', [IO.Path]::GetFullPath($BackupRoot)
)
$output = & $NodeExecutable @arguments
$result = ($output | Select-Object -Last 1) | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) {
    if ($result -and $result.success -eq $false -and $result.stage -match '^[A-Z_]+$' -and $result.reason -match '^[A-Z_]+$') {
        throw "Backup failed at stage $($result.stage): $($result.reason). The incomplete directory was preserved."
    }
    throw 'Backup failed; no success report was produced. The incomplete directory was preserved.'
}
if (-not $result.success -or -not $result.referencesVerified) { throw 'Backup verification did not pass.' }
Write-Output "Backup verified: $($result.backupDirectory)"
Write-Output "Database SHA-256: $($result.databaseSha256)"
Write-Output "Attachment files: $($result.attachmentFiles)"
