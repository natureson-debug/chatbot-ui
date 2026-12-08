$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$temporaryRoot = Join-Path ([IO.Path]::GetTempPath()) ('chatbot-launcher-preflight-' + [guid]::NewGuid().ToString('N'))
$assertions = 0
function Assert-True([bool]$Condition, [string]$Message) { if (-not $Condition) { throw $Message }; $script:assertions++ }

function New-Fixture([string[]]$EnvironmentReferences, [hashtable]$CredentialValues) {
    $caseRoot = Join-Path $temporaryRoot ([guid]::NewGuid().ToString('N'))
    $fixtureHome = Join-Path $caseRoot 'home'
    $project = Join-Path $fixtureHome 'chatbot-ui'
    $configDirectory = Join-Path $fixtureHome 'config'
    $database = Join-Path $project 'data\chatbot.db'
    $runtimeConfig = Join-Path $caseRoot 'chatbot-runtime.json'
    $node = (Get-Command node.exe -ErrorAction Stop).Source
    New-Item -ItemType Directory -Path (Join-Path $project 'scripts') -Force | Out-Null
    New-Item -ItemType Directory -Path $configDirectory -Force | Out-Null
    New-Item -ItemType Directory -Path (Split-Path $database) -Force | Out-Null
    $marker = Join-Path $caseRoot 'server-launched.marker'
    $markerLiteral = ConvertTo-Json -InputObject $marker -Compress
    Set-Content -LiteralPath (Join-Path $project 'server.js') -Value "require('node:fs').writeFileSync($markerLiteral,'launched');" -Encoding UTF8
    Copy-Item -LiteralPath (Join-Path $repo 'scripts\check-managed-node-db.cjs') -Destination (Join-Path $project 'scripts\check-managed-node-db.cjs')
    $dbCreator = Join-Path $caseRoot 'create-db.cjs'
    Set-Content -LiteralPath $dbCreator -Value @'
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(process.argv[2]);
db.exec('CREATE TABLE chats(id TEXT PRIMARY KEY,title TEXT,scroll_top INTEGER,user_id TEXT); CREATE TABLE messages(id INTEGER PRIMARY KEY,chat_id TEXT,role TEXT,content TEXT,telemetry_json TEXT); CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE sessions(token_hash TEXT,user_id TEXT);');
db.close();
'@ -Encoding UTF8
    & $node $dbCreator $database
    if ($LASTEXITCODE -ne 0) { throw 'Disposable database setup failed.' }

    $connections = @(
        @{ id='local'; adapter='llama.cpp'; credentialRef='local-api-key' },
        @{ id='protected'; adapter='deepseek-chat'; credentialRef='protected:deepseek' }
    )
    foreach ($reference in $EnvironmentReferences) {
        $suffix = $reference.ToLowerInvariant().Replace('_','-')
        $connections += @{ id=('env-' + $suffix); adapter='ollama'; credentialRef=('env:' + $reference) }
    }
    @{ version=1; revision=0; defaultId='local'; connections=$connections } |
        ConvertTo-Json -Depth 10 | Set-Content -LiteralPath (Join-Path $configDirectory 'chatbot-connections.json') -Encoding UTF8
    @{ version=1; revision=0; search=@{ credentialRef='protected:brave' }; mcp=@(@{ id='fixture'; credentialRef='protected:mcp' }) } |
        ConvertTo-Json -Depth 10 | Set-Content -LiteralPath (Join-Path $configDirectory 'chatbot-extensions.json') -Encoding UTF8
    @{ schemaVersion=1; chatbotHome=$fixtureHome; databasePath=$database; storageMode='legacy-windows'; port=3000; routingFreeProviders=@(); imageInputEnabled=$true } |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $runtimeConfig -Encoding UTF8

    # Execute a disposable copy of the actual launcher entry point. Only fixed paths,
    # registry reads, and the live port probe are substituted with fixture equivalents.
    $moduleSource = Get-Content -LiteralPath (Join-Path $repo 'scripts\ManagedChatbotStartup.psm1') -Raw
    $moduleSource = $moduleSource.Replace("[string]`$ExpectedHome = 'C:\AI'", "[string]`$ExpectedHome = '$fixtureHome'")
    $moduleSource = $moduleSource.Replace("[string]`$ExpectedDatabasePath = 'C:\AI\chatbot-ui\data\chatbot.db'", "[string]`$ExpectedDatabasePath = '$database'")
    Set-Content -LiteralPath (Join-Path $caseRoot 'ManagedChatbotStartup.psm1') -Value $moduleSource -Encoding UTF8

    $launcherSource = Get-Content -LiteralPath (Join-Path $repo 'scripts\Start-ManagedChatbotNode.ps1') -Raw
    $launcherSource = $launcherSource.Replace("`$project = 'C:\AI\chatbot-ui'", "`$project = '$project'")
    $launcherSource = $launcherSource.Replace("`$node = 'C:\Program Files\nodejs\node.exe'", "`$node = '$node'")
    $launcherSource = $launcherSource.Replace('Assert-ChatbotPortFree -Port 3000', 'Assert-ChatbotPortFree -Port 3000 -ListenerProvider { @() }')
    $fixtureWindows = "`$windowsEnvironment = @{ SystemRoot='C:\Windows'; MachinePath='C:\Windows\System32'; UserProfile='$caseRoot'; AppData='$caseRoot\AppData\Roaming'; LocalAppData='$caseRoot\AppData\Local'; COMPUTERNAME='FIXTURE'; NUMBER_OF_PROCESSORS='2'; PROCESSOR_ARCHITECTURE='AMD64'; PROCESSOR_IDENTIFIER='Fixture CPU'; ProgramData='C:\ProgramData'; ProgramFiles='C:\Program Files'; PUBLIC='C:\Users\Public' }"
    $launcherSource = $launcherSource.Replace('$windowsEnvironment = Get-ChatbotWindowsRuntimeEnvironment', $fixtureWindows)
    $userKeyIndex = $launcherSource.IndexOf('$userKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey(')
    $registryStart = if ($userKeyIndex -ge 0) { $launcherSource.LastIndexOf("`n", $userKeyIndex) + 1 } else { -1 }
    if ($registryStart -lt 0 -or -not $launcherSource.Contains($fixtureWindows)) { throw 'Unable to isolate launcher environment collection for fixture execution.' }
    $launcherSource = $launcherSource.Remove($registryStart, $launcherSource.IndexOf('$windowsEnvironment =', $registryStart) - $registryStart).Insert($registryStart, "        `$persistentValues = `$global:FixtureCredentialValues`r`n")
    $launcherPath = Join-Path $caseRoot 'Start-ManagedChatbotNode.ps1'
    Set-Content -LiteralPath $launcherPath -Value $launcherSource -Encoding UTF8
    return @{ Root=$caseRoot; Launcher=$launcherPath; Config=$runtimeConfig; Marker=$marker; CredentialValues=$CredentialValues }
}

function Invoke-FixturePreflight($Fixture) {
    $global:FixtureCredentialValues = $Fixture.CredentialValues
    try {
        $output = @(& $Fixture.Launcher -ConfigFile $Fixture.Config -PreflightOnly 2>&1)
        return @{ Passed=$true; Output=($output -join "`n") }
    } catch { return @{ Passed=$false; Output=$_.Exception.Message } }
    finally { $global:FixtureCredentialValues = $null }
}

try {
    New-Item -ItemType Directory -Path $temporaryRoot | Out-Null
    $cases = @(
        @{ Name='zero references'; References=@(); Values=@{}; ExpectedPass=$true },
        @{ Name='one environment reference'; References=@('CHATBOT_TEST_ONE'); Values=@{ CHATBOT_TEST_ONE='synthetic-one-secret' }; ExpectedPass=$true },
        @{ Name='multiple environment references'; References=@('CHATBOT_TEST_ONE','CHATBOT_TEST_TWO'); Values=@{ CHATBOT_TEST_ONE='synthetic-one-secret'; CHATBOT_TEST_TWO='synthetic-two-secret' }; ExpectedPass=$true },
        @{ Name='missing required environment credential'; References=@('CHATBOT_TEST_MISSING'); Values=@{}; ExpectedPass=$false }
    )
    foreach ($case in $cases) {
        $fixture = New-Fixture -EnvironmentReferences $case.References -CredentialValues $case.Values
        $result = Invoke-FixturePreflight $fixture
        if ($case.ExpectedPass) {
            Assert-True ($result.Passed -and $result.Output -match 'Preflight passed\. Server not launched\.') "$($case.Name) failed: $($result.Output)"
        } else {
            Assert-True (-not $result.Passed -and $result.Output -match 'CHATBOT_TEST_MISSING' -and $result.Output -notmatch 'synthetic-') "$($case.Name) was not rejected safely: $($result.Output)"
        }
        Assert-True (-not (Test-Path -LiteralPath $fixture.Marker)) "$($case.Name) launched server.js."
        Remove-Item -LiteralPath $fixture.Root -Recurse -Force
    }
    Write-Output "PASS: $assertions disposable launcher preflight assertions; server.js was never launched."
} finally {
    $global:FixtureCredentialValues = $null
    Remove-Item -LiteralPath $temporaryRoot -Recurse -Force -ErrorAction SilentlyContinue
}
