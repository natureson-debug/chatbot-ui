'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { createBackup } = require('../scripts/backup-chatbot-production.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chatbot-backup-fixture-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const paths = { db: path.join(root, 'data', 'chatbot.db'), attachments: path.join(root, 'data', 'attachments'), config: path.join(root, 'config'), backupRoot: path.join(root, 'backups') };
  await fs.mkdir(path.dirname(paths.db), { recursive: true }); await fs.mkdir(paths.attachments); await fs.mkdir(paths.config);
  const db = new DatabaseSync(paths.db);
  require('../core/database-schema').initializeSchema(db);
  require('../core/image-schema').migrate(db);
  db.exec("INSERT INTO users(id,username,password_hash) VALUES('u1','fixture','synthetic'); INSERT INTO chats(id,title,user_id) VALUES('c1','fixture','u1'); INSERT INTO messages(chat_id,role,content) VALUES('c1','user','[Chatbot image: 11111111-1111-4111-8111-111111111111]')");
  db.prepare("INSERT INTO image_attachments VALUES(?,'u1','c1',1,?,'fixture.png','image/png',1,1,1,0,9999999999999,'bound')").run('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222');
  db.close();
  const userDir = crypto.createHash('sha256').update('u1').digest('hex');
  await fs.writeFile(path.join(paths.attachments, userDir, '22222222-2222-4222-8222-222222222222'), '{"synthetic":true}', { flag: 'wx' }).catch(async e => {
    if (e.code !== 'ENOENT') throw e;
    await fs.mkdir(path.join(paths.attachments, userDir));
    await fs.writeFile(path.join(paths.attachments, userDir, '22222222-2222-4222-8222-222222222222'), '{"synthetic":true}', { flag: 'wx' });
  });
  await fs.writeFile(path.join(paths.config, 'chatbot-runtime.json'), JSON.stringify({ schemaVersion: 1, chatbotHome: root, databasePath: paths.db, storageMode: 'legacy-windows', port: 3000, routingFreeProviders: [], imageInputEnabled: true }));
  await fs.writeFile(path.join(paths.config, 'chatbot-connections.json'), JSON.stringify({ version: 1, defaultId: 'fixture', connections: [{ id: 'fixture', credentialRef: 'env:FIXTURE_KEY', models: [{ defaults: { max_tokens: 64 } }] }] }));
  await fs.writeFile(path.join(paths.config, 'llama-api-key.txt'), 'must-not-copy');
  return paths;
}

test('online SQLite backup verifies integrity, counts and database-bound attachment hashes', async t => {
  const paths = await fixture(t);
  const live = new DatabaseSync(paths.db);
  live.exec('PRAGMA journal_mode=WAL');
  live.exec("INSERT INTO messages(chat_id,role,content) VALUES('c1','assistant','committed WAL fixture')");
  try {
    const { backupDirectory, manifest } = await createBackup(paths);
    assert.equal(manifest.complete, true);
    assert.equal(manifest.checks.onlineBackupApi, 'passed');
    assert.equal(manifest.database.integrity, 'ok');
    assert.deepEqual(manifest.database.counts, { users: 1, conversations: 1, messages: 2, attachments: 1 });
    assert.equal(manifest.attachments.referencesVerified, true);
    assert.equal(manifest.attachments.databaseReferences, 1);
    assert.equal(manifest.attachments.files[0].sha256, crypto.createHash('sha256').update('{"synthetic":true}').digest('hex'));
    assert.deepEqual(manifest.configuration.included.map(x => x.path), ['config/chatbot-runtime.json', 'config/chatbot-connections.json']);
    assert.equal(await fs.access(path.join(backupDirectory, 'config', 'llama-api-key.txt')).then(() => true, () => false), false);
    const copy = new DatabaseSync(path.join(backupDirectory, 'chatbot.db'), { readOnly: true });
    assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); copy.close();
  } finally { live.close(); }
});

test('missing referenced attachment fails without a success manifest', async t => {
  const paths = await fixture(t);
  const userDir = crypto.createHash('sha256').update('u1').digest('hex');
  await fs.rm(path.join(paths.attachments, userDir, '22222222-2222-4222-8222-222222222222'));
  await assert.rejects(createBackup(paths), error => error.stage === 'DATABASE_BOUND_REFERENCE_VERIFICATION' && error.reason === 'DATABASE_REFERENCE_FAILED');
  const dirs = await fs.readdir(paths.backupRoot);
  assert.equal(dirs.length, 1);
  assert.equal(await fs.access(path.join(paths.backupRoot, dirs[0], 'manifest.json')).then(() => true, () => false), false);
});

test('secret-bearing provider configuration is rejected', async t => {
  const paths = await fixture(t);
  await fs.writeFile(path.join(paths.config, 'chatbot-connections.json'), JSON.stringify({ apiKey: 'synthetic-secret' }));
  await assert.rejects(createBackup(paths), error => error.stage === 'CONFIGURATION_VALIDATION' && error.reason === 'CONFIGURATION_INVALID');
});

test('CLI emits sanitized stage and reason without leaking config values', async t => {
  const paths = await fixture(t);
  const sentinel = 'synthetic-api-secret-never-print';
  await fs.writeFile(path.join(paths.config, 'chatbot-connections.json'), JSON.stringify({ apiKey: sentinel }));
  const run = spawnSync(process.execPath, [
    path.resolve(__dirname, '../scripts/backup-chatbot-production.cjs'),
    '--db', paths.db, '--attachments', paths.attachments, '--config', paths.config, '--backup-root', paths.backupRoot
  ], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  assert.equal(run.status, 1);
  assert.deepEqual(JSON.parse(run.stdout.trim()), { success: false, stage: 'CONFIGURATION_VALIDATION', reason: 'CONFIGURATION_INVALID' });
  assert.match(run.stderr, /CONFIGURATION_VALIDATION: CONFIGURATION_INVALID/);
  assert(!run.stdout.includes(sentinel) && !run.stderr.includes(sentinel));
});

test('PowerShell entry point runs successfully against disposable inputs', { skip: process.platform !== 'win32' }, async t => {
  const paths = await fixture(t);
  const script = path.resolve(__dirname, '../scripts/Backup-ChatbotProduction.ps1');
  const run = spawnSync('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
    '-DatabasePath', paths.db,
    '-AttachmentDirectory', paths.attachments,
    '-ConfigurationDirectory', paths.config,
    '-BackupRoot', paths.backupRoot,
    '-NodeExecutable', process.execPath
  ], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Backup verified:/);
  assert.match(run.stdout, /Database SHA-256: [a-f0-9]{64}/);
});
