[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'ManagedChatbotStartup.psm1') -Force
$node = 'C:\Program Files\nodejs\node.exe'
if (-not (Test-Path -LiteralPath $node -PathType Leaf)) { throw 'Approved Node executable is unavailable.' }
$environment = Get-ChatbotWindowsRuntimeEnvironment
$configuration = @{ chatbotHome='C:\AI'; databasePath='C:\AI\chatbot-ui\data\chatbot.db'; storageMode='legacy-windows'; port=3000; routingFreeProviders=@(); imageInputEnabled=$true }
$childEnvironment = New-ChatbotNodeEnvironment -Configuration $configuration -WindowsEnvironment $environment -PersistentValues @{} -CredentialReferences @() -NodeExecutable $node
$environmentFile = Join-Path ([IO.Path]::GetTempPath()) ('chatbot-gpu-environment-' + [guid]::NewGuid().ToString('N') + '.json')
$bootstrapFile = Join-Path ([IO.Path]::GetTempPath()) ('chatbot-gpu-probe-' + [guid]::NewGuid().ToString('N') + '.cjs')
try {
    $childEnvironment | ConvertTo-Json -Compress | Set-Content -LiteralPath $environmentFile -Encoding UTF8
    $bootstrap = @'
const fs=require('node:fs'),{spawnSync}=require('node:child_process');
let env;try{env=JSON.parse(fs.readFileSync(process.argv[2],'utf8').replace(/^\uFEFF/,''));}catch{console.error('GPU_ENVIRONMENT_INVALID');process.exit(2);}
const modulePath=process.argv[3];
const worker="const t=require(process.argv[1]);t.readGpu({environment:process.env}).then(s=>{const n=t.parseGpu(s).length;console.log('GPU_PROBE_PASS:'+n)}).catch(e=>{console.error('GPU_PROBE_FAIL:'+(e.diagnosticCode||'UNCLASSIFIED'));process.exitCode=1})";
const r=spawnSync(process.execPath,['-e',worker,modulePath],{env,encoding:'utf8',timeout:10000,windowsHide:true});
const result=(r.stdout||'').trim(),failure=(r.stderr||'').trim();
if(r.status===0&&/^GPU_PROBE_PASS:\d+$/.test(result)){console.log('Managed-environment GPU probe passed: '+result.slice('GPU_PROBE_PASS:'.length)+' device(s).');process.exit(0);}
const match=/GPU_PROBE_FAIL:(ETIMEDOUT|ENOENT|EACCES|PROCESS_KILLED|NVML_INITIALIZATION_FAILED|NVML_VERSION_MISMATCH|NVIDIA_DRIVER_COMMUNICATION_FAILED|NO_DEVICES|NONZERO_EXIT_-?\d+|PROCESS_FAILED|UNCLASSIFIED)/.exec(failure);
console.error('Managed-environment GPU probe failed: '+(match?match[1]:'PROBE_FAILED'));process.exit(1);
'@
    Set-Content -LiteralPath $bootstrapFile -Value $bootstrap -Encoding UTF8
    $result = & $node $bootstrapFile $environmentFile (Join-Path $PSScriptRoot '..\core\admin-telemetry.js')
    if ($LASTEXITCODE -ne 0) { throw 'Managed-environment GPU probe failed; see sanitized status above.' }
    Write-Output $result
} finally {
    $childEnvironment.Clear()
    Remove-Item -LiteralPath $environmentFile -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $bootstrapFile -Force -ErrorAction SilentlyContinue
}
