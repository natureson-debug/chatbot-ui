$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot '..\scripts\ManagedChatbotStartup.psm1') -Force
$assertions = 0
function Assert-True([bool]$Condition, [string]$Message) { if (-not $Condition) { throw $Message }; $script:assertions++ }

# Reproduce production's scope distribution: user-folder variables exist only
# in the process, while PATH exists in both scopes and only Machine PATH is used.
$fixture = Resolve-ChatbotWindowsRuntimeEnvironment `
    -ProcessEnvironment @{ SystemRoot='C:\Windows'; USERPROFILE='C:\Users\Fixture'; APPDATA='C:\Users\Fixture\Roaming'; LOCALAPPDATA='C:\Users\Fixture\Local'; ProgramW6432='C:\UntrustedInheritedPath'; Path='C:\ParentOnly' } `
    -MachineEnvironment @{ Path='C:\Windows\System32;C:\Tools' } `
    -FolderValues @{ProgramW6432='C:\Program Files'} `
    -SystemDirectory 'C:\Windows\System32'
foreach ($name in @('SystemRoot','UserProfile','AppData','LocalAppData','MachinePath')) {
    Assert-True (-not [string]::IsNullOrWhiteSpace([string]$fixture[$name])) "Fixture failed to resolve $name."
}
Assert-True ($fixture.MachinePath -eq 'C:\Windows\System32;C:\Tools') 'Machine PATH did not remain the source.'
Assert-True ($fixture.MachinePath -notmatch 'ParentOnly') 'Parent process PATH leaked into controlled runtime PATH.'
Assert-True ($fixture.ProgramW6432 -eq 'C:\Program Files') 'Explicitly allowlisted Windows ProgramW6432 was not resolved.'

$configuration = @{ chatbotHome='C:\AI'; databasePath='C:\AI\chatbot-ui\data\chatbot.db'; storageMode='legacy-windows'; port=3000; routingFreeProviders=@(); imageInputEnabled=$true }
$built = New-ChatbotNodeEnvironment -Configuration $configuration -WindowsEnvironment $fixture -PersistentValues @{} -CredentialReferences @() -NodeExecutable 'C:\Program Files\nodejs\node.exe'
Assert-True ($built.PATH -like '*C:\Tools*' -and $built.PATH -notmatch 'ParentOnly') 'Controlled child PATH is incorrect.'
Assert-True ($built.ProgramW6432 -eq 'C:\Program Files') 'ProgramW6432 was not passed to the controlled child environment.'
Assert-True ($built.CHATBOT_SHUTDOWN_TIMEOUT_MS -eq '30000') 'Missing optional timeout did not use the safe 30 second default.'

$missing = $fixture.Clone(); $missing.LocalAppData = ''
$message = ''
try { New-ChatbotNodeEnvironment -Configuration $configuration -WindowsEnvironment $missing -PersistentValues @{} -CredentialReferences @() -NodeExecutable 'C:\Program Files\nodejs\node.exe' | Out-Null }
catch { $message = $_.Exception.Message }
Assert-True ($message -match 'LocalAppData' -and $message -notmatch 'C:\\Users') 'Missing-variable diagnostic was not sanitized or actionable.'
$invalid = $fixture.Clone(); $invalid.AppData = 'relative\Roaming'
$message = ''
try { New-ChatbotNodeEnvironment -Configuration $configuration -WindowsEnvironment $invalid -PersistentValues @{} -CredentialReferences @() -NodeExecutable 'C:\Program Files\nodejs\node.exe' | Out-Null }
catch { $message = $_.Exception.Message }
Assert-True ($message -match 'AppData' -and $message -notmatch 'relative') 'Invalid-path diagnostic exposed a value or missed the variable name.'

# Read the real Windows scopes/APIs on this host without injecting any values.
$actual = Get-ChatbotWindowsRuntimeEnvironment
$actualBuilt = New-ChatbotNodeEnvironment -Configuration $configuration -WindowsEnvironment $actual -PersistentValues @{} -CredentialReferences @() -NodeExecutable 'C:\Program Files\nodejs\node.exe'
Assert-True ($actualBuilt.ContainsKey('SystemRoot') -and $actualBuilt.ContainsKey('PATH')) 'Actual host environment construction failed.'
$actualBuilt.Clear()
Write-Output "PASS: $assertions runtime-environment assertions; actual host API collection passed; no values displayed."
