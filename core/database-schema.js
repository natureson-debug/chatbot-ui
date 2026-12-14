'use strict';
// Shared schema for explicit initialization and existing-database migrations.
function initializeSchema(db) {
 db.exec('PRAGMA foreign_keys = ON;');
 db.exec('BEGIN IMMEDIATE');
 try {

db.exec(`
    CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        is_admin INTEGER NOT NULL DEFAULT 0
        CHECK (is_admin IN (0, 1))
    );
    
    CREATE TABLE IF NOT EXISTS chats (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        scroll_top INTEGER NOT NULL DEFAULT 0,
        conversation_kind TEXT NOT NULL DEFAULT 'standard'
            CHECK (conversation_kind IN ('standard', 'plugin-studio'))
    );

    CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        telemetry_json TEXT,
        FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
    );
    
    CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS user_settings (
        user_id TEXT PRIMARY KEY,
        system_prompt TEXT NOT NULL DEFAULT '',
        temperature REAL NOT NULL DEFAULT 0.7,
        max_tokens INTEGER NOT NULL DEFAULT 4096,
        thinking INTEGER NOT NULL DEFAULT 0
            CHECK (thinking IN (0, 1)),
        theme TEXT NOT NULL DEFAULT 'dark'
            CHECK (theme IN ('dark', 'light', 'normal-dark', 'normal-light')),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

`);

const userSettingsColumns = db.prepare(`
    PRAGMA table_info(user_settings)
`).all();

if (!userSettingsColumns.some((column) => column.name === "theme")) {
    db.exec(`
        ALTER TABLE user_settings
        ADD COLUMN theme TEXT NOT NULL DEFAULT 'dark'
            CHECK (theme IN ('dark', 'light', 'normal-dark', 'normal-light'))
    `);
}
// MP10B.1: legacy conversations remain Standard Chat. This additive column
// also validates all future writes, including callers outside the HTTP API.
{
    const columns = db.prepare('PRAGMA table_info(chats)').all();
    if (!columns.some(column => column.name === 'conversation_kind')) {
        db.exec(`ALTER TABLE chats ADD COLUMN conversation_kind TEXT NOT NULL DEFAULT 'standard'
            CHECK (conversation_kind IN ('standard', 'plugin-studio'))`);
    }
}

if (!userSettingsColumns.some(column=>column.name==='model_selection')) {
    db.exec('ALTER TABLE user_settings ADD COLUMN model_selection TEXT');
}

const userSettingsSql = db.prepare(`
    SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'user_settings'
`).get()?.sql || "";

if (!userSettingsSql.includes("'normal-dark'")) {
    db.exec(`
        ALTER TABLE user_settings RENAME TO user_settings_legacy;
        CREATE TABLE user_settings (
            user_id TEXT PRIMARY KEY,
            system_prompt TEXT NOT NULL DEFAULT '',
            temperature REAL NOT NULL DEFAULT 0.7,
            max_tokens INTEGER NOT NULL DEFAULT 4096,
            thinking INTEGER NOT NULL DEFAULT 0 CHECK (thinking IN (0, 1)),
            theme TEXT NOT NULL DEFAULT 'dark'
                CHECK (theme IN ('dark', 'light', 'normal-dark', 'normal-light')),
            model_selection TEXT,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        INSERT INTO user_settings (
            user_id, system_prompt, temperature, max_tokens, thinking, theme, model_selection
        )
        SELECT user_id, system_prompt, temperature, max_tokens, thinking, theme, model_selection
        FROM user_settings_legacy;
        DROP TABLE user_settings_legacy;
    `);
}

if (!db.prepare('PRAGMA table_info(user_settings)').all().some(c => c.name === 'routing_preferences')) {
    db.exec('ALTER TABLE user_settings ADD COLUMN routing_preferences TEXT');
}

const chatColumns = db.prepare(`
    PRAGMA table_info(chats)
`).all();

if (!chatColumns.some((column) => column.name === "user_id")) {
    db.exec(`
        ALTER TABLE chats
        ADD COLUMN user_id TEXT
        REFERENCES users(id)
    `);
}

const messageColumns = db.prepare(`
    PRAGMA table_info(messages)
`).all();

if (!messageColumns.some((column) => column.name === "display_content")) {
    db.exec(`
        ALTER TABLE messages
        ADD COLUMN display_content TEXT
    `);
}

// The revision migration is atomic and must succeed before this module loads.
{
    const columns = db.prepare("PRAGMA table_info(chats)").all();
    if (!columns.some((column) => column.name === "revision")) {
        db.exec(`
            ALTER TABLE chats ADD COLUMN revision INTEGER NOT NULL DEFAULT 0
            CHECK (typeof(revision) = 'integer' AND revision BETWEEN 0 AND 9007199254740991)
        `);
    }
    if (db.prepare(`
        SELECT 1 FROM chats WHERE revision IS NULL OR typeof(revision) != 'integer'
            OR revision < 0 OR revision > 9007199254740991 LIMIT 1
    `).get()) {
        throw new Error("Invalid stored chat revision");
    }
}
// chat-model-selection-v1: additive, transactional and idempotent. Existing
// explicit user defaults are copied once; NULL keeps legacy app-default behavior.
{
    const columns = db.prepare('PRAGMA table_info(chats)').all();
    const hadSelection = columns.some(column => column.name === 'model_selection');
    if (!hadSelection) db.exec('ALTER TABLE chats ADD COLUMN model_selection TEXT');
    if (!columns.some(column => column.name === 'model_selection_revision')) {
        db.exec(`ALTER TABLE chats ADD COLUMN model_selection_revision INTEGER NOT NULL DEFAULT 0
            CHECK (typeof(model_selection_revision)='integer' AND model_selection_revision BETWEEN 0 AND 9007199254740991)`);
    }
    if (!hadSelection) {
        db.exec(`UPDATE chats SET model_selection=(
            SELECT us.model_selection FROM user_settings AS us WHERE us.user_id=chats.user_id
        ) WHERE model_selection IS NULL AND user_id IS NOT NULL`);
    }
}
 // Additive OpenAI reliability/accounting migration; legacy rows stay unspecified.
 const responseColumns=db.prepare('PRAGMA table_info(messages)').all();
 if(!responseColumns.some(c=>c.name==='response_status'))db.exec('ALTER TABLE messages ADD COLUMN response_status TEXT');
 if(!responseColumns.some(c=>c.name==='response_request_id'))db.exec('ALTER TABLE messages ADD COLUMN response_request_id TEXT');
 db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS message_response_request ON messages(response_request_id) WHERE response_request_id IS NOT NULL;
 CREATE TABLE IF NOT EXISTS openai_safeguards (
  id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0,
  max_output_tokens INTEGER NOT NULL DEFAULT 1024, max_concurrent INTEGER NOT NULL DEFAULT 1,
  per_hour INTEGER NOT NULL DEFAULT 20, per_day INTEGER NOT NULL DEFAULT 100,
  estimated_daily_usd REAL
 );
 INSERT OR IGNORE INTO openai_safeguards(id) VALUES(1);
 CREATE TABLE IF NOT EXISTS openai_usage (
  request_id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, model_id TEXT NOT NULL,
  user_id TEXT NOT NULL, conversation_id TEXT NOT NULL, revision INTEGER NOT NULL,
  started_at INTEGER NOT NULL, finished_at INTEGER, status TEXT NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER, cached_input_tokens INTEGER,
  latency_ms REAL, provider_response_id TEXT
 );
 CREATE INDEX IF NOT EXISTS openai_usage_user_time ON openai_usage(user_id,started_at);`);
 db.exec(`CREATE TABLE IF NOT EXISTS deepseek_safeguards (
 id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0,
 max_output_tokens INTEGER NOT NULL DEFAULT 1024, max_concurrent INTEGER NOT NULL DEFAULT 1,
 per_hour INTEGER NOT NULL DEFAULT 20, per_day INTEGER NOT NULL DEFAULT 100, estimated_daily_usd REAL);
 INSERT OR IGNORE INTO deepseek_safeguards(id) VALUES(1);
 CREATE TABLE IF NOT EXISTS deepseek_usage (
 request_id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, model_id TEXT NOT NULL,
 user_id TEXT NOT NULL, conversation_id TEXT NOT NULL, revision INTEGER NOT NULL,
 started_at INTEGER NOT NULL, finished_at INTEGER, status TEXT NOT NULL,
 input_tokens INTEGER, output_tokens INTEGER, cached_input_tokens INTEGER,
 latency_ms REAL, provider_response_id TEXT);
 CREATE INDEX IF NOT EXISTS deepseek_usage_user_time ON deepseek_usage(user_id,started_at);`);
 db.exec(`CREATE TABLE IF NOT EXISTS system_events (
  event_id TEXT PRIMARY KEY CHECK(length(event_id) BETWEEN 1 AND 128),
  occurred_at TEXT NOT NULL CHECK(length(occurred_at) <= 32),
  severity TEXT NOT NULL CHECK(severity IN ('DEBUG','INFO','WARN','ERROR')),
  category TEXT NOT NULL CHECK(category IN ('AUTH','PROVIDER','CONFIG','RUNTIME','SYSTEM')),
  event_code TEXT NOT NULL CHECK(length(event_code) BETWEEN 1 AND 64),
  message TEXT NOT NULL CHECK(length(message) BETWEEN 1 AND 160),
  metadata_json TEXT CHECK(metadata_json IS NULL OR length(metadata_json) <= 2048),
  correlation_id TEXT CHECK(correlation_id IS NULL OR length(correlation_id) <= 128),
  actor_id TEXT CHECK(actor_id IS NULL OR length(actor_id) <= 128),
  provider_id TEXT CHECK(provider_id IS NULL OR length(provider_id) <= 128),
  outcome TEXT NOT NULL CHECK(outcome IN ('SUCCESS','FAILURE','DENIED','UNKNOWN'))
 );
 CREATE INDEX IF NOT EXISTS system_events_time ON system_events(occurred_at DESC, event_id);
 CREATE INDEX IF NOT EXISTS system_events_severity_time ON system_events(severity, occurred_at DESC);
 CREATE INDEX IF NOT EXISTS system_events_category_time ON system_events(category, occurred_at DESC);
 CREATE INDEX IF NOT EXISTS system_events_provider_time ON system_events(provider_id, occurred_at DESC);
 CREATE INDEX IF NOT EXISTS system_events_correlation ON system_events(correlation_id) WHERE correlation_id IS NOT NULL;`);
 db.exec(`CREATE TABLE IF NOT EXISTS llm_benchmarks (
  benchmark_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  target TEXT NOT NULL CHECK(target = 'local-llama'),
  configuration_json TEXT NOT NULL CHECK(length(configuration_json) <= 2048),
  created_at TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS llm_benchmark_runs (
  run_id TEXT PRIMARY KEY,
  benchmark_id TEXT NOT NULL REFERENCES llm_benchmarks(benchmark_id),
  status TEXT NOT NULL CHECK(status IN ('queued','running','completed','failed','cancelled')),
  created_at TEXT NOT NULL,
  finished_at TEXT,
  total_repetitions INTEGER NOT NULL,
  completed_repetitions INTEGER NOT NULL DEFAULT 0,
  model TEXT,
  hardware_json TEXT,
  error_category TEXT
 );
 CREATE INDEX IF NOT EXISTS llm_benchmark_runs_created ON llm_benchmark_runs(created_at DESC);
 CREATE UNIQUE INDEX IF NOT EXISTS llm_benchmark_one_active
  ON llm_benchmark_runs((1)) WHERE status IN ('queued','running');
 CREATE TABLE IF NOT EXISTS llm_benchmark_results (
  run_id TEXT NOT NULL REFERENCES llm_benchmark_runs(run_id) ON DELETE CASCADE,
  repetition INTEGER NOT NULL,
  phase TEXT NOT NULL CHECK(phase IN ('warmup','measurement')),
  status TEXT NOT NULL CHECK(status IN ('success','failed','cancelled')),
  input_tokens INTEGER,
  output_tokens INTEGER,
  duration_ms REAL,
  time_to_first_token_ms REAL,
  end_to_end_output_tokens_per_second REAL,
  prompt_tokens_per_second REAL,
  error_category TEXT,
  PRIMARY KEY(run_id, repetition)
 );
 CREATE INDEX IF NOT EXISTS llm_benchmark_results_run ON llm_benchmark_results(run_id, repetition);
 CREATE TABLE IF NOT EXISTS gpu_telemetry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sampled_at TEXT NOT NULL,
  sampled_at_unix_ms INTEGER NOT NULL,
  gpu_index INTEGER NOT NULL,
  gpu_uuid TEXT,
  gpu_name TEXT,
  driver TEXT,
  utilization_percent REAL,
  memory_used_mib REAL,
  memory_total_mib REAL,
  temperature_c REAL,
  power_w REAL,
  power_limit_w REAL,
  backend_state TEXT,
  backend_model TEXT,
  context_per_slot INTEGER,
  parallel_slots INTEGER,
  metrics_state TEXT,
  generated_tokens_per_second REAL,
  prompt_tokens_per_second REAL,
  active_requests INTEGER,
  CHECK (gpu_index >= -1 AND gpu_index < 16)
 );
 CREATE INDEX IF NOT EXISTS gpu_telemetry_time_idx ON gpu_telemetry(sampled_at_unix_ms DESC);
 CREATE INDEX IF NOT EXISTS gpu_telemetry_gpu_time_idx ON gpu_telemetry(gpu_index, sampled_at_unix_ms DESC);`);
 // MP10B.1 private plugin metadata registry. Definitions are stored as bounded
 // JSON and are never evaluated by this schema or registry implementation.
 db.exec(`
 CREATE TABLE IF NOT EXISTS chatbot_plugins (
  plugin_id TEXT PRIMARY KEY CHECK(length(plugin_id) BETWEEN 1 AND 80),
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility='private'),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 500),
  development_chat_id TEXT REFERENCES chats(id) ON DELETE SET NULL,
  active_version TEXT,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  modified_at TEXT NOT NULL,
  UNIQUE(plugin_id, owner_id)
 );
 CREATE INDEX IF NOT EXISTS chatbot_plugins_owner ON chatbot_plugins(owner_id, modified_at DESC);
 CREATE TABLE IF NOT EXISTS chatbot_plugin_versions (
  plugin_id TEXT NOT NULL REFERENCES chatbot_plugins(plugin_id) ON DELETE CASCADE,
  version TEXT NOT NULL CHECK(length(version) BETWEEN 1 AND 64),
  manifest_version INTEGER NOT NULL CHECK(manifest_version = 1),
  runtime_kind TEXT NOT NULL CHECK(runtime_kind IN ('declarative', 'isolated-executable')),
  manifest_json TEXT NOT NULL CHECK(length(manifest_json) <= 65536),
  definition_json TEXT NOT NULL CHECK(length(definition_json) <= 262144),
  manifest_hash TEXT NOT NULL CHECK(length(manifest_hash) = 64 AND manifest_hash NOT GLOB '*[^0-9a-f]*'),
  definition_hash TEXT NOT NULL CHECK(length(definition_hash) = 64 AND definition_hash NOT GLOB '*[^0-9a-f]*'),
  lifecycle_state TEXT NOT NULL DEFAULT 'Draft'
   CHECK(lifecycle_state IN ('Draft','Testing','Approved','Active','Disabled','Failed')),
  approved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  approved_at TEXT,
  approval_test_run_id TEXT,
  approval_evidence_hash TEXT CHECK(approval_evidence_hash IS NULL OR
   (length(approval_evidence_hash)=64 AND approval_evidence_hash NOT GLOB '*[^0-9a-f]*')),
  created_at TEXT NOT NULL,
  modified_at TEXT NOT NULL,
  PRIMARY KEY(plugin_id, version)
 );
 CREATE INDEX IF NOT EXISTS chatbot_plugin_versions_state ON chatbot_plugin_versions(plugin_id, lifecycle_state);
 CREATE TRIGGER IF NOT EXISTS chatbot_plugin_version_immutable
 BEFORE UPDATE OF version, manifest_version, runtime_kind, manifest_json, definition_json,
  manifest_hash, definition_hash ON chatbot_plugin_versions
 WHEN OLD.lifecycle_state <> 'Draft' OR NEW.lifecycle_state <> 'Draft'
 BEGIN SELECT RAISE(ABORT, 'plugin version content is immutable'); END;
 CREATE TRIGGER IF NOT EXISTS chatbot_plugin_active_version_retained
 BEFORE UPDATE OF lifecycle_state ON chatbot_plugin_versions
 WHEN OLD.lifecycle_state='Active' AND NEW.lifecycle_state<>'Active' AND EXISTS (
  SELECT 1 FROM chatbot_plugins p WHERE p.plugin_id=OLD.plugin_id AND p.active_version=OLD.version
 )
 BEGIN SELECT RAISE(ABORT, 'clear active plugin pointer before deactivation'); END;
 CREATE TRIGGER IF NOT EXISTS chatbot_plugin_active_version_not_deleted
 BEFORE DELETE ON chatbot_plugin_versions
 WHEN EXISTS (SELECT 1 FROM chatbot_plugins p WHERE p.plugin_id=OLD.plugin_id AND p.active_version=OLD.version)
 BEGIN SELECT RAISE(ABORT, 'active plugin version cannot be deleted'); END;
 CREATE TRIGGER IF NOT EXISTS chatbot_plugin_tested_version_not_deleted
 BEFORE DELETE ON chatbot_plugin_versions
 WHEN OLD.lifecycle_state <> 'Draft'
 BEGIN SELECT RAISE(ABORT, 'tested plugin version is immutable'); END;
 CREATE TRIGGER IF NOT EXISTS chatbot_plugin_active_version_valid
 BEFORE INSERT ON chatbot_plugins
 WHEN NEW.active_version IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM chatbot_plugin_versions v WHERE v.plugin_id=NEW.plugin_id
   AND v.version=NEW.active_version AND v.lifecycle_state='Active'
 )
 BEGIN SELECT RAISE(ABORT, 'active plugin version is invalid'); END;
 CREATE TRIGGER IF NOT EXISTS chatbot_plugin_active_version_update_valid
 BEFORE UPDATE OF active_version ON chatbot_plugins
 WHEN NEW.active_version IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM chatbot_plugin_versions v WHERE v.plugin_id=NEW.plugin_id
   AND v.version=NEW.active_version AND v.lifecycle_state='Active'
 )
 BEGIN SELECT RAISE(ABORT, 'active plugin version is invalid'); END;
 CREATE TRIGGER IF NOT EXISTS chatbot_plugin_version_state_valid
 BEFORE UPDATE OF lifecycle_state ON chatbot_plugin_versions
 WHEN NOT (
  OLD.lifecycle_state=NEW.lifecycle_state OR
  (OLD.lifecycle_state='Draft' AND NEW.lifecycle_state='Testing') OR
  (OLD.lifecycle_state='Testing' AND NEW.lifecycle_state IN ('Approved','Failed')) OR
  (OLD.lifecycle_state='Approved' AND NEW.lifecycle_state IN ('Active','Disabled')) OR
  (OLD.lifecycle_state='Active' AND NEW.lifecycle_state='Disabled') OR
  (OLD.lifecycle_state='Disabled' AND NEW.lifecycle_state='Active')
 )
 BEGIN SELECT RAISE(ABORT, 'invalid plugin lifecycle transition'); END;
 `);
 // Association is checked here as well as by the registry service, so a
 // plugin cannot be attached to another owner's or a standard conversation.
 db.exec(`CREATE TRIGGER IF NOT EXISTS chatbot_plugin_development_chat_valid
 BEFORE INSERT ON chatbot_plugins
 WHEN NEW.development_chat_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM chats c WHERE c.id=NEW.development_chat_id AND c.user_id=NEW.owner_id
   AND c.conversation_kind='plugin-studio'
 )
 BEGIN SELECT RAISE(ABORT, 'plugin development conversation is invalid'); END;`);
 require('./image-schema').migrate(db);
 db.exec('COMMIT');
 } catch(error) { if(db.isTransaction)db.exec('ROLLBACK'); throw error; }
}
module.exports={initializeSchema};
