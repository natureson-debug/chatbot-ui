# Managed foreground Node startup (inactive)

This is a dedicated operator-console procedure, not a service or recovery supervisor.
It never adopts/stops existing processes, changes tasks, or starts llama.cpp.

## Persistent non-secret runtime configuration

The launcher accepts a strict version-1 JSON configuration. A non-secret example is
checked in at [`config/chatbot-runtime.example.json`](../config/chatbot-runtime.example.json);
the target production file remains `C:\AI\config\chatbot-runtime.json` and must be
created and ACL-reviewed separately. The schema pins `C:\AI`, the existing
`C:\AI\chatbot-ui\data\chatbot.db`, `legacy-windows`, and loopback port 3000. The
allowlist contains registered Ollama provider IDs only. Unknown properties, wrong
types, other database paths, malformed provider config, and missing provider IDs
fail closed.
The optional `shutdownTimeoutSeconds` setting controls how long active HTTP/inference
requests may drain before their connections are cancelled. It accepts 5–300 seconds
and defaults to 30 when omitted, so existing runtime configuration files need no edit.

The config file contains no credentials. Existing provider and extension files,
credential references, local API-key file and protected DPAPI credentials remain at
their existing locations. The launcher discovers `env:CHATBOT_*` reference names
without logging values, then obtains only those values and the existing OpenAI/DeepSeek
feature gates from the current user's or machine's persistent Windows environment
registry. Conflicting values or missing referenced credentials stop startup. Values
are held only in memory and passed through the process environment, never arguments
or logs. Current production provider/extension configuration inspection found no
`env:` credential references; it uses `local-api-key` and protected references. This
does not establish ACL or DPAPI availability for another Windows account.
Optional existing feature gates (`CHATBOT_OPENAI_RESPONSES_ENABLED`,
`CHATBOT_DEEPSEEK_ENABLED`), image limits, and `CHATBOT_LLAMA_EXECUTABLE` are retained
only when present as persistent user/machine environment values. They are not
accepted from the runtime JSON. Missing environment-backed credential references
fail closed; disabled optional gates remain disabled.

Config mode constructs a clean child environment from Windows runtime locations,
approved persistent credential sources, and the validated config. It does not pass
through inherited Codex or caller environment variables. The process keeps the same
foreground console and direct Ctrl+C shutdown behavior. The legacy `-DatabasePath`
parameter set remains available with its prior environment behavior for compatibility;
use config mode for the isolated production environment.

The single config-mode command is:

```powershell
& 'C:\AI\chatbot-ui\scripts\Start-ManagedChatbotNode.ps1' `
  -ConfigFile 'C:\AI\config\chatbot-runtime.json' -MigrationBackupVerified
```

`-MigrationBackupVerified` remains required before loading `server.js`, because normal
startup can apply schema migrations. The supplied expected command without that
switch intentionally remains a preflight-only failure; the safeguard is not inferred
or persisted in the config file. `-PreflightOnly` validates the config, existing DB,
port and environment without launching Node. The config file and its parent should be
writable only by the intended operator and administrators/SYSTEM; no credential
values belong in it.

## Resolve active database first

The version-1 config requires the verified production database path and legacy
Windows storage mode. Before activation, verify the active database path against the
current Node process using the established read-only process-handle procedure; do
not rely on an old PID or file existence. The launcher then checks the existing DB
read-only, including schema and `quick_check`, before loading `server.js`. It does
not initialize a replacement. Attachments remain at the installation-relative
`C:\AI\chatbot-ui\data\attachments` path.

## Maintenance handover

1. Establish the active DB handle path, original console, intended production account,
   and secure credential-source availability. Config mode obtains environment-backed
   credential values only from persistent user/machine environment entries named by
   provider references; it does not inherit the caller environment.
2. Create a supported SQLite online backup of the verified database, run
   PRAGMA integrity_check, and create a separate disposable rehearsal copy.
   Do not copy a live main file without WAL or import db.js against live data.
3. Run the schema initializer only on the copy. Compare complete sorted records
   of all existing tables, including users, sessions, chats, messages and system
   logs; verify benchmark tables/indexes and integrity. Preserve the original backup.
4. Snapshot exact reviewed source (including uncommitted work) and startup settings.
   Verify previous-code compatibility with the additive schema on the copy.
5. Pause users. Ctrl+C once in the verified original Node console only. Require
   completed application-shutdown/databaseClosed, process exit and port release.
   If ownership or shutdown is uncertain, stop for a separately approved migration;
   no PID/name termination or adoption is provided.
6. In a dedicated non-elevated PowerShell console under the intended production
   account, run the config-mode command above only after approval. Do not copy secret
   values into the command line or config file.

Use `-PreflightOnly` on the config-mode command for checks without loading
`server.js`; port 3000 must still be free. Config mode uses absolute Node and server
paths, cwd `C:\AI\chatbot-ui`, explicit `CHATBOT_HOME`, the configured DB path and
port, and a clean environment. The legacy `-DatabasePath` parameter set remains
available and retains its prior environment behavior; it still requires
`-EnvironmentVerified`. The standalone read-only schema/quick_check helper does not
migrate or initialize. Actual application startup still runs migrations, hence the
backup/rehearsal gate.

Port checks are snapshots, not a lifetime mutex. Socket binding prevents two
listeners, but competing startup could initialize before bind failure. Exclude
other starts during maintenance. Keep this console/session open; logout/reboot,
window closure or crash can interrupt service. No automatic restart exists.

## Owned stop, validation and rollback

Stop only with Ctrl+C in this dedicated console. SIGINT (Ctrl+C), SIGBREAK
(Ctrl+Break on Windows), and SIGTERM enter the same idempotent shutdown flow. New
HTTP requests are refused while draining. Active requests get the configured drain
window; remaining connections are closed at its deadline so request abort handlers
can cancel provider work. SQLite closes only after HTTP closure, request completion,
and bounded background cleanup are confirmed. Shutdown logs contain only completion,
database-close status, and a sanitized reason. Require successful shutdown, process
exit, and released listener; do not close the console or force-terminate the process.

For routine managed-startup validation, omit `shutdownTimeoutSeconds` and confirm the
30-second default. A disposable maintenance test may set it to a shorter value (at
least 5 seconds) to exercise cancellation. Confirm Ctrl+C in the dedicated foreground
PowerShell console produces sanitized Draining and completion `application-shutdown`
records and releases the test listener before applying this procedure in production.

Verify identity/account, loopback port 3000, health, existing authentication and
benchmark admin/non-admin authorization. Do not run benchmarks.
On failure, gracefully stop only the new console's Node, restore the exact source
snapshot and the reviewed prior runtime-config file, then start through the same
procedure. Never automatically overwrite newer production data with the backup; DB
restoration needs separate review.

## Production acceptance record

Operator acceptance confirms that managed startup was activated successfully and
all five final live GUI acceptance checks passed. The launcher remains a foreground
console process; shutdown is through that console. No automatic text model routing
is implemented by this startup work.

The accepted runtime configuration is `C:\AI\config\chatbot-runtime.json`; the
repository contains only the non-secret example. The database remains
`C:\AI\chatbot-ui\data\chatbot.db`, attachments remain under
`C:\AI\chatbot-ui\data\attachments`, and the configured free-routing provider is
`mac-mini-ollama`. Do not infer that another Windows account can access existing
credentials or protected credentials from this acceptance.

## Verified operator commands

Run the launcher from a dedicated, non-elevated PowerShell process under the
approved account. `RemoteSigned` is process-scoped here and does not change User or
Machine execution policy:

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -Command "& { & 'C:\AI\chatbot-ui\scripts\Start-ManagedChatbotNode.ps1' -ConfigFile 'C:\AI\config\chatbot-runtime.json' -MigrationBackupVerified }"
```

With Chat activity paused, create a verified backup while Node remains running:

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File 'C:\AI\chatbot-ui\scripts\Backup-ChatbotProduction.ps1'
```

Validate runtime environment construction without launching Node or probing port
3000:

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File 'C:\AI\chatbot-ui\scripts\Test-ChatbotRuntimeEnvironment.ps1'
```

Validate GPU telemetry using the launcher's constructed environment. This runs the
fixed, read-only `nvidia-smi` query in a disposable Node child; it does not start or
stop the chatbot:

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File 'C:\AI\chatbot-ui\scripts\Test-ChatbotGpuMonitoring.ps1'
```

The GPU probe reports device count and sanitized status only. It creates temporary
probe files and removes them when complete. A failed probe is not evidence that the
chatbot backend itself is stopped.

## PowerShell process execution policy

The managed launcher imports a local PowerShell module. If execution policy blocks
the import, use a dedicated PowerShell process with `RemoteSigned`; do not change the
machine or user execution policy. `-ExecutionPolicy RemoteSigned` applies to that
PowerShell process only. For example, run the isolated startup tests with:

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File C:\AI\chatbot-ui\test\managed-node-startup-config.ps1
```

For a production preflight without launching Node:

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -Command "& { & 'C:\AI\chatbot-ui\scripts\Start-ManagedChatbotNode.ps1' -ConfigFile 'C:\AI\config\chatbot-runtime.json' -PreflightOnly }"
```

The preflight still requires the already approved runtime config, verified database,
valid provider/extension JSON, credential-reference availability, and a free port.
It does not start Node or alter persistent execution-policy settings.

### MP09B.1 live acceptance qualification

The operator reported successful managed startup, graceful Ctrl+C shutdown, process
exit and port release, plus post-restart health and GUI acceptance. SQLite integrity
was `ok` and foreign-key violations were zero. However, application shutdown
completion logs were not captured, so completion of every graceful cleanup step is
not independently confirmed. Treat the live shutdown result as operationally
accepted but retain this evidence gap; a controlled acceptance should capture the
sanitized Draining and completion records described above.
