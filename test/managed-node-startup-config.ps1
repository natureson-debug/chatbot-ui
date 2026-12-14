$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot '..\scripts\ManagedChatbotStartup.psm1') -Force
$root = Join-Path ([IO.Path]::GetTempPath()) ('chatbot-startup-config-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
$count = 0
function Assert-True([bool]$Condition, [string]$Message) { if (-not $Condition) { throw $Message }; $script:count++ }
function Assert-Throws([scriptblock]$Action, [string]$Message) { try { & $Action; throw $Message } catch { if ($_.Exception.Message -eq $Message) { throw }; $script:count++ } }
try {
    $fixtureHome = 'C:\Fixture\AI'
    $database = 'C:\Fixture\AI\chatbot-ui\data\chatbot.db'
    $configPath = Join-Path $root 'chatbot-runtime.json'
    $connectionsPath = Join-Path (Join-Path $root 'config') 'chatbot-connections.json'
    $extensionsPath = Join-Path (Join-Path $root 'config') 'chatbot-extensions.json'
    New-Item -ItemType Directory -Path (Split-Path $connectionsPath) | Out-Null
    $config = [ordered]@{ schemaVersion=1; chatbotHome=$fixtureHome; databasePath=$database; storageMode='legacy-windows'; port=3000; routingFreeProviders=@('mac-mini-ollama'); imageInputEnabled=$true }
    $config | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $configPath -Encoding UTF8
    @{version=1;revision=0;defaultId='mac-mini-ollama';connections=@(@{id='mac-mini-ollama';adapter='ollama';credentialRef=$null},@{id='cloud-fixture';adapter='openai-compatible';credentialRef='env:CHATBOT_TEST_PROVIDER_KEY'})} | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $connectionsPath -Encoding UTF8
    @{version=1;revision=0;search=@{credentialRef='env:CHATBOT_TEST_SEARCH_KEY'};mcp=@(@{id='fixture';credentialRef='env:CHATBOT_TEST_MCP_KEY'})} | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $extensionsPath -Encoding UTF8

    $valid = Read-ChatbotRuntimeConfiguration -Path $configPath -ExpectedHome $fixtureHome -ExpectedDatabasePath $database
    Assert-True ($valid.schemaVersion -eq 1 -and $valid.imageInputEnabled -eq $true) 'Valid config rejected.'
    Assert-True ($valid.shutdownTimeoutSeconds -eq 30) 'Legacy config did not receive the 30 second shutdown default.'
    $configured = [ordered]@{ schemaVersion=1; chatbotHome=$fixtureHome; databasePath=$database; storageMode='legacy-windows'; port=3000; routingFreeProviders=@('mac-mini-ollama'); imageInputEnabled=$true; shutdownTimeoutSeconds=45 }
    $configured | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $configPath -Encoding UTF8
    $configuredRuntime = Read-ChatbotRuntimeConfiguration -Path $configPath -ExpectedHome $fixtureHome -ExpectedDatabasePath $database
    Assert-True ($configuredRuntime.shutdownTimeoutSeconds -eq 45) 'Configured shutdown timeout was not parsed.'
    $windowsForTimeout = @{SystemRoot='C:\Windows';MachinePath='C:\Windows\System32';UserProfile='C:\Users\Fixture';AppData='C:\Users\Fixture\AppData\Roaming';LocalAppData='C:\Users\Fixture\AppData\Local'}
    $timeoutEnvironment = New-ChatbotNodeEnvironment -Configuration $configuredRuntime -WindowsEnvironment $windowsForTimeout -PersistentValues @{} -CredentialReferences @() -NodeExecutable 'C:\Program Files\nodejs\node.exe'
    Assert-True ($timeoutEnvironment.CHATBOT_SHUTDOWN_TIMEOUT_MS -eq '45000') 'Configured timeout did not reach the Node environment.'
    $config | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $configPath -Encoding UTF8
    $refs = @(Get-ChatbotEnvironmentCredentialReferences -ChatbotHome $root -Configuration $valid)
    Assert-True (($refs -join ',') -eq 'CHATBOT_TEST_MCP_KEY,CHATBOT_TEST_PROVIDER_KEY,CHATBOT_TEST_SEARCH_KEY') 'Credential reference names were not collected exactly.'

    $optionalConnections = @{version=1;revision=0;defaultId='mac-mini-ollama';connections=@(@{id='mac-mini-ollama';adapter='ollama'})}
    $optionalExtensions = @{version=1;revision=0}
    $optionalConnections | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $connectionsPath -Encoding UTF8
    $optionalExtensions | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $extensionsPath -Encoding UTF8
    $optionalRefs = @(Get-ChatbotEnvironmentCredentialReferences -ChatbotHome $root -Configuration $valid)
    Assert-True ($optionalRefs.Count -eq 0) 'Omitted connection credentialRef and optional extensions were rejected.'
    @{version=1;revision=0;search=@{enabled=$false};mcp=@(@{id='fixture'})} | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $extensionsPath -Encoding UTF8
    $optionalRefs = @(Get-ChatbotEnvironmentCredentialReferences -ChatbotHome $root -Configuration $valid)
    Assert-True ($optionalRefs.Count -eq 0) 'Omitted search or MCP credentialRef was rejected.'
    '{' | Set-Content -LiteralPath $connectionsPath -Encoding UTF8
    Assert-Throws { Get-ChatbotEnvironmentCredentialReferences -ChatbotHome $root -Configuration $valid } 'Malformed connections JSON accepted.'
    $optionalConnections | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $connectionsPath -Encoding UTF8
    '{' | Set-Content -LiteralPath $extensionsPath -Encoding UTF8
    Assert-Throws { Get-ChatbotEnvironmentCredentialReferences -ChatbotHome $root -Configuration $valid } 'Malformed extensions JSON accepted.'
    $optionalExtensions | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $extensionsPath -Encoding UTF8
    @{version=1;revision=0;search=@{credentialRef='env:CHATBOT_TEST_SEARCH_KEY'};mcp=@()} | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $extensionsPath -Encoding UTF8
    @{version=1;revision=0;defaultId='mac-mini-ollama';connections=@(@{id='mac-mini-ollama';adapter='ollama';credentialRef=$null})} | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $connectionsPath -Encoding UTF8

    $windows = @{SystemRoot='C:\Windows';MachinePath='C:\Windows\System32';UserProfile='C:\Users\Fixture';AppData='C:\Users\Fixture\AppData\Roaming';LocalAppData='C:\Users\Fixture\AppData\Local'}
    $credentials = @{
        CHATBOT_TEST_PROVIDER_KEY='synthetic-provider-secret'
        CHATBOT_TEST_SEARCH_KEY='synthetic-search-secret'
        CHATBOT_TEST_MCP_KEY='synthetic-mcp-secret'
        CHATBOT_OPENAI_RESPONSES_ENABLED='0'
        CHATBOT_IMAGE_MAX_BYTES='7340032'
        CHATBOT_IMAGE_QUOTA_BYTES='67108864'
        CHATBOT_LLAMA_EXECUTABLE='C:\AI\runtime\llama-server.exe'
    }
    $environment = New-ChatbotNodeEnvironment -Configuration $valid -WindowsEnvironment $windows -PersistentValues $credentials -CredentialReferences $refs -NodeExecutable 'C:\Program Files\nodejs\node.exe'
    Assert-True ($environment.CHATBOT_HOME -eq $fixtureHome -and $environment.CHATBOT_DB_PATH -eq $database -and $environment.CHATBOT_STORAGE_MODE -eq 'legacy-windows' -and $environment.CHATBOT_PORT -eq '3000') 'Approved runtime settings were not applied.'
    Assert-True ($environment.CHATBOT_ROUTING_FREE_PROVIDERS -eq 'mac-mini-ollama' -and $environment.CHATBOT_IMAGE_INPUT_ENABLED -eq 'true') 'Routing or image settings were not applied.'
    Assert-True ($environment.CHATBOT_SHUTDOWN_TIMEOUT_MS -eq '30000') 'Default shutdown timeout was not passed to Node.'
    Assert-True (-not $environment.ContainsKey('CODEX_SANDBOX') -and -not $environment.ContainsKey('OPENAI_API_KEY') -and $environment.CHATBOT_TEST_PROVIDER_KEY -eq 'synthetic-provider-secret') 'Environment was not limited to approved values.'
    Assert-True ($environment.PATH -notmatch 'Codex|Temp\\') 'Untrusted caller paths entered child PATH.'
    Assert-True ($environment.CHATBOT_OPENAI_RESPONSES_ENABLED -eq '0') 'Approved provider gate was not retained.'
    Assert-True ($environment.CHATBOT_IMAGE_MAX_BYTES -eq '7340032' -and $environment.CHATBOT_IMAGE_QUOTA_BYTES -eq '67108864' -and $environment.CHATBOT_LLAMA_EXECUTABLE -eq 'C:\AI\runtime\llama-server.exe') 'Existing non-secret runtime settings were not retained.'

    $bad = ConvertFrom-Json (ConvertTo-Json $config); $bad.schemaVersion=2; $badPath=Join-Path $root 'bad.json'; $bad | ConvertTo-Json | Set-Content -LiteralPath $badPath -Encoding UTF8
    Assert-Throws { Read-ChatbotRuntimeConfiguration -Path $badPath -ExpectedHome $fixtureHome -ExpectedDatabasePath $database } 'Version mismatch accepted.'
    foreach ($invalidTimeout in @(4,301,'30')) {
        $bad=ConvertFrom-Json (ConvertTo-Json $config); $bad | Add-Member -NotePropertyName shutdownTimeoutSeconds -NotePropertyValue $invalidTimeout -Force; $bad | ConvertTo-Json | Set-Content -LiteralPath $badPath -Encoding UTF8
        Assert-Throws { Read-ChatbotRuntimeConfiguration -Path $badPath -ExpectedHome $fixtureHome -ExpectedDatabasePath $database } 'Invalid shutdown timeout accepted.'
    }
    Assert-Throws { Read-ChatbotRuntimeConfiguration -Path (Join-Path $root 'missing.json') -ExpectedHome $fixtureHome -ExpectedDatabasePath $database } 'Missing config accepted.'
    $malformed=Join-Path $root 'malformed.json'; Set-Content -LiteralPath $malformed -Value '{' -Encoding UTF8
    Assert-Throws { Read-ChatbotRuntimeConfiguration -Path $malformed -ExpectedHome $fixtureHome -ExpectedDatabasePath $database } 'Malformed config accepted.'
    $bad=ConvertFrom-Json (ConvertTo-Json $config); $bad.databasePath='C:\Fixture\other.db'; $bad | ConvertTo-Json | Set-Content -LiteralPath $badPath -Encoding UTF8
    Assert-Throws { Read-ChatbotRuntimeConfiguration -Path $badPath -ExpectedHome $fixtureHome -ExpectedDatabasePath $database } 'Unexpected database path accepted.'
    $bad=ConvertFrom-Json (ConvertTo-Json $config); $bad | Add-Member -NotePropertyName apiKey -NotePropertyValue 'must-not-be-accepted'; $bad | ConvertTo-Json | Set-Content -LiteralPath $badPath -Encoding UTF8
    Assert-Throws { Read-ChatbotRuntimeConfiguration -Path $badPath -ExpectedHome $fixtureHome -ExpectedDatabasePath $database } 'Unknown or secret config property accepted.'
    $bad=ConvertFrom-Json (ConvertTo-Json $config); $bad.routingFreeProviders=@('cloud-fixture'); $bad | ConvertTo-Json | Set-Content -LiteralPath $configPath -Encoding UTF8
    $badConfig=Read-ChatbotRuntimeConfiguration -Path $configPath -ExpectedHome $fixtureHome -ExpectedDatabasePath $database
    Assert-Throws { Get-ChatbotEnvironmentCredentialReferences -ChatbotHome $root -Configuration $badConfig } 'Non-Ollama routing provider accepted.'
    $credentialError=''; try { New-ChatbotNodeEnvironment -Configuration $valid -WindowsEnvironment $windows -PersistentValues @{} -CredentialReferences $refs -NodeExecutable 'C:\Program Files\nodejs\node.exe' | Out-Null } catch { $credentialError=$_.Exception.Message }
    Assert-True ($credentialError.Contains('CHATBOT_TEST_MCP_KEY') -and $credentialError -notmatch 'synthetic-') 'Credential failure was not sanitized.'
    Assert-Throws { New-ChatbotNodeEnvironment -Configuration $valid -WindowsEnvironment $windows -PersistentValues $credentials -CredentialReferences $refs -NodeExecutable 'relative\node.exe' } 'Relative Node path accepted.'
    $badValues=$credentials.Clone();$badValues.CHATBOT_IMAGE_MAX_BYTES='999999999';Assert-Throws { New-ChatbotNodeEnvironment -Configuration $valid -WindowsEnvironment $windows -PersistentValues $badValues -CredentialReferences $refs -NodeExecutable 'C:\Program Files\nodejs\node.exe' } 'Invalid image limit accepted.'

    Assert-ChatbotPortFree -Port 3000 -ListenerProvider { @() }
    Assert-Throws { Assert-ChatbotPortFree -Port 3000 -ListenerProvider { @([pscustomobject]@{Port=3000}) } } 'Occupied port accepted.'
    Assert-Throws { Assert-ChatbotPortFree -Port 3000 -ListenerProvider { throw 'private provider detail' } } 'Unverifiable listener state accepted.'
    $launcher = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\scripts\Start-ManagedChatbotNode.ps1') -Raw
    Assert-True ($launcher.Contains("ParameterSetName='Legacy'") -and $launcher.Contains("ParameterSetName='Config'") -and $launcher.Contains('[switch]$MigrationBackupVerified') -and $launcher.Contains('savedEnvironment.Keys') -and $launcher.Contains('controlledEnvironment.Keys') -and $launcher.Contains('Assert-ChatbotPortFree') -and $launcher.Contains('& $node $entry')) 'Legacy launcher, clean environment, port protection, foreground execution, or backup gate compatibility was removed.'

    Write-Output "PASS: $count isolated startup configuration and environment checks; Node server was not launched."
} finally {
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
