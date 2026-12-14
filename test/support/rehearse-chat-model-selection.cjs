'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const APP_DB = 'C:\\AI\\chatbot-ui\\data\\chatbot.db';
const BACKUP_CHECKS = ['onlineBackupApi', 'databaseIntegrity', 'attachmentHashes', 'databaseReferences', 'configurationAllowlist'];
const IMAGE_REF = /\[Chatbot image: ([a-f0-9-]{36})\]/g;
const ATTACHMENT_REF = /\[Chatbot attachment: ([a-f0-9-]{36})\]/g;
const SECRET_FREE_REASONS = new Set([
    'INVALID_ARGUMENTS', 'UNSAFE_PATH', 'MANIFEST_INVALID', 'DATABASE_HASH_MISMATCH', 'ATTACHMENT_HASH_MISMATCH',
    'BACKUP_INTEGRITY_FAILED', 'BACKUP_FOREIGN_KEY_FAILED', 'UNEXPECTED_MIGRATED_SCHEMA', 'MIGRATION_FAILED',
    'MIGRATION_SCHEMA_FAILED', 'DATA_PRESERVATION_FAILED', 'BACKFILL_FAILED', 'IDEMPOTENCY_FAILED', 'BACKUP_CHANGED',
    'PLUGIN_SCHEMA_PARTIAL', 'PLUGIN_SCHEMA_INCOMPATIBLE', 'PLUGIN_SCHEMA_FAILED', 'CONVERSATION_KIND_FAILED'
]);
const DIAGNOSTIC_STAGES = new Set([
    'ARGUMENT_VALIDATION',
    'BACKUP_MANIFEST_VALIDATION', 'DATABASE_HASH_VERIFICATION', 'ATTACHMENT_VERIFICATION',
    'DISPOSABLE_DIRECTORY_CREATION', 'DATABASE_COPY', 'INITIAL_DATABASE_INTEGRITY',
    'SCHEMA_MIGRATION_EXECUTION', 'POST_MIGRATION_INTEGRITY', 'EXISTING_RECORD_COMPARISON',
    'MODEL_SELECTION_BACKFILL', 'PLUGIN_SCHEMA_CLASSIFICATION', 'PLUGIN_SCHEMA_VERIFICATION',
    'CONVERSATION_KIND_VERIFICATION', 'MIGRATION_IDEMPOTENCY', 'ORIGINAL_BACKUP_INTEGRITY'
]);
const PLUGIN_TABLE_COLUMNS = {
    chatbot_plugins: [
        ['plugin_id','TEXT',0,1,null],['owner_id','TEXT',1,0,null],['visibility','TEXT',1,0,"'private'"],
        ['name','TEXT',1,0,null],['description','TEXT',1,0,"''"],['development_chat_id','TEXT',0,0,null],
        ['active_version','TEXT',0,0,null],['deleted_at','TEXT',0,0,null],['created_at','TEXT',1,0,null],['modified_at','TEXT',1,0,null]
    ],
    chatbot_plugin_versions: [
        ['plugin_id','TEXT',1,1,null],['version','TEXT',1,2,null],['manifest_version','INTEGER',1,0,null],
        ['runtime_kind','TEXT',1,0,null],['manifest_json','TEXT',1,0,null],['definition_json','TEXT',1,0,null],
        ['manifest_hash','TEXT',1,0,null],['definition_hash','TEXT',1,0,null],['lifecycle_state','TEXT',1,0,"'Draft'"],
        ['approved_by','TEXT',0,0,null],['approved_at','TEXT',0,0,null],['approval_test_run_id','TEXT',0,0,null],
        ['approval_evidence_hash','TEXT',0,0,null],['created_at','TEXT',1,0,null],['modified_at','TEXT',1,0,null]
    ]
};
const PLUGIN_INDEXES = { chatbot_plugins_owner: ['owner_id','modified_at'], chatbot_plugin_versions_state: ['plugin_id','lifecycle_state'] };
const PLUGIN_TRIGGERS = {
    chatbot_plugin_version_immutable: ['before update of version','old.lifecycle_state <> \'draft\''],
    chatbot_plugin_active_version_retained: ['before update of lifecycle_state','old.lifecycle_state=\'active\''],
    chatbot_plugin_active_version_not_deleted: ['before delete on chatbot_plugin_versions','active plugin version cannot be deleted'],
    chatbot_plugin_tested_version_not_deleted: ['old.lifecycle_state <> \'draft\''],
    chatbot_plugin_active_version_valid: ['before insert on chatbot_plugins','new.active_version is not null'],
    chatbot_plugin_active_version_update_valid: ['before update of active_version on chatbot_plugins'],
    chatbot_plugin_version_state_valid: ['invalid plugin lifecycle transition'],
    chatbot_plugin_development_chat_valid: ['new.development_chat_id is not null','conversation_kind=\'plugin-studio\'']
};
function sha256(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
function contains(parent, child) {
    const rel = path.relative(parent, child);
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}
function parseArgs(argv) {
    const values = {};
    for (let i = 0; i < argv.length; i += 2) {
        const key = argv[i], value = argv[i + 1];
        if (!['--backup-dir', '--work-root'].includes(key) || !value || values[key]) throw new Error('INVALID_ARGUMENTS');
        values[key] = path.resolve(value);
    }
    if (Object.keys(values).length !== 2 || !path.isAbsolute(values['--backup-dir']) || !path.isAbsolute(values['--work-root'])) {
        throw new Error('INVALID_ARGUMENTS');
    }
    return { backupDir: values['--backup-dir'], workRoot: values['--work-root'] };
}
async function assertPlainPath(target, requireDirectory = false) {
    const absolute = path.resolve(target), parsed = path.parse(absolute);
    let current = parsed.root;
    for (const part of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
        current = path.join(current, part);
        const stat = await fs.lstat(current);
        if (stat.isSymbolicLink() || (current !== absolute && !stat.isDirectory())) throw new Error('UNSAFE_PATH');
    }
    const final = await fs.lstat(absolute);
    if (requireDirectory && !final.isDirectory()) throw new Error('UNSAFE_PATH');
    return final;
}
function parseManifest(value) {
    if (!value || value.schemaVersion !== 1 || value.complete !== true ||
        value.database?.file !== 'chatbot.db' || !Number.isSafeInteger(value.database?.size) || value.database.size <= 0 ||
        !/^[a-f0-9]{64}$/.test(value.database?.sha256 || '') || value.database.integrity !== 'ok' ||
        value.attachments?.referencesVerified !== true || !Array.isArray(value.attachments.files) ||
        value.attachments.fileCount !== value.attachments.files.length || !Number.isSafeInteger(value.attachments.databaseReferences) ||
        !value.checks || BACKUP_CHECKS.some(key => value.checks[key] !== 'passed')) throw new Error('MANIFEST_INVALID');
    return value;
}
function expectedAttachmentPaths(db) {
    const tables = new Set(tableNames(db)), result = new Set();
    const ownerPath = userId => `${sha256(Buffer.from(userId))}/`;
    if (tables.has('image_attachments')) {
        for (const row of db.prepare('SELECT user_id,storage_id FROM image_attachments').all()) {
            if (typeof row.user_id !== 'string' || typeof row.storage_id !== 'string' || !/^[a-f0-9-]{36}$/.test(row.storage_id)) throw new Error('BACKFILL_FAILED');
            result.add(`attachments/${ownerPath(row.user_id)}${row.storage_id}`);
        }
    }
    if (tables.has('messages') && tables.has('chats')) {
        if (!columns(db, 'chats').includes('user_id')) throw new Error('BACKFILL_FAILED');
        for (const row of db.prepare('SELECT m.content,c.user_id FROM messages AS m JOIN chats AS c ON c.id=m.chat_id').all()) {
            if (typeof row.content !== 'string') continue;
            IMAGE_REF.lastIndex = 0;
            for (const match of row.content.matchAll(IMAGE_REF)) {
                const binding = tables.has('image_attachments')
                    ? db.prepare('SELECT storage_id FROM image_attachments WHERE id=? AND user_id=?').get(match[1], row.user_id) : null;
                if (!binding || typeof row.user_id !== 'string') throw new Error('BACKFILL_FAILED');
                result.add(`attachments/${ownerPath(row.user_id)}${binding.storage_id}`);
            }
            ATTACHMENT_REF.lastIndex = 0;
            for (const match of row.content.matchAll(ATTACHMENT_REF)) {
                if (typeof row.user_id !== 'string') throw new Error('BACKFILL_FAILED');
                result.add(`attachments/${ownerPath(row.user_id)}${match[1]}`);
            }
        }
    }
    return result;
}
function verifyDatabaseAttachmentReferences(db, fileEntries, manifestReferenceCount) {
    const required = expectedAttachmentPaths(db), available = new Set(fileEntries.map(entry => entry.path));
    if (required.size !== manifestReferenceCount || [...required].some(file => !available.has(file))) throw new Error('BACKFILL_FAILED');
    return required.size;
}
async function verifyAttachmentManifest(backupDir, entries) {
    const expected = new Map();
    for (const entry of entries) {
        if (!entry || typeof entry.path !== 'string' || !entry.path.startsWith('attachments/') ||
            path.posix.normalize(entry.path) !== entry.path || entry.path.includes('..') ||
            !Number.isSafeInteger(entry.size) || entry.size < 0 || !/^[a-f0-9]{64}$/.test(entry.sha256 || '') || expected.has(entry.path)) {
            throw new Error('MANIFEST_INVALID');
        }
        expected.set(entry.path, entry);
    }
    const found = [];
    async function walk(dir, rel = '') {
        for (const entry of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
            const full = path.join(dir, entry.name), child = rel ? `${rel}/${entry.name}` : entry.name;
            const stat = await fs.lstat(full);
            if (stat.isSymbolicLink()) throw new Error('UNSAFE_PATH');
            if (stat.isDirectory()) await walk(full, child);
            else if (stat.isFile()) found.push(`attachments/${child}`);
            else throw new Error('UNSAFE_PATH');
        }
    }
    const attachmentDir = path.join(backupDir, 'attachments');
    await assertPlainPath(attachmentDir, true);
    await walk(attachmentDir);
    found.sort();
    if (found.length !== expected.size || found.some(file => !expected.has(file))) throw new Error('MANIFEST_INVALID');
    for (const file of found) {
        const full = path.join(backupDir, ...file.split('/'));
        const bytes = await fs.readFile(full), item = expected.get(file);
        if (bytes.length !== item.size || sha256(bytes) !== item.sha256) throw new Error('ATTACHMENT_HASH_MISMATCH');
    }
}
function tableNames(db) {
    return db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(row => row.name);
}
function columns(db, table) {
    return db.prepare(`PRAGMA table_info("${table.replaceAll('"', '""')}")`).all().map(row => row.name);
}
function rowsFor(db, table, selectedColumns) {
    const quote = value => `"${value.replaceAll('"', '""')}"`;
    const projection = selectedColumns?.length ? selectedColumns.map(quote).join(',') : '*';
    return db.prepare(`SELECT ${projection} FROM ${quote(table)}`).all().map(row => JSON.stringify(row)).sort();
}
function digestRows(rows) {
    const hash = crypto.createHash('sha256');
    for (const row of rows) hash.update(String(Buffer.byteLength(row))).update(':').update(row).update('\n');
    return hash.digest('hex');
}
function logicalSnapshot(db) {
    const tables = tableNames(db), snapshot = {};
    for (const table of tables) {
        const rows = rowsFor(db, table);
        snapshot[table] = { count: rows.length, sha256: digestRows(rows) };
    }
    return { tables, snapshot };
}
function originalDataSnapshot(db, originalTables, originalColumns) {
    const result = {};
    for (const table of originalTables) {
        const available = new Set(columns(db, table));
        if (originalColumns[table].some(column => !available.has(column))) throw new Error('DATA_PRESERVATION_FAILED');
        const rows = rowsFor(db, table, originalColumns[table]);
        result[table] = { count: rows.length, sha256: digestRows(rows) };
    }
    return result;
}
function assertEqualSnapshots(expected, actual) {
    if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error('DATA_PRESERVATION_FAILED');
}
function assertSelectionSchema(db) {
    const info = db.prepare('PRAGMA table_info(chats)').all();
    const model = info.find(row => row.name === 'model_selection');
    const revision = info.find(row => row.name === 'model_selection_revision');
    if (!model || model.type.toUpperCase() !== 'TEXT' || model.notnull !== 0 ||
        !revision || revision.type.toUpperCase() !== 'INTEGER' || revision.notnull !== 1 || String(revision.dflt_value) !== '0') {
        throw new Error('MIGRATION_SCHEMA_FAILED');
    }
}
function verifyBackfill(db) {
    let explicit = 0, nullSelections = 0;
    const rows = db.prepare(`SELECT c.model_selection,c.model_selection_revision,us.model_selection AS user_default
        FROM chats AS c LEFT JOIN user_settings AS us ON us.user_id=c.user_id`).all();
    for (const row of rows) {
        if (row.model_selection_revision !== 0) throw new Error('BACKFILL_FAILED');
        if (row.user_default !== null && row.user_default !== undefined) {
            if (row.model_selection !== row.user_default) throw new Error('BACKFILL_FAILED');
            explicit++;
        } else {
            if (row.model_selection !== null) throw new Error('BACKFILL_FAILED');
            nullSelections++;
        }
    }
    return { explicitDefaultChats: explicit, nullSelectionChats: nullSelections };
}
function integrity(db) {
    if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') throw new Error('BACKUP_INTEGRITY_FAILED');
    if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('BACKUP_FOREIGN_KEY_FAILED');
}
function sqliteSchemaHash(db) {
    const rows = db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all()
        .map(row => JSON.stringify(row));
    return digestRows(rows);
}
function columnDefinitions(db, table) {
    if (!tableNames(db).includes(table)) return null;
    return columns(db, table).map((name, index) => {
        const column = db.prepare(`PRAGMA table_info("${table.replaceAll('"', '""')}")`).all()[index];
        const defaultValue = column.dflt_value == null ? null :
            (/^(?:-?\d+(?:\.\d+)?|NULL|CURRENT_(?:TIME|DATE|TIMESTAMP))$/i.test(String(column.dflt_value))
                ? String(column.dflt_value) : '[redacted literal]');
        return { name: String(column.name).slice(0, 128), type: String(column.type || '').slice(0, 64),
            notNull: Number(column.notnull), default: defaultValue, primaryKey: Number(column.pk) };
    });
}
function preMigrationSchemaDetails(db) {
    const chats = columnDefinitions(db, 'chats');
    const settings = columnDefinitions(db, 'user_settings');
    const chatNames = new Set((chats || []).map(column => column.name));
    const settingsSelection = (settings || []).find(column => column.name === 'model_selection');
    const unexpectedAddedColumns = ['model_selection', 'model_selection_revision'].filter(name => chatNames.has(name));
    const missingRequiredColumns = settingsSelection ? [] : ['user_settings.model_selection'];
    const modifiedColumns = settingsSelection && (settingsSelection.type.toUpperCase() !== 'TEXT' || settingsSelection.notNull !== 0)
        ? [{ table: 'user_settings', name: 'model_selection', expected: { type: 'TEXT', notNull: 0 }, actual: settingsSelection }] : [];
    const tables = new Set(tableNames(db));
    const selectionApplied = chatNames.has('model_selection') && chatNames.has('model_selection_revision');
    const selectionPartial = chatNames.has('model_selection') !== chatNames.has('model_selection_revision');
    return {
        affectedTables: [
            { table: 'chats', expectedColumns: { model_selection: 'absent before chat-model-selection-v1', model_selection_revision: 'absent before chat-model-selection-v1' }, actualColumns: chats },
            { table: 'user_settings', expectedColumns: { model_selection: { type: 'TEXT', notNull: 0 } }, actualColumns: settings }
        ],
        differences: { unexpectedAddedColumns, missingRequiredColumns, modifiedColumns,
            removedColumns: { status: 'not-comparable-without-a-baseline-schema', names: [] } },
        relevantMigrations: [
            { identifier: 'legacy-schema-compatibility (unversioned)', detected: {
                userSettingsTheme: (settings || []).some(column => column.name === 'theme'),
                userSettingsModelSelection: Boolean(settingsSelection),
                userSettingsRoutingPreferences: (settings || []).some(column => column.name === 'routing_preferences'),
                chatUserId: chatNames.has('user_id'), messageDisplayContent: tableNames(db).includes('messages') &&
                    columns(db, 'messages').includes('display_content')
            } },
            { identifier: 'chat-revision (inline migration; no schema ledger)', detected: chatNames.has('revision') },
            { identifier: 'chat-model-selection-v1', detected: selectionApplied ? 'applied' : selectionPartial ? 'partial' : 'not-applied' },
            { identifier: 'openai-reliability/accounting (additive; no schema ledger)', detected: tables.has('openai_safeguards') || tables.has('openai_usage') },
            { identifier: 'deepseek-accounting (additive; no schema ledger)', detected: tables.has('deepseek_safeguards') || tables.has('deepseek_usage') },
            { identifier: 'system-events (additive; no schema ledger)', detected: tables.has('system_events') },
            { identifier: 'benchmark-schema (additive; no schema ledger)', detected: tables.has('llm_benchmarks') || tables.has('llm_benchmark_runs') },
            { identifier: 'gpu-telemetry (additive; no schema ledger)', detected: tables.has('gpu_telemetry') },
            { identifier: 'image_attachments-v1', detected: tables.has('image_attachments') }
        ],
        additionalMigrationsAppliedByRehearsal: []
    };
}
function classifySelectionSchema(db) {
    const chats = columnDefinitions(db, 'chats');
    const settings = columnDefinitions(db, 'user_settings');
    const chatByName = new Map((chats || []).map(column => [column.name, column]));
    const settingsByName = new Map((settings || []).map(column => [column.name, column]));
    const selected = chatByName.get('model_selection');
    const revision = chatByName.get('model_selection_revision');
    const defaultModel = settingsByName.get('model_selection');
    const textNullable = column => column?.type.toUpperCase() === 'TEXT' && column.notNull === 0 && column.default === null;
    const revisionValid = revision?.type.toUpperCase() === 'INTEGER' && revision.notNull === 1 && revision.default === '0';
    let classification;
    if (!selected && !revision && textNullable(defaultModel)) classification = 'unmigrated';
    else if (selected && !revision || revision && !selected) classification = 'partial';
    else if (textNullable(selected) && revisionValid && textNullable(defaultModel)) classification = 'fully-migrated';
    else classification = 'incompatible';

    const differences = { unexpectedAddedColumns: [], missingColumns: [], modifiedColumns: [], removedColumns: [] };
    if (classification === 'partial') {
        if (selected && !revision) differences.missingColumns.push('chats.model_selection_revision');
        if (revision && !selected) differences.missingColumns.push('chats.model_selection');
    }
    if (classification === 'unmigrated') differences.missingColumns.push('chats.model_selection', 'chats.model_selection_revision');
    if (selected && !textNullable(selected)) differences.modifiedColumns.push({ table: 'chats', name: 'model_selection', expected: { type: 'TEXT', notNull: 0, default: null }, actual: selected });
    if (revision && !revisionValid) differences.modifiedColumns.push({ table: 'chats', name: 'model_selection_revision', expected: { type: 'INTEGER', notNull: 1, default: '0' }, actual: revision });
    if (defaultModel && !textNullable(defaultModel)) differences.modifiedColumns.push({ table: 'user_settings', name: 'model_selection', expected: { type: 'TEXT', notNull: 0, default: null }, actual: defaultModel });
    if (!defaultModel) differences.missingColumns.push('user_settings.model_selection');

    const schema = preMigrationSchemaDetails(db);
    schema.classification = classification;
    schema.expectedDefinitions = {
        chats: {
            model_selection: { type: 'TEXT', notNull: 0, default: null },
            model_selection_revision: { type: 'INTEGER', notNull: 1, default: '0' }
        },
        user_settings: { model_selection: { type: 'TEXT', notNull: 0, default: null } }
    };
    schema.differences = { ...differences, baselineRemovedColumns: 'unverifiable-without-a-pre-migration-schema-snapshot' };
    return { classification, schema };
}

function registrySchemaDetails(db) {
    const names = new Set(tableNames(db));
    const objectNames = new Set(db.prepare("SELECT type,name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").all()
        .map(row => `${row.type}:${row.name}`));
    const presentTableCount = Object.keys(PLUGIN_TABLE_COLUMNS).filter(name => names.has(name)).length;
    const presentObjectCount = Object.keys(PLUGIN_INDEXES).filter(name => objectNames.has(`index:${name}`)).length +
        Object.keys(PLUGIN_TRIGGERS).filter(name => objectNames.has(`trigger:${name}`)).length;
    const whollyAbsent = presentTableCount === 0 && presentObjectCount === 0;
    const differences = { missingTables: [], missingColumns: [], unexpectedColumns: [], modifiedColumns: [], missingIndexes: [], modifiedIndexes: [], missingTriggers: [], modifiedTriggers: [], missingConstraints: [] };
    for (const [table, expected] of Object.entries(PLUGIN_TABLE_COLUMNS)) {
        if (!names.has(table)) { differences.missingTables.push(table); continue; }
        const actual = db.prepare(`PRAGMA table_info("${table}")`).all();
        for (let i = 0; i < expected.length; i++) {
            const [name, type, notNull, pk, defaultValue] = expected[i], column = actual[i];
            if (!column || column.name !== name) { differences.missingColumns.push(`${table}.${name}`); continue; }
            const actualDefault = column.dflt_value == null ? null : String(column.dflt_value);
            if (String(column.type).toUpperCase() !== type || Number(column.notnull) !== notNull || Number(column.pk) !== pk || actualDefault !== defaultValue) {
                differences.modifiedColumns.push({ table, name, expected: { type, notNull, primaryKey: pk, default: defaultValue }, actual: {
                    type: String(column.type || '').slice(0,64), notNull: Number(column.notnull), primaryKey: Number(column.pk),
                    default: actualDefault == null ? null : (actualDefault === defaultValue ? actualDefault : '[redacted literal]')
                } });
            }
        }
        if (actual.length > expected.length) for (const column of actual.slice(expected.length)) differences.unexpectedColumns.push(`${table}.${String(column.name).slice(0,128)}`);
    }
    for (const [name, expectedColumns] of Object.entries(PLUGIN_INDEXES)) {
        if (!objectNames.has(`index:${name}`)) { differences.missingIndexes.push(name); continue; }
        const actualColumns = db.prepare(`PRAGMA index_info("${name}")`).all().map(row => row.name);
        if (JSON.stringify(actualColumns) !== JSON.stringify(expectedColumns)) differences.modifiedIndexes.push(name);
    }
    const triggerSql = new Map(db.prepare("SELECT name,lower(sql) AS sql FROM sqlite_schema WHERE type='trigger'").all().map(row => [row.name, String(row.sql || '').replace(/\s+/g,' ')]));
    for (const [name, requiredParts] of Object.entries(PLUGIN_TRIGGERS)) {
        const sql = triggerSql.get(name);
        if (!sql) { differences.missingTriggers.push(name); continue; }
        if (requiredParts.some(part => !sql.includes(part))) differences.modifiedTriggers.push(name);
    }
    const tableSql = new Map(db.prepare("SELECT name,lower(sql) AS sql FROM sqlite_schema WHERE type='table'").all().map(row => [row.name, String(row.sql || '').replace(/\s+/g,' ')]));
    const constraintParts = {
        chatbot_plugins: ["check(length(plugin_id) between 1 and 80)", "check(visibility='private')", 'unique(plugin_id, owner_id)',
            'references users(id) on delete cascade', 'references chats(id) on delete set null'],
        chatbot_plugin_versions: ['check(manifest_version = 1)', "check(runtime_kind in ('declarative', 'isolated-executable'))",
            "check(lifecycle_state in ('draft','testing','approved','active','disabled','failed'))", 'primary key(plugin_id, version)',
            'check(length(manifest_json) <= 65536)', 'check(length(definition_json) <= 262144)',
            'references chatbot_plugins(plugin_id) on delete cascade', 'references users(id) on delete set null']
    };
    for (const [table, parts] of Object.entries(constraintParts)) {
        const sql = tableSql.get(table) || '';
        for (const part of parts) if (!sql.includes(part)) differences.missingConstraints.push(`${table}:${part.replace(/[^a-z0-9_]+/g,'_').slice(0,60)}`);
    }
    const hasDiff = Object.values(differences).some(items => items.length);
    const structuralDiff = differences.unexpectedColumns.length || differences.modifiedColumns.length || differences.modifiedIndexes.length || differences.modifiedTriggers.length || differences.missingConstraints.length;
    const classification = whollyAbsent ? 'unmigrated' : hasDiff ? (structuralDiff ? 'incompatible' : 'partial') : 'fully-migrated';
    return {
        classification,
        identifier: 'plugin-registry-v1',
        initializer: 'core/database-schema.js initializeSchema',
        schemaLedger: false,
        expected: { tables: Object.keys(PLUGIN_TABLE_COLUMNS), indexes: PLUGIN_INDEXES, triggers: Object.keys(PLUGIN_TRIGGERS) },
        actual: { tables: Object.keys(PLUGIN_TABLE_COLUMNS).filter(name => names.has(name)), indexes: Object.keys(PLUGIN_INDEXES).filter(name => objectNames.has(`index:${name}`)),
            triggers: Object.keys(PLUGIN_TRIGGERS).filter(name => objectNames.has(`trigger:${name}`)),
            columns: Object.fromEntries(Object.keys(PLUGIN_TABLE_COLUMNS).filter(name => names.has(name)).map(name => [name, columnDefinitions(db, name)])) },
        differences
    };
}

function assertPluginRegistrySchema(db) {
    const details = registrySchemaDetails(db);
    if (details.classification !== 'fully-migrated') {
        const error = new Error(details.classification === 'partial' ? 'PLUGIN_SCHEMA_PARTIAL' : 'PLUGIN_SCHEMA_INCOMPATIBLE');
        error.code = error.message; error.details = { schema: details }; throw error;
    }
    return details;
}

async function rehearse({ backupDir, workRoot }) {
    const state = { stage: 'BACKUP_MANIFEST_VALIDATION', disposableDir: null, disposableDb: null, db: null };
    try {
        await assertPlainPath(backupDir, true);
        await assertPlainPath(workRoot, true);
        if (contains(backupDir, workRoot) || contains(path.resolve(process.cwd()), workRoot) ||
            path.resolve(path.join(backupDir, 'chatbot.db')).toLowerCase() === APP_DB.toLowerCase()) throw new Error('UNSAFE_PATH');
        const manifestPath = path.join(backupDir, 'manifest.json');
        await assertPlainPath(manifestPath);
        const manifestBytes = await fs.readFile(manifestPath);
        const manifestSha256 = sha256(manifestBytes);
        const manifest = parseManifest(JSON.parse(manifestBytes.toString('utf8')));
        const sourceDb = path.join(backupDir, manifest.database.file);
        state.stage = 'DATABASE_HASH_VERIFICATION';
        await assertPlainPath(sourceDb);
        const sourceBytes = await fs.readFile(sourceDb);
        if (sourceBytes.length !== manifest.database.size || sha256(sourceBytes) !== manifest.database.sha256) throw new Error('DATABASE_HASH_MISMATCH');
        state.stage = 'ATTACHMENT_VERIFICATION';
        await verifyAttachmentManifest(backupDir, manifest.attachments.files);
        state.stage = 'ORIGINAL_BACKUP_INTEGRITY';
        const originalDb = new DatabaseSync(sourceDb, { readOnly: true });
        try {
            integrity(originalDb);
            verifyDatabaseAttachmentReferences(originalDb, manifest.attachments.files, manifest.attachments.databaseReferences);
        } finally { originalDb.close(); }

        state.stage = 'DISPOSABLE_DIRECTORY_CREATION';
        const disposableDir = path.join(workRoot, `chat-model-selection-rehearsal-${crypto.randomUUID()}`);
        if (contains(backupDir, disposableDir) || disposableDir.toLowerCase() === APP_DB.toLowerCase()) throw new Error('UNSAFE_PATH');
        await fs.mkdir(disposableDir, { recursive: false });
        state.disposableDir = disposableDir;
        const disposableDb = path.join(disposableDir, 'chatbot.db');
        state.disposableDb = disposableDb;
        state.stage = 'DATABASE_COPY';
        await fs.copyFile(sourceDb, disposableDb, require('node:fs').constants.COPYFILE_EXCL);
        state.db = new DatabaseSync(disposableDb);
        const db = state.db;
        state.stage = 'INITIAL_DATABASE_INTEGRITY';
        integrity(db);
        const referenceCount = verifyDatabaseAttachmentReferences(db, manifest.attachments.files, manifest.attachments.databaseReferences);
        state.stage = 'EXISTING_RECORD_COMPARISON';
        const before = logicalSnapshot(db), originalColumns = Object.fromEntries(before.tables.map(table => [table, columns(db, table)]));
        const selectionSchema = classifySelectionSchema(db);
        if (selectionSchema.classification === 'partial' || selectionSchema.classification === 'incompatible') {
            const error = new Error(selectionSchema.classification === 'partial' ? 'PARTIAL_SELECTION_SCHEMA' : 'INCOMPATIBLE_SELECTION_SCHEMA');
            error.code = error.message;
            error.details = { schema: selectionSchema.schema };
            throw error;
        }
        const wasAlreadyMigrated = selectionSchema.classification === 'fully-migrated';
        state.stage = 'PLUGIN_SCHEMA_CLASSIFICATION';
        const pluginSchema = registrySchemaDetails(db);
        if (pluginSchema.classification === 'partial' || pluginSchema.classification === 'incompatible') {
            const error = new Error(pluginSchema.classification === 'partial' ? 'PLUGIN_SCHEMA_PARTIAL' : 'PLUGIN_SCHEMA_INCOMPATIBLE');
            error.code = error.message; error.details = { schema: pluginSchema }; throw error;
        }
        const pluginSchemaWasAlreadyMigrated = pluginSchema.classification === 'fully-migrated';
        const conversationKindWasPresent = originalColumns.chats?.includes('conversation_kind') === true;
        const beforeExistingData = originalDataSnapshot(db, before.tables, originalColumns);
        state.stage = 'SCHEMA_MIGRATION_EXECUTION';
        const schemaSource = path.resolve(__dirname, '../../core/database-schema.js');
        const schemaText = await fs.readFile(schemaSource, 'utf8');
        if (!schemaText.includes('chat-model-selection-v1')) throw new Error('MIGRATION_FAILED');
        require('../../core/database-schema').initializeSchema(db);
        state.stage = 'POST_MIGRATION_INTEGRITY';
        integrity(db);
        assertSelectionSchema(db);
        verifyDatabaseAttachmentReferences(db, manifest.attachments.files, manifest.attachments.databaseReferences);
        state.stage = 'PLUGIN_SCHEMA_VERIFICATION';
        const verifiedPluginSchema = assertPluginRegistrySchema(db);
        state.stage = 'CONVERSATION_KIND_VERIFICATION';
        const kinds = db.prepare('SELECT conversation_kind,COUNT(*) AS count FROM chats GROUP BY conversation_kind ORDER BY conversation_kind').all();
        if (kinds.some(row => !['standard','plugin-studio'].includes(row.conversation_kind)) ||
            (!conversationKindWasPresent && kinds.some(row => row.conversation_kind !== 'standard'))) throw new Error('CONVERSATION_KIND_FAILED');
        const initializedTables = tableNames(db);
        const initializerAddedTables = initializedTables.filter(name => !before.tables.includes(name)).sort();
        const initializerAddedColumns = initializedTables.flatMap(table => {
            const old = new Set(originalColumns[table] || []);
            return columns(db, table).filter(name => !old.has(name)).map(name => `${table}.${name}`);
        }).sort();
        state.stage = 'EXISTING_RECORD_COMPARISON';
        const afterExistingData = originalDataSnapshot(db, before.tables, originalColumns);
        assertEqualSnapshots(beforeExistingData, afterExistingData);
        state.stage = 'MODEL_SELECTION_BACKFILL';
        const backfill = wasAlreadyMigrated
            ? { status: 'UNVERIFIABLE_NO_PRE_MIGRATION_SNAPSHOT' }
            : { status: 'VERIFIED', ...verifyBackfill(db) };
        const once = { logical: logicalSnapshot(db), schema: sqliteSchemaHash(db) };
        state.stage = 'MIGRATION_IDEMPOTENCY';
        require('../../core/database-schema').initializeSchema(db);
        integrity(db);
        assertPluginRegistrySchema(db);
        const twice = { logical: logicalSnapshot(db), schema: sqliteSchemaHash(db) };
        if (JSON.stringify(once) !== JSON.stringify(twice)) throw new Error('IDEMPOTENCY_FAILED');
        state.stage = 'ORIGINAL_BACKUP_INTEGRITY';
        if (sha256(await fs.readFile(manifestPath)) !== manifestSha256) throw new Error('BACKUP_CHANGED');
        const sourceBytesAfter = await fs.readFile(sourceDb);
        if (sourceBytesAfter.length !== manifest.database.size || sha256(sourceBytesAfter) !== manifest.database.sha256) throw new Error('BACKUP_CHANGED');
        await verifyAttachmentManifest(backupDir, manifest.attachments.files);
        state.db.close(); state.db = null;
        return {
            success: true, migration: wasAlreadyMigrated ? 'chat-model-selection-v1-already-present' : 'chat-model-selection-v1',
            sourceSchema: selectionSchema.classification, backupReference: path.basename(backupDir),
            disposableDatabase: disposableDb, originalBackupSha256: manifest.database.sha256,
            originalManifestSha256: manifestSha256,
            sourceBackupUnchanged: true, initialIntegrity: 'PASS', migratedIntegrity: 'PASS', foreignKeyCheck: 'PASS',
            originalTablesPreserved: true, existingDataSha256: afterExistingData,
            countsBefore: beforeExistingData, countsAfter: afterExistingData, backfill,
            schemaVerified: true, revisionDefault: 0, idempotency: 'PASS',
            migrationAppliedByRehearsal: !wasAlreadyMigrated,
            pluginRegistry: { identifier: 'plugin-registry-v1', schemaLedger: false,
                sourceSchema: pluginSchema.classification, migrationAppliedByRehearsal: !pluginSchemaWasAlreadyMigrated,
                schemaVerified: true, expectedTables: verifiedPluginSchema.expected.tables,
                expectedIndexes: verifiedPluginSchema.expected.indexes, expectedTriggers: verifiedPluginSchema.expected.triggers },
            conversationKinds: Object.fromEntries(kinds.map(row => [row.conversation_kind, row.count])),
            existingConversationsDefaultedToStandard: !conversationKindWasPresent,
            initializerAddedTables, initializerAddedColumns,
            attachmentReferencesVerified: true, databaseAttachmentReferences: referenceCount
        };
    } catch (error) {
        if (state.db) {
            try { state.db.close(); } catch { /* Preserve the original rehearsal failure. */ }
            state.db = null;
        }
        throw makeDiagnosticError(error, state);
    }
}

function errorCode(error) {
    if (typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)) return error.code;
    if (SECRET_FREE_REASONS.has(error?.message)) return error.message;
    return 'REHEARSAL_ERROR';
}
function sanitizeMessage(value) {
    return String(value || 'Rehearsal operation failed')
        .replace(/(?:[A-Za-z]:\\|\\\\)[^\s"']+/g, '[path]')
        .replace(/\b[a-f0-9]{8}-[a-f0-9-]{27,}\b/gi, '[id]')
        .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted]')
        .replace(/\b[a-f0-9]{32,}\b/gi, '[redacted]')
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/[^\w .,():;_\-[\]]/g, '')
        .slice(0, 240) || 'Rehearsal operation failed';
}
function repositoryFrames(error) {
    const root = path.resolve(__dirname, '../..');
    const stack = typeof error?.stack === 'string' ? error.stack : '';
    const frames = [];
    for (const line of stack.split(/\r?\n/).slice(1)) {
        const location = line.includes('(') ? line.slice(line.lastIndexOf('(') + 1).replace(/\)?$/, '') : line.trim().replace(/^at\s+/, '');
        const match = location.match(/^(.+):(\d+):(\d+)$/);
        if (!match || !path.isAbsolute(match[1])) continue;
        const file = path.resolve(match[1]), relative = path.relative(root, file);
        if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
        frames.push({ file: relative.split(path.sep).join('/'), line: Number(match[2]), column: Number(match[3]) });
        if (frames.length === 5) break;
    }
    return frames;
}
function makeDiagnosticError(error, state) {
    const diagnostic = {
        stage: DIAGNOSTIC_STAGES.has(state.stage) ? state.stage : 'BACKUP_MANIFEST_VALIDATION',
        error: {
            type: /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error?.name || '') ? error.name : 'Error',
            code: errorCode(error), message: sanitizeMessage(error?.message),
            stackFrames: repositoryFrames(error),
            ...(error?.details?.schema ? { schema: error.details.schema } : {})
        },
        disposableDatabase: { created: false, retained: false }
    };
    if (state.disposableDb) {
        try {
            const stat = require('node:fs').lstatSync(state.disposableDb);
            diagnostic.disposableDatabase.created = stat.isFile();
            diagnostic.disposableDatabase.retained = stat.isFile();
        } catch { /* Missing database is represented by false values. */ }
    }
    const wrapped = new Error('REHEARSAL_DIAGNOSTIC');
    wrapped.diagnostic = diagnostic;
    return wrapped;
}

if (require.main === module) {
    (async () => {
        try {
            const args = parseArgs(process.argv.slice(2));
            const result = await rehearse(args);
            process.stdout.write(`${JSON.stringify(result)}\n`);
        } catch (error) {
            const diagnostic = error?.diagnostic || {
                stage: 'ARGUMENT_VALIDATION',
                error: { type: 'Error', code: errorCode(error), message: sanitizeMessage(error?.message), stackFrames: repositoryFrames(error) },
                disposableDatabase: { created: false, retained: false }
            };
            process.stderr.write(`${JSON.stringify({ success: false, ...diagnostic })}\n`);
            process.exitCode = 1;
        }
    })();
}

module.exports = { rehearse, logicalSnapshot, originalDataSnapshot, verifyBackfill, assertSelectionSchema, assertPluginRegistrySchema,
    registrySchemaDetails, expectedAttachmentPaths, sanitizeMessage, repositoryFrames, preMigrationSchemaDetails };
