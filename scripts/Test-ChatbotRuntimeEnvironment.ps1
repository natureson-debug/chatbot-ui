[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'ManagedChatbotStartup.psm1') -Force
$environment = Get-ChatbotWindowsRuntimeEnvironment
$configuration = @{
    chatbotHome='C:\AI'
    databasePath='C:\AI\chatbot-ui\data\chatbot.db'
    storageMode='legacy-windows'
    port=3000
    routingFreeProviders=@()
    imageInputEnabled=$true
}
$nodeEnvironment = New-ChatbotNodeEnvironment `
    -Configuration $configuration `
    -WindowsEnvironment $environment `
    -PersistentValues @{} `
    -CredentialReferences @() `
    -NodeExecutable 'C:\Program Files\nodejs\node.exe'
$nodeEnvironment.Clear()
Write-Output 'Runtime environment construction passed. Node server not launched; no listener or process was changed.'
