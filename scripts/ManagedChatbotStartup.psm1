Set-StrictMode -Version Latest

function Get-ChatbotOptionalPropertyValue([object]$InputObject, [string]$Name) {
    if ($null -eq $InputObject) { return $null }
    $property = $InputObject.PSObject.Properties[$Name]
    if ($null -eq $property) { return $null }
    return $property.Value
}

function Test-ChatbotAbsoluteWindowsPath([object]$Value) {
    return ($Value -is [string] -and $Value.Trim() -eq $Value -and
        $Value -match '^[A-Za-z]:\\' -and $Value -notmatch '[<>"|?*\x00-\x1f]')
}

function Get-ChatbotNativeProgramFilesPath {
    if ([Environment]::Is64BitOperatingSystem) {
        $baseKey = [Microsoft.Win32.RegistryKey]::OpenBaseKey(
            [Microsoft.Win32.RegistryHive]::LocalMachine,
            [Microsoft.Win32.RegistryView]::Registry64)
        try {
            $versionKey = $baseKey.OpenSubKey('SOFTWARE\Microsoft\Windows\CurrentVersion', $false)
            if ($null -eq $versionKey) { return $null }
            try { return [string]$versionKey.GetValue('ProgramFilesDir', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) }
            finally { $versionKey.Dispose() }
        } finally { $baseKey.Dispose() }
    }
    return [Environment]::GetFolderPath([Environment+SpecialFolder]::ProgramFiles)
}

function Resolve-ChatbotWindowsRuntimeEnvironment {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][hashtable]$ProcessEnvironment,
        [Parameter(Mandatory)][hashtable]$MachineEnvironment,
        [Parameter(Mandatory)][hashtable]$FolderValues,
        [Parameter(Mandatory)][string]$SystemDirectory
    )
    $processSystemRoot = if ($ProcessEnvironment.ContainsKey('SystemRoot')) { [string]$ProcessEnvironment['SystemRoot'] } else { $null }
    $machineSystemRoot = if ($MachineEnvironment.ContainsKey('SystemRoot')) { [string]$MachineEnvironment['SystemRoot'] } else { $null }
    $systemRoot = if (-not [string]::IsNullOrWhiteSpace($SystemDirectory)) { Split-Path -Parent $SystemDirectory }
        elseif (-not [string]::IsNullOrWhiteSpace($processSystemRoot)) { $processSystemRoot }
        else { $machineSystemRoot }
    $profile = if ($FolderValues.ContainsKey('UserProfile')) { [string]$FolderValues['UserProfile'] } else { $null }
    if ([string]::IsNullOrWhiteSpace($profile)) { $profile = if ($ProcessEnvironment.ContainsKey('USERPROFILE')) { [string]$ProcessEnvironment['USERPROFILE'] } elseif ($MachineEnvironment.ContainsKey('USERPROFILE')) { [string]$MachineEnvironment['USERPROFILE'] } else { $null } }
    $appData = if ($FolderValues.ContainsKey('AppData')) { [string]$FolderValues['AppData'] } else { $null }
    if ([string]::IsNullOrWhiteSpace($appData)) { $appData = if ($ProcessEnvironment.ContainsKey('APPDATA')) { [string]$ProcessEnvironment['APPDATA'] } elseif ($MachineEnvironment.ContainsKey('APPDATA')) { [string]$MachineEnvironment['APPDATA'] } else { $null } }
    $localAppData = if ($FolderValues.ContainsKey('LocalAppData')) { [string]$FolderValues['LocalAppData'] } else { $null }
    if ([string]::IsNullOrWhiteSpace($localAppData)) { $localAppData = if ($ProcessEnvironment.ContainsKey('LOCALAPPDATA')) { [string]$ProcessEnvironment['LOCALAPPDATA'] } elseif ($MachineEnvironment.ContainsKey('LOCALAPPDATA')) { [string]$MachineEnvironment['LOCALAPPDATA'] } else { $null } }
    $values = @{
        SystemRoot=$systemRoot
        UserProfile=$profile
        AppData=$appData
        LocalAppData=$localAppData
        # The application PATH is deliberately derived from the machine scope only.
        MachinePath=if ($MachineEnvironment.ContainsKey('Path')) { [string]$MachineEnvironment['Path'] } else { $null }
    }
    foreach ($name in @('COMPUTERNAME','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','PROCESSOR_IDENTIFIER','ProgramData','ProgramFiles','PUBLIC')) {
        if ($MachineEnvironment.ContainsKey($name) -and -not [string]::IsNullOrWhiteSpace([string]$MachineEnvironment[$name])) { $values[$name] = [string]$MachineEnvironment[$name] }
    }
    # NVML initialization needs the native 64-bit Program Files value. Resolve
    # it from the 64-bit Windows registry view rather than trusting an inherited
    # ProgramW6432 value from the launcher's parent process.
    if ($FolderValues.ContainsKey('ProgramW6432') -and (Test-ChatbotAbsoluteWindowsPath $FolderValues['ProgramW6432'])) {
        $values.ProgramW6432 = [string]$FolderValues['ProgramW6432']
    }
    return $values
}

function Get-ChatbotWindowsRuntimeEnvironment {
    [CmdletBinding()]
    param()
    # Read only this explicit allowlist. In particular, never clone the process environment.
    $process = @{}
    foreach ($name in @('SystemRoot','USERPROFILE','APPDATA','LOCALAPPDATA')) {
        $value = [Environment]::GetEnvironmentVariable($name, 'Process')
        if (-not [string]::IsNullOrWhiteSpace($value)) { $process[$name] = $value }
    }
    $machine = @{}
    foreach ($name in @('Path','SystemRoot','USERPROFILE','APPDATA','LOCALAPPDATA','COMPUTERNAME','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','PROCESSOR_IDENTIFIER','ProgramData','ProgramFiles','PUBLIC')) {
        $value = [Environment]::GetEnvironmentVariable($name, 'Machine')
        if (-not [string]::IsNullOrWhiteSpace($value)) { $machine[$name] = $value }
    }
    $folders = @{
        UserProfile=[Environment]::GetFolderPath([Environment+SpecialFolder]::UserProfile)
        AppData=[Environment]::GetFolderPath([Environment+SpecialFolder]::ApplicationData)
        LocalAppData=[Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
        ProgramW6432=(Get-ChatbotNativeProgramFilesPath)
    }
    return Resolve-ChatbotWindowsRuntimeEnvironment -ProcessEnvironment $process -MachineEnvironment $machine -FolderValues $folders -SystemDirectory ([Environment]::SystemDirectory)
}

function Read-ChatbotRuntimeConfiguration {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Path,
        [string]$ExpectedHome = 'C:\AI',
        [string]$ExpectedDatabasePath = 'C:\AI\chatbot-ui\data\chatbot.db'
    )
    try {
        if (-not (Test-ChatbotAbsoluteWindowsPath $Path) -or -not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw 'invalid' }
        $raw = Get-Content -LiteralPath $Path -Raw -ErrorAction Stop
        $config = ConvertFrom-Json -InputObject $raw -ErrorAction Stop
        $required = @('schemaVersion','chatbotHome','databasePath','storageMode','port','routingFreeProviders','imageInputEnabled')
        $allowed = $required + @('shutdownTimeoutSeconds')
        $actual = @($config.PSObject.Properties.Name)
        if ($actual.Count -lt $required.Count -or $actual.Count -gt $allowed.Count -or
            @($actual | Where-Object { $_ -notin $allowed }).Count -ne 0 -or
            @($required | Where-Object { $_ -notin $actual }).Count -ne 0) { throw 'invalid' }
        if ($config.schemaVersion -isnot [int] -or $config.schemaVersion -ne 1) { throw 'invalid' }
        if (-not (Test-ChatbotAbsoluteWindowsPath $config.chatbotHome) -or $config.chatbotHome.TrimEnd('\') -ine $ExpectedHome.TrimEnd('\')) { throw 'invalid' }
        if (-not (Test-ChatbotAbsoluteWindowsPath $config.databasePath) -or $config.databasePath -ine $ExpectedDatabasePath) { throw 'invalid' }
        if ($config.storageMode -cne 'legacy-windows' -or $config.port -isnot [int] -or $config.port -ne 3000 -or $config.imageInputEnabled -isnot [bool]) { throw 'invalid' }
        $shutdownTimeoutSeconds = Get-ChatbotOptionalPropertyValue $config 'shutdownTimeoutSeconds'
        if ($null -eq $shutdownTimeoutSeconds) { $shutdownTimeoutSeconds = 30 }
        if ($shutdownTimeoutSeconds -isnot [int] -or $shutdownTimeoutSeconds -lt 5 -or $shutdownTimeoutSeconds -gt 300) { throw 'invalid' }
        if ($null -eq (Get-ChatbotOptionalPropertyValue $config 'shutdownTimeoutSeconds')) {
            $config | Add-Member -NotePropertyName shutdownTimeoutSeconds -NotePropertyValue 30
        }
        if ($config.routingFreeProviders -isnot [System.Array]) { throw 'invalid' }
        $seen = @{}
        foreach ($providerId in $config.routingFreeProviders) {
            if ($providerId -isnot [string] -or $providerId -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' -or $seen.ContainsKey($providerId)) { throw 'invalid' }
            $seen[$providerId] = $true
        }
        return $config
    } catch {
        throw 'Runtime configuration is missing or invalid. Expected schema version 1 and the verified legacy database path.'
    }
}

function Get-ChatbotEnvironmentCredentialReferences {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ChatbotHome, [Parameter(Mandatory)]$Configuration)
    try {
        $connectionPath = Join-Path (Join-Path $ChatbotHome 'config') 'chatbot-connections.json'
        $extensionPath = Join-Path (Join-Path $ChatbotHome 'config') 'chatbot-extensions.json'
        $connections = Get-Content -LiteralPath $connectionPath -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        $extensions = Get-Content -LiteralPath $extensionPath -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        $registeredOllama = @{}
        foreach ($entry in @($connections.connections)) {
            if ($entry.id -is [string] -and $entry.adapter -ceq 'ollama') { $registeredOllama[$entry.id] = $true }
        }
        foreach ($providerId in $Configuration.routingFreeProviders) {
            if (-not $registeredOllama.ContainsKey([string]$providerId)) { throw 'invalid' }
        }
        $references = @()
        foreach ($entry in @($connections.connections)) {
            $credentialRef = Get-ChatbotOptionalPropertyValue $entry 'credentialRef'
            if ($credentialRef -is [string] -and $credentialRef -match '^env:(CHATBOT_[A-Z0-9_]{1,80})$') { $references += $Matches[1] }
        }
        $search = Get-ChatbotOptionalPropertyValue $extensions 'search'
        $searchCredentialRef = Get-ChatbotOptionalPropertyValue $search 'credentialRef'
        if ($searchCredentialRef -is [string] -and $searchCredentialRef -match '^env:(CHATBOT_[A-Z0-9_]{1,80})$') { $references += $Matches[1] }
        $mcpEntries = Get-ChatbotOptionalPropertyValue $extensions 'mcp'
        foreach ($entry in @($mcpEntries)) {
            $credentialRef = Get-ChatbotOptionalPropertyValue $entry 'credentialRef'
            if ($credentialRef -is [string] -and $credentialRef -match '^env:(CHATBOT_[A-Z0-9_]{1,80})$') { $references += $Matches[1] }
        }
        return @($references | Sort-Object -Unique)
    } catch {
        throw 'Provider configuration references could not be validated. No Node process was launched.'
    }
}

function New-ChatbotNodeEnvironment {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]$Configuration,
        [Parameter(Mandatory)][hashtable]$WindowsEnvironment,
        [Parameter(Mandatory)][hashtable]$PersistentValues,
        [Parameter(Mandatory)][AllowEmptyCollection()][string[]]$CredentialReferences,
        [Parameter(Mandatory)][string]$NodeExecutable
    )
    $missingEnvironment = @()
    foreach ($required in @('SystemRoot','UserProfile','AppData','LocalAppData','MachinePath')) {
        if (-not $WindowsEnvironment.ContainsKey($required) -or [string]::IsNullOrWhiteSpace([string]$WindowsEnvironment[$required])) {
            $missingEnvironment += $required
        } elseif ($required -ne 'MachinePath' -and -not (Test-ChatbotAbsoluteWindowsPath $WindowsEnvironment[$required])) {
            $missingEnvironment += $required
        }
    }
    if ($missingEnvironment.Count) { throw ('Required Windows runtime environment is unavailable or invalid: ' + ($missingEnvironment -join ', ') + '.') }
    if (-not (Test-ChatbotAbsoluteWindowsPath $NodeExecutable)) { throw 'Configured Node executable path is invalid.' }
    $systemRoot = [string]$WindowsEnvironment.SystemRoot
    $shutdownTimeoutSeconds = Get-ChatbotOptionalPropertyValue $Configuration 'shutdownTimeoutSeconds'
    if ($null -eq $shutdownTimeoutSeconds) { $shutdownTimeoutSeconds = 30 }
    if ($shutdownTimeoutSeconds -isnot [int] -or $shutdownTimeoutSeconds -lt 5 -or $shutdownTimeoutSeconds -gt 300) { throw 'The configured shutdown timeout is invalid.' }
    $system32 = Join-Path $systemRoot 'System32'
    $pathEntries = @([string]$WindowsEnvironment.MachinePath, $system32, $systemRoot, (Split-Path -Parent $NodeExecutable)) | Where-Object { $_ }
    $profileRoot = [IO.Path]::GetPathRoot([string]$WindowsEnvironment.UserProfile)
    $homePath = '\' + ([string]$WindowsEnvironment.UserProfile).Substring($profileRoot.Length).TrimStart('\')
    $nodeEnv = @{
        SystemRoot=$systemRoot; WINDIR=$systemRoot; USERPROFILE=[string]$WindowsEnvironment.UserProfile
        HOMEDRIVE=$profileRoot.TrimEnd('\'); HOMEPATH=$homePath; COMSPEC=(Join-Path $system32 'cmd.exe')
        PATHEXT='.COM;.EXE;.BAT;.CMD'; OS='Windows_NT'
        APPDATA=[string]$WindowsEnvironment.AppData; LOCALAPPDATA=[string]$WindowsEnvironment.LocalAppData
        TEMP=(Join-Path ([string]$WindowsEnvironment.LocalAppData) 'Temp'); TMP=(Join-Path ([string]$WindowsEnvironment.LocalAppData) 'Temp')
        PATH=($pathEntries -join ';'); CHATBOT_HOME=[string]$Configuration.chatbotHome
        CHATBOT_DB_PATH=[string]$Configuration.databasePath; CHATBOT_STORAGE_MODE=[string]$Configuration.storageMode
        CHATBOT_PORT=[string]$Configuration.port
        CHATBOT_SHUTDOWN_TIMEOUT_MS=[string]($shutdownTimeoutSeconds * 1000)
        CHATBOT_ROUTING_FREE_PROVIDERS=(@($Configuration.routingFreeProviders) -join ',')
        CHATBOT_IMAGE_INPUT_ENABLED=([string]$Configuration.imageInputEnabled).ToLowerInvariant()
    }
    foreach ($name in @('COMPUTERNAME','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','PROCESSOR_IDENTIFIER','ProgramData','ProgramFiles','ProgramW6432','PUBLIC')) {
        if ($WindowsEnvironment.ContainsKey($name) -and -not [string]::IsNullOrWhiteSpace([string]$WindowsEnvironment[$name])) { $nodeEnv[$name] = [string]$WindowsEnvironment[$name] }
    }
    foreach ($name in @('CHATBOT_OPENAI_RESPONSES_ENABLED','CHATBOT_DEEPSEEK_ENABLED')) {
        if ($PersistentValues.ContainsKey($name)) {
            if ([string]$PersistentValues[$name] -notin @('0','1')) { throw 'A provider feature gate has an invalid value.' }
            $nodeEnv[$name] = [string]$PersistentValues[$name]
        }
    }
    foreach ($name in @('CHATBOT_IMAGE_MAX_BYTES','CHATBOT_IMAGE_QUOTA_BYTES')) {
        if ($PersistentValues.ContainsKey($name)) {
            $limit = 0L
            $maximum = if ($name -eq 'CHATBOT_IMAGE_MAX_BYTES') { 10485760L } else { 1073741824L }
            if ([string]$PersistentValues[$name] -notmatch '^[1-9][0-9]*$' -or -not [long]::TryParse([string]$PersistentValues[$name], [ref]$limit) -or $limit -gt $maximum) { throw 'A persisted image limit is invalid.' }
            $nodeEnv[$name] = [string]$limit
        }
    }
    if ($PersistentValues.ContainsKey('CHATBOT_LLAMA_EXECUTABLE')) {
        $executable = [string]$PersistentValues['CHATBOT_LLAMA_EXECUTABLE']
        if (-not (Test-ChatbotAbsoluteWindowsPath $executable)) { throw 'The persisted local runtime path is invalid.' }
        $nodeEnv.CHATBOT_LLAMA_EXECUTABLE = $executable
    }
    foreach ($name in $CredentialReferences) {
        if ($name -notmatch '^CHATBOT_[A-Z0-9_]{1,80}$' -or -not $PersistentValues.ContainsKey($name)) { throw "Configured provider credential reference is unavailable: $name" }
        $value = [string]$PersistentValues[$name]
        if ([string]::IsNullOrWhiteSpace($value) -or $value -match '[\r\n\x00]') { throw "Configured provider credential reference is unavailable: $name" }
        $nodeEnv[$name] = $value
    }
    return $nodeEnv
}

function Assert-ChatbotPortFree {
    [CmdletBinding()]
    param([int]$Port = 3000, [scriptblock]$ListenerProvider = { [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() })
    try { $listeners = @(& $ListenerProvider) } catch { throw 'Listener state could not be verified; refusing to launch.' }
    if (@($listeners | Where-Object { $_.Port -eq $Port }).Count -gt 0) { throw "Port $Port is occupied; no process was stopped or adopted." }
}

Export-ModuleMember -Function Read-ChatbotRuntimeConfiguration, Get-ChatbotEnvironmentCredentialReferences, Resolve-ChatbotWindowsRuntimeEnvironment, Get-ChatbotWindowsRuntimeEnvironment, New-ChatbotNodeEnvironment, Assert-ChatbotPortFree
