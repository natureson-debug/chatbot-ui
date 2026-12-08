# Inactive until explicitly invoked in a dedicated non-elevated operator console.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true,ParameterSetName='Legacy')][string]$DatabasePath,
    [Parameter(Mandatory=$true,ParameterSetName='Config')][string]$ConfigFile,
    [switch]$EnvironmentVerified,
    [switch]$MigrationBackupVerified,
    [switch]$PreflightOnly
)
$ErrorActionPreference = 'Stop'
$project = 'C:\AI\chatbot-ui'
$node = 'C:\Program Files\nodejs\node.exe'
$entry = Join-Path $project 'server.js'
$config = $null
$credentialReferences = @()
$controlledEnvironment = $null
$effectiveDatabasePath = $DatabasePath
$startupModule = Join-Path $PSScriptRoot 'ManagedChatbotStartup.psm1'
Import-Module $startupModule -Force
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Use the verified non-elevated production account.' }
if ($PSCmdlet.ParameterSetName -eq 'Config') {
    $config = Read-ChatbotRuntimeConfiguration -Path $ConfigFile
    $effectiveDatabasePath = [string]$config.databasePath
    $credentialReferences = @(Get-ChatbotEnvironmentCredentialReferences -ChatbotHome $config.chatbotHome -Configuration $config)
} else {
    if (-not [IO.Path]::IsPathRooted($DatabasePath) -or $DatabasePath -notmatch '^(?:[A-Za-z]:\\|\\\\)') { throw 'Supply the verified absolute database path; no default is allowed.' }
    if (-not $EnvironmentVerified) { throw 'Verify this console has the production account and environment first; pass -EnvironmentVerified only after review.' }
    if ($env:CHATBOT_PORT -and $env:CHATBOT_PORT -ne '3000') { throw 'Conflicting CHATBOT_PORT; refusing to alter production configuration.' }
}
foreach ($file in @($node,$entry,$effectiveDatabasePath)) { if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw 'A required executable, entry point or existing database is absent.' } }
Assert-ChatbotPortFree -Port 3000
$oldDb = $env:CHATBOT_DB_PATH
$oldPort = $env:CHATBOT_PORT
$oldLocation = Get-Location
try {
    Set-Location -LiteralPath $project
    if ($PSCmdlet.ParameterSetName -eq 'Config') {
        $registryNames = @($credentialReferences) + @('CHATBOT_OPENAI_RESPONSES_ENABLED','CHATBOT_DEEPSEEK_ENABLED','CHATBOT_IMAGE_MAX_BYTES','CHATBOT_IMAGE_QUOTA_BYTES','CHATBOT_LLAMA_EXECUTABLE') | Sort-Object -Unique
        $persistentValues = @{}
        $userKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $false)
        $machineKey = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Control\Session Manager\Environment', $false)
        try {
            foreach ($name in $registryNames) {
                $userValue = if ($userKey) { $userKey.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) } else { $null }
                $machineValue = if ($machineKey) { $machineKey.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) } else { $null }
                if ($null -ne $userValue -and $null -ne $machineValue -and [string]$userValue -cne [string]$machineValue) { throw "Conflicting persistent environment values for $name." }
                $value = if ($null -ne $userValue) { [string]$userValue } elseif ($null -ne $machineValue) { [string]$machineValue } else { $null }
                if ($null -ne $value) { $persistentValues[$name] = $value }
            }
        } finally {
            if ($userKey) { $userKey.Dispose() }
            if ($machineKey) { $machineKey.Dispose() }
        }
        $windowsEnvironment = Get-ChatbotWindowsRuntimeEnvironment
        $controlledEnvironment = New-ChatbotNodeEnvironment -Configuration $config -WindowsEnvironment $windowsEnvironment -PersistentValues $persistentValues -CredentialReferences $credentialReferences -NodeExecutable $node
        if ($controlledEnvironment.ContainsKey('CHATBOT_LLAMA_EXECUTABLE') -and -not (Test-Path -LiteralPath $controlledEnvironment.CHATBOT_LLAMA_EXECUTABLE -PathType Leaf)) { throw 'The approved local runtime executable is absent.' }
        foreach ($name in @($credentialReferences)) { $persistentValues[$name] = $null }
        $persistentValues.Clear()
    }

    $savedEnvironment = $null
    try {
        if ($controlledEnvironment) {
            $savedEnvironment = [Environment]::GetEnvironmentVariables('Process')
            foreach ($name in @($savedEnvironment.Keys)) { [Environment]::SetEnvironmentVariable([string]$name, $null, 'Process') }
            foreach ($name in $controlledEnvironment.Keys) { [Environment]::SetEnvironmentVariable([string]$name, [string]$controlledEnvironment[$name], 'Process') }
        } else {
            $env:CHATBOT_DB_PATH = [IO.Path]::GetFullPath($effectiveDatabasePath)
            $env:CHATBOT_PORT = '3000'
        }
        & $node (Join-Path $project 'scripts\check-managed-node-db.cjs')
        if ($LASTEXITCODE -ne 0) { throw 'Read-only database validation failed.' }
        if ($PreflightOnly) { Write-Output 'Preflight passed. Server not launched.'; return }
        if (-not $MigrationBackupVerified) { throw 'Activation requires verified backup and migration rehearsal; no server launched.' }
        Assert-ChatbotPortFree -Port 3000
        Write-Output 'Starting foreground Node in this console. Stop only here with Ctrl+C; wait for completed application-shutdown and port release.'
        # Direct foreground invocation: no shell child, detach, PID adoption, retry or kill.
        & $node $entry
        if ($LASTEXITCODE -ne 0) { throw 'Node exited unsuccessfully; inspect console diagnostics. No automatic retry.' }
    } finally {
        if ($savedEnvironment) {
            $currentEnvironment = [Environment]::GetEnvironmentVariables('Process')
            foreach ($name in @($currentEnvironment.Keys)) { [Environment]::SetEnvironmentVariable([string]$name, $null, 'Process') }
            foreach ($name in $savedEnvironment.Keys) { [Environment]::SetEnvironmentVariable([string]$name, [string]$savedEnvironment[$name], 'Process') }
            foreach ($name in $credentialReferences) { $controlledEnvironment[$name] = $null }
            $controlledEnvironment.Clear()
        } else {
            $env:CHATBOT_DB_PATH = $oldDb
            $env:CHATBOT_PORT = $oldPort
        }
    }
} finally {
    Set-Location -LiteralPath $oldLocation.Path
}
