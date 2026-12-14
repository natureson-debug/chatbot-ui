'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const fsSync = require('node:fs');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

async function writeEmptyAttachmentManifest(backupDir, databaseFile) {
    const bytes = await fs.readFile(databaseFile);
    await fs.writeFile(path.join(backupDir, 'manifest.json'), JSON.stringify({
        schemaVersion: 1, complete: true,
        database: { file: 'chatbot.db', size: bytes.length, sha256: sha256(bytes), integrity: 'ok' },
        attachments: { directory: 'attachments', fileCount: 0, files: [], databaseReferences: 0, referencesVerified: true },
        checks: { onlineBackupApi: 'passed', databaseIntegrity: 'passed', attachmentHashes: 'passed', databaseReferences: 'passed', configurationAllowlist: 'passed' }
    }));
}

test('backup rehearsal validates a production-equivalent fixture and migrates only a disposable copy', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-model-rehearsal-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const backupDir = path.join(root, 'verified-backup'), workRoot = path.join(root, 'protected-work');
    await fs.mkdir(path.join(backupDir, 'attachments'), { recursive: true });
    await fs.mkdir(workRoot);
    const databaseFile = path.join(backupDir, 'chatbot.db');
    const db = new DatabaseSync(databaseFile);
    db.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,is_admin INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE chats(id TEXT PRIMARY KEY,title TEXT NOT NULL,scroll_top INTEGER NOT NULL DEFAULT 0,user_id TEXT REFERENCES users(id),revision INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT,chat_id TEXT NOT NULL,role TEXT NOT NULL,content TEXT NOT NULL,telemetry_json TEXT,display_content TEXT,response_status TEXT,response_request_id TEXT,FOREIGN KEY(chat_id) REFERENCES chats(id) ON DELETE CASCADE);
      CREATE TABLE user_settings(user_id TEXT PRIMARY KEY,system_prompt TEXT NOT NULL DEFAULT '',temperature REAL NOT NULL DEFAULT .7,max_tokens INTEGER NOT NULL DEFAULT 4096,thinking INTEGER NOT NULL DEFAULT 0,theme TEXT NOT NULL DEFAULT 'dark' CHECK(theme IN ('dark','light','normal-dark','normal-light')),model_selection TEXT,routing_preferences TEXT,FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE);
      INSERT INTO users VALUES('u','synthetic-user','synthetic-hash',0),('n','synthetic-null-user','synthetic-hash',0);
      INSERT INTO user_settings(user_id,model_selection) VALUES('u','{"providerId":"local","model":"qwen:latest"}'),('n',NULL);
      INSERT INTO chats(id,title,user_id,revision) VALUES('chat-u','synthetic chat','u',2),('chat-n','synthetic null chat','n',3);
      INSERT INTO messages(chat_id,role,content,telemetry_json,response_status) VALUES('chat-u','assistant','synthetic history','{"providerId":"local","model":"qwen:latest"}','completed');
    `);
    require('../core/image-schema').migrate(db);
    const imageId = '11111111-1111-4111-8111-111111111111';
    const storageDir = path.join(backupDir, 'attachments', sha256(Buffer.from('u')));
    await fs.mkdir(storageDir);
    const imageBytes = Buffer.from('synthetic-attachment-bytes');
    await fs.writeFile(path.join(storageDir, imageId), imageBytes);
    const messageId = db.prepare("INSERT INTO messages(chat_id,role,content) VALUES('chat-u','user',?)")
        .run(`[Chatbot image: ${imageId}]`).lastInsertRowid;
    db.prepare("INSERT INTO image_attachments(id,user_id,chat_id,message_id,storage_id,name,mime,bytes,width,height,created_at,expires_at,state) VALUES(?,'u','chat-u',?,?,'synthetic.png','image/png',26,1,1,1,9999999999999,'bound')")
        .run(imageId, messageId, imageId);
    db.close();

    const databaseBytes = await fs.readFile(databaseFile), backupHash = sha256(databaseBytes);
    const manifest = {
        schemaVersion: 1, createdAt: new Date(0).toISOString(), complete: true,
        database: { file: 'chatbot.db', size: databaseBytes.length, sha256: backupHash, integrity: 'ok' },
        attachments: { directory: 'attachments', fileCount: 1,
            files: [{ path: `attachments/${sha256(Buffer.from('u'))}/${imageId}`, size: imageBytes.length, sha256: sha256(imageBytes) }],
            databaseReferences: 1, referencesVerified: true },
        checks: { onlineBackupApi: 'passed', databaseIntegrity: 'passed', attachmentHashes: 'passed', databaseReferences: 'passed', configurationAllowlist: 'passed' }
    };
    await fs.writeFile(path.join(backupDir, 'manifest.json'), JSON.stringify(manifest));
    const result = spawnSync(process.execPath, [path.join(__dirname, 'support', 'rehearse-chat-model-selection.cjs'),
        '--backup-dir', backupDir, '--work-root', workRoot], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout.trim());
    assert.equal(report.success, true);
    assert.equal(report.migration, 'chat-model-selection-v1');
    assert.deepEqual(report.pluginRegistry, {
        identifier: 'plugin-registry-v1', schemaLedger: false, sourceSchema: 'unmigrated', migrationAppliedByRehearsal: true,
        schemaVerified: true, expectedTables: ['chatbot_plugins','chatbot_plugin_versions'],
        expectedIndexes: { chatbot_plugins_owner: ['owner_id','modified_at'], chatbot_plugin_versions_state: ['plugin_id','lifecycle_state'] },
        expectedTriggers: ['chatbot_plugin_version_immutable','chatbot_plugin_active_version_retained','chatbot_plugin_active_version_not_deleted',
            'chatbot_plugin_tested_version_not_deleted','chatbot_plugin_active_version_valid','chatbot_plugin_active_version_update_valid',
            'chatbot_plugin_version_state_valid','chatbot_plugin_development_chat_valid']
    });
    assert.equal(report.initialIntegrity, 'PASS');
    assert.equal(report.migratedIntegrity, 'PASS');
    assert.equal(report.foreignKeyCheck, 'PASS');
    assert.equal(report.originalTablesPreserved, true);
    assert.deepEqual(report.backfill, { status: 'VERIFIED', explicitDefaultChats: 1, nullSelectionChats: 1 });
    assert.equal(report.databaseAttachmentReferences, 1);
    assert.equal(report.idempotency, 'PASS');
    assert.equal(report.sourceBackupUnchanged, true);
    assert.equal(report.originalManifestSha256, sha256(await fs.readFile(path.join(backupDir, 'manifest.json'))));
    assert.equal(report.existingConversationsDefaultedToStandard, true);
    assert.deepEqual(report.conversationKinds, { standard: 2 });
    assert.equal(sha256(await fs.readFile(databaseFile)), backupHash);
    const migrated = new DatabaseSync(report.disposableDatabase, { readOnly: true });
    try {
        assert.equal(migrated.prepare("SELECT model_selection_revision FROM chats WHERE id='chat-u'").get().model_selection_revision, 0);
        assert.equal(migrated.prepare("SELECT model_selection FROM chats WHERE id='chat-n'").get().model_selection, null);
        assert.equal(migrated.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally { migrated.close(); }
});

test('bad backup hash fails before creating a disposable database', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-model-rehearsal-bad-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const backupDir = path.join(root, 'backup'), workRoot = path.join(root, 'work');
    await fs.mkdir(path.join(backupDir, 'attachments'), { recursive: true }); await fs.mkdir(workRoot);
    await fs.writeFile(path.join(backupDir, 'chatbot.db'), 'not sqlite');
    await fs.writeFile(path.join(backupDir, 'manifest.json'), JSON.stringify({
        schemaVersion: 1, complete: true,
        database: { file: 'chatbot.db', size: 10, sha256: '0'.repeat(64), integrity: 'ok' },
        attachments: { fileCount: 0, files: [], databaseReferences: 0, referencesVerified: true },
        checks: { onlineBackupApi: 'passed', databaseIntegrity: 'passed', attachmentHashes: 'passed', databaseReferences: 'passed', configurationAllowlist: 'passed' }
    }));
    const result = spawnSync(process.execPath, [path.join(__dirname, 'support', 'rehearse-chat-model-selection.cjs'),
        '--backup-dir', backupDir, '--work-root', workRoot], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    const diagnostic = JSON.parse(result.stderr.trim());
    assert.equal(diagnostic.success, false);
    assert.equal(diagnostic.stage, 'DATABASE_HASH_VERIFICATION');
    assert.equal(diagnostic.error.code, 'DATABASE_HASH_MISMATCH');
    assert.match(diagnostic.error.message, /DATABASE_HASH_MISMATCH/);
    assert.deepEqual(diagnostic.disposableDatabase, { created: false, retained: false });
    assert.deepEqual(await fs.readdir(workRoot), []);
});

test('incompatible existing selection schema reports definitions and retains disposable database', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-model-rehearsal-stage-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const backupDir = path.join(root, 'backup'), workRoot = path.join(root, 'work');
    await fs.mkdir(path.join(backupDir, 'attachments'), { recursive: true });
    await fs.mkdir(workRoot);
    const databaseFile = path.join(backupDir, 'chatbot.db');
    const db = new DatabaseSync(databaseFile);
    require('../core/database-schema').initializeSchema(db);
    db.exec('ALTER TABLE chats DROP COLUMN model_selection_revision; ALTER TABLE chats ADD COLUMN model_selection_revision TEXT NOT NULL DEFAULT \'0\';');
    db.close();
    await writeEmptyAttachmentManifest(backupDir, databaseFile);
    const helper = path.join(__dirname, 'support', 'rehearse-chat-model-selection.cjs');
    const result = spawnSync(process.execPath, [helper, '--backup-dir', backupDir, '--work-root', workRoot], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    const diagnostic = JSON.parse(result.stderr.trim());
    assert.equal(diagnostic.success, false);
    assert.equal(diagnostic.stage, 'EXISTING_RECORD_COMPARISON');
    assert.equal(diagnostic.error.type, 'Error');
    assert.equal(diagnostic.error.code, 'INCOMPATIBLE_SELECTION_SCHEMA');
    assert.ok(diagnostic.error.message.length > 0);
    assert.equal(diagnostic.error.schema.classification, 'incompatible');
    assert.deepEqual(diagnostic.error.schema.differences.modifiedColumns.map(column => column.name), ['model_selection_revision']);
    assert.equal(diagnostic.error.schema.expectedDefinitions.chats.model_selection_revision.type, 'INTEGER');
    assert.equal(diagnostic.error.schema.affectedTables[0].actualColumns.find(column => column.name === 'model_selection_revision').type, 'TEXT');
    assert.deepEqual(diagnostic.error.schema.relevantMigrations.find(item => item.identifier === 'chat-model-selection-v1').detected, 'applied');
    assert.deepEqual(diagnostic.error.schema.additionalMigrationsAppliedByRehearsal, []);
    assert.ok(diagnostic.error.stackFrames.length > 0);
    assert.ok(diagnostic.error.stackFrames.every(frame => !path.isAbsolute(frame.file) && !frame.file.includes('..')));
    assert.deepEqual(diagnostic.disposableDatabase, { created: true, retained: true });
    assert.doesNotMatch(result.stderr, new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    const disposableDir = (await fs.readdir(workRoot))[0];
    assert.ok(disposableDir.startsWith('chat-model-selection-rehearsal-'));
    assert.ok((await fs.stat(path.join(workRoot, disposableDir, 'chatbot.db'))).isFile());
});

test('already-migrated rehearsal preserves independent selections and nonzero revisions', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-model-rehearsal-migrated-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const backupDir = path.join(root, 'backup'), workRoot = path.join(root, 'work');
    await fs.mkdir(path.join(backupDir, 'attachments'), { recursive: true }); await fs.mkdir(workRoot);
    const databaseFile = path.join(backupDir, 'chatbot.db'), db = new DatabaseSync(databaseFile);
    require('../core/database-schema').initializeSchema(db);
    db.exec(`INSERT INTO users(id,username,password_hash) VALUES('u','fixture','x');
      INSERT INTO user_settings(user_id,model_selection) VALUES('u','{"providerId":"llama","model":"default"}');
      INSERT INTO chats(id,title,user_id,model_selection,model_selection_revision) VALUES
        ('c1','one','u','{"providerId":"ollama","model":"vision-a"}',7),
        ('c2','two','u','{"providerId":"llama","model":"coding-b"}',19);`);
    db.prepare("INSERT INTO chats(id,title,user_id,conversation_kind) VALUES('studio','Studio','u','plugin-studio')").run();
    const registry = require('../core/plugin-registry');
    const plugin = registry.createPlugin({ db, ownerId: 'u', name: 'Synthetic plugin', description: 'Rehearsal only', developmentChatId: 'studio',
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', now: '2026-01-01T00:00:00.000Z' });
    const manifest = { manifestVersion: 1, pluginId: plugin.pluginId, version: '1.0.0', apiVersion: '1', name: 'Synthetic plugin',
        description: 'Rehearsal only', entryPoint: 'plugin/v1', runtime: { kind: 'declarative' },
        inputSchema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
        outputSchema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
        permissions: { network: [], filesystem: [], database: [] } };
    registry.createVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, manifest,
        definition: { definitionVersion: 1, outputs: {} }, now: '2026-01-02T00:00:00.000Z' });
    db.close();
    const originalHash = sha256(await fs.readFile(databaseFile));
    await writeEmptyAttachmentManifest(backupDir, databaseFile);
    const result = spawnSync(process.execPath, [path.join(__dirname, 'support', 'rehearse-chat-model-selection.cjs'),
        '--backup-dir', backupDir, '--work-root', workRoot], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout.trim());
    assert.equal(report.sourceSchema, 'fully-migrated');
    assert.equal(report.sourceBackupUnchanged, true);
    assert.equal(report.originalManifestSha256, sha256(await fs.readFile(path.join(backupDir, 'manifest.json'))));
    assert.equal(report.migrationAppliedByRehearsal, false);
    assert.deepEqual(report.pluginRegistry, {
        identifier: 'plugin-registry-v1', schemaLedger: false, sourceSchema: 'fully-migrated', migrationAppliedByRehearsal: false,
        schemaVerified: true, expectedTables: ['chatbot_plugins','chatbot_plugin_versions'],
        expectedIndexes: { chatbot_plugins_owner: ['owner_id','modified_at'], chatbot_plugin_versions_state: ['plugin_id','lifecycle_state'] },
        expectedTriggers: ['chatbot_plugin_version_immutable','chatbot_plugin_active_version_retained','chatbot_plugin_active_version_not_deleted',
            'chatbot_plugin_tested_version_not_deleted','chatbot_plugin_active_version_valid','chatbot_plugin_active_version_update_valid',
            'chatbot_plugin_version_state_valid','chatbot_plugin_development_chat_valid']
    });
    assert.deepEqual(report.backfill, { status: 'UNVERIFIABLE_NO_PRE_MIGRATION_SNAPSHOT' });
    assert.equal(report.idempotency, 'PASS');
    assert.deepEqual(report.initializerAddedTables, []);
    assert.deepEqual(report.initializerAddedColumns, []);
    const migrated = new DatabaseSync(report.disposableDatabase, { readOnly: true });
    try {
        const selections = migrated.prepare('SELECT id,model_selection,model_selection_revision FROM chats ORDER BY id').all().map(row => ({ ...row }));
        assert.deepEqual(selections, [
            { id: 'c1', model_selection: '{"providerId":"ollama","model":"vision-a"}', model_selection_revision: 7 },
            { id: 'c2', model_selection: '{"providerId":"llama","model":"coding-b"}', model_selection_revision: 19 },
            { id: 'studio', model_selection: null, model_selection_revision: 0 }
        ]);
        assert.equal(migrated.prepare("SELECT COUNT(*) AS n FROM chatbot_plugins WHERE plugin_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'").get().n, 1);
        assert.equal(migrated.prepare("SELECT COUNT(*) AS n FROM chatbot_plugin_versions WHERE plugin_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' AND lifecycle_state='Draft'").get().n, 1);
        assert.deepEqual(migrated.prepare('SELECT conversation_kind,COUNT(*) AS n FROM chats GROUP BY conversation_kind ORDER BY conversation_kind').all().map(row => ({ ...row })), [
            { conversation_kind: 'plugin-studio', n: 1 }, { conversation_kind: 'standard', n: 2 }
        ]);
        assert.equal(migrated.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally { migrated.close(); }
    assert.equal(sha256(await fs.readFile(databaseFile)), originalHash);
});

test('partial selection schema is rejected before initializer execution', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-model-rehearsal-partial-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const backupDir = path.join(root, 'backup'), workRoot = path.join(root, 'work');
    await fs.mkdir(path.join(backupDir, 'attachments'), { recursive: true }); await fs.mkdir(workRoot);
    const databaseFile = path.join(backupDir, 'chatbot.db'), db = new DatabaseSync(databaseFile);
    require('../core/database-schema').initializeSchema(db);
    db.exec('ALTER TABLE chats DROP COLUMN model_selection_revision;'); db.close();
    await writeEmptyAttachmentManifest(backupDir, databaseFile);
    const result = spawnSync(process.execPath, [path.join(__dirname, 'support', 'rehearse-chat-model-selection.cjs'),
        '--backup-dir', backupDir, '--work-root', workRoot], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    const report = JSON.parse(result.stderr.trim());
    assert.equal(report.error.code, 'PARTIAL_SELECTION_SCHEMA');
    assert.equal(report.error.schema.classification, 'partial');
    assert.deepEqual(report.error.schema.differences.missingColumns, ['chats.model_selection_revision']);
    assert.deepEqual(report.error.schema.additionalMigrationsAppliedByRehearsal, []);
});

test('partial Plugin Studio registry schema is rejected with sanitized object diagnostics', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-registry-rehearsal-partial-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const backupDir = path.join(root, 'backup'), workRoot = path.join(root, 'work');
    await fs.mkdir(path.join(backupDir, 'attachments'), { recursive: true }); await fs.mkdir(workRoot);
    const databaseFile = path.join(backupDir, 'chatbot.db'), db = new DatabaseSync(databaseFile);
    require('../core/database-schema').initializeSchema(db);
    db.exec('DROP TRIGGER chatbot_plugin_development_chat_valid'); db.close();
    await writeEmptyAttachmentManifest(backupDir, databaseFile);
    const result = spawnSync(process.execPath, [path.join(__dirname, 'support', 'rehearse-chat-model-selection.cjs'),
        '--backup-dir', backupDir, '--work-root', workRoot], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    const diagnostic = JSON.parse(result.stderr.trim());
    assert.equal(diagnostic.stage, 'PLUGIN_SCHEMA_CLASSIFICATION');
    assert.equal(diagnostic.error.code, 'PLUGIN_SCHEMA_PARTIAL');
    assert.equal(diagnostic.error.schema.classification, 'partial');
    assert.deepEqual(diagnostic.error.schema.differences.missingTriggers, ['chatbot_plugin_development_chat_valid']);
    assert.deepEqual(diagnostic.disposableDatabase, { created: true, retained: true });
    assert.doesNotMatch(result.stderr, new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('backup and managed preflight paths do not import or invoke schema initialization', () => {
    const backupWorker = fsSync.readFileSync(path.join(__dirname, '../scripts/backup-chatbot-production.cjs'), 'utf8');
    const backupWrapper = fsSync.readFileSync(path.join(__dirname, '../scripts/Backup-ChatbotProduction.ps1'), 'utf8');
    const managedPreflight = fsSync.readFileSync(path.join(__dirname, '../scripts/check-managed-node-db.cjs'), 'utf8');
    const databaseModule = fsSync.readFileSync(path.join(__dirname, '../db.js'), 'utf8');
    const startup = fsSync.readFileSync(path.join(__dirname, '../core/database-startup.js'), 'utf8');
    const launcher = fsSync.readFileSync(path.join(__dirname, '../scripts/Start-ManagedChatbotNode.ps1'), 'utf8');
    const server = fsSync.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
    assert.match(backupWorker, /new DatabaseSync\(paths\.db, \{ readOnly: true \}\)/);
    assert.doesNotMatch(backupWorker, /database-schema|database-startup|require\(['"]\.\.\/db/);
    assert.match(backupWorker, /await backup\(source, dbPath\)/);
    assert.match(backupWrapper, /backup-chatbot-production\.cjs/);
    assert.match(managedPreflight, /never import db\.js or initializeSchema/);
    assert.doesNotMatch(managedPreflight, /database-schema|database-startup/);
    assert.match(databaseModule, /openExistingDatabase\(dbPath\)/);
    assert.match(startup, /initializeSchema\(db\)/);
    assert.match(launcher, /check-managed-node-db\.cjs/);
    assert.match(launcher, /& \$node \$entry/);
    assert.match(server, /require\(["']\.\/db["']\)/);
});
