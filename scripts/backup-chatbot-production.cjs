'use strict';

// Internal worker for Backup-ChatbotProduction.ps1. This command is intentionally
// parameterized so its behavior can be exercised only against disposable fixtures.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync, backup } = require('node:sqlite');

const CONFIG_ALLOWLIST = ['chatbot-runtime.json', 'chatbot-connections.json'];
const IMAGE_REF = /\[Chatbot image: ([a-f0-9-]{36})\]/g;
const ATTACHMENT_REF = /\[Chatbot attachment: ([a-f0-9-]{36})\]/g;

class BackupFailure extends Error {
  constructor(stage, reason) { super('Backup operation failed'); this.stage = stage; this.reason = reason; }
}

function parseArgs(argv) {
  const values = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i], value = argv[i + 1];
    if (!['--db', '--attachments', '--config', '--backup-root'].includes(key) || !value || values[key]) {
      throw new Error('Invalid backup arguments');
    }
    values[key] = path.resolve(value);
  }
  if (Object.keys(values).length !== 4) throw new Error('All backup paths are required');
  return { db: values['--db'], attachments: values['--attachments'], config: values['--config'], backupRoot: values['--backup-root'] };
}

function sha256(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
function assertDisjoint(left, right) {
  const a = path.resolve(left), b = path.resolve(right);
  const contains = (parent, child) => {
    const rel = path.relative(parent, child);
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  };
  if (contains(a, b) || contains(b, a)) throw new Error('Backup destination overlaps a source path');
}
function containsSecretProperty(value) {
  if (!value || typeof value !== 'object') return false;
  for (const [key, child] of Object.entries(value)) {
    const normalized = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    if (normalized === 'credential_ref') continue;
    const parts = normalized.split(/[^a-z0-9]+/).filter(Boolean);
    const has = part => parts.includes(part);
    if ((has('key') && (has('api') || has('private'))) || has('token') || has('secret') ||
        has('password') || has('authorization') || has('credential') || normalized === 'key') return true;
    if (containsSecretProperty(child)) return true;
  }
  return false;
}
async function assertPlainDirectory(dir) {
  const stat = await fs.lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Source directory is unavailable or unsafe');
}
async function copyTree(source, destination, files = [], setStage = () => {}) {
  await assertPlainDirectory(source);
  await fs.mkdir(destination, { recursive: false });
  async function walk(from, to, rel = '') {
    const entries = await fs.readdir(from, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const src = path.join(from, entry.name), dst = path.join(to, entry.name), childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const st = await fs.lstat(src);
      if (st.isSymbolicLink()) throw new Error('Attachment tree contains a reparse point');
      if (st.isDirectory()) {
        await fs.mkdir(dst, { recursive: false });
        await walk(src, dst, childRel);
      } else if (st.isFile()) {
        setStage('ATTACHMENT_HASH_VERIFICATION');
        const sourceHash = sha256(await fs.readFile(src));
        setStage('ATTACHMENT_COPYING');
        await fs.copyFile(src, dst, require('node:fs').constants.COPYFILE_EXCL);
        setStage('ATTACHMENT_HASH_VERIFICATION');
        const bytes = await fs.readFile(dst);
        if (sha256(bytes) !== sourceHash) throw new BackupFailure('ATTACHMENT_HASH_VERIFICATION', 'ATTACHMENT_HASH_MISMATCH');
        files.push({ path: `attachments/${childRel}`, size: bytes.length, sha256: sha256(bytes) });
        setStage('ATTACHMENT_COPYING');
      } else throw new Error('Attachment tree contains an unsupported filesystem entry');
    }
  }
  await walk(source, destination);
  return files;
}
async function copyConfig(configRoot, destination) {
  const copied = [];
  await fs.mkdir(destination, { recursive: false });
  for (const name of CONFIG_ALLOWLIST) {
    const source = path.join(configRoot, name);
    let st;
    try { st = await fs.lstat(source); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    if (!st.isFile() || st.isSymbolicLink()) throw new Error('Allowed configuration file is unsafe');
    const bytes = await fs.readFile(source);
    let parsed;
    try { parsed = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('Allowed configuration file is not valid JSON'); }
    if (containsSecretProperty(parsed)) throw new Error('Configuration contains a disallowed secret field');
    const target = path.join(destination, name);
    await fs.writeFile(target, bytes, { flag: 'wx' });
    copied.push({ path: `config/${name}`, size: bytes.length, sha256: sha256(bytes) });
  }
  if (!copied.some(x => x.path === 'config/chatbot-runtime.json') ||
      !copied.some(x => x.path === 'config/chatbot-connections.json')) {
    throw new Error('Required runtime or provider configuration is missing');
  }
  return copied;
}
function referencedStorage(db) {
  const result = new Set();
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(x => x.name));
  if (tables.has('image_attachments')) {
    for (const row of db.prepare('SELECT user_id, storage_id FROM image_attachments').all()) {
      if (typeof row.user_id !== 'string' || typeof row.storage_id !== 'string' || !/^[a-f0-9-]{36}$/.test(row.storage_id)) throw new Error('Invalid image attachment reference');
      const owner = sha256(Buffer.from(row.user_id));
      result.add(path.join(owner, row.storage_id).split(path.sep).join('/'));
    }
  }
  if (tables.has('messages') && tables.has('chats')) {
    const userColumn = db.prepare('PRAGMA table_info(chats)').all().some(c => c.name === 'user_id');
    if (!userColumn) {
      for (const row of db.prepare('SELECT content FROM messages').all()) {
        if (typeof row.content === 'string' && (IMAGE_REF.test(row.content) || ATTACHMENT_REF.test(row.content))) {
          IMAGE_REF.lastIndex = 0; ATTACHMENT_REF.lastIndex = 0;
          throw new Error('Attachment reference owner is unavailable');
        }
        IMAGE_REF.lastIndex = 0; ATTACHMENT_REF.lastIndex = 0;
      }
    }
    if (userColumn) {
      for (const row of db.prepare('SELECT m.content, c.user_id FROM messages m JOIN chats c ON c.id=m.chat_id').all()) {
        if (typeof row.content !== 'string') continue;
        IMAGE_REF.lastIndex = 0;
        const imageMatches = [...row.content.matchAll(IMAGE_REF)];
        if (imageMatches.length && typeof row.user_id !== 'string') throw new Error('Image reference owner is unavailable');
        for (const match of imageMatches) {
          if (!tables.has('image_attachments')) throw new Error('Image reference has no authoritative database binding');
          const binding = db.prepare('SELECT storage_id FROM image_attachments WHERE id=? AND user_id=?').get(match[1], row.user_id);
          if (!binding) throw new Error('Image reference has no authoritative database binding');
          result.add(path.join(sha256(Buffer.from(row.user_id)), binding.storage_id).split(path.sep).join('/'));
        }
        ATTACHMENT_REF.lastIndex = 0;
        const attachmentMatches = [...row.content.matchAll(ATTACHMENT_REF)];
        if (attachmentMatches.length && typeof row.user_id !== 'string') throw new Error('Attachment reference owner is unavailable');
        for (const match of attachmentMatches) {
          const owner = sha256(Buffer.from(row.user_id));
          result.add(path.join(owner, match[1]).split(path.sep).join('/'));
        }
      }
    }
  }
  return [...result].sort();
}
async function createBackup(paths, now = new Date()) {
  let stage = 'SOURCE_FILE_ACCESS', source, verification, destination;
  try {
    assertDisjoint(paths.backupRoot, path.dirname(paths.db));
    assertDisjoint(paths.backupRoot, paths.attachments);
    assertDisjoint(paths.backupRoot, paths.config);
    await assertPlainDirectory(paths.attachments);
    await assertPlainDirectory(paths.config);
    const dbStat = await fs.stat(paths.db);
    if (!dbStat.isFile()) throw new Error('Database source is unavailable');
    await fs.mkdir(paths.backupRoot, { recursive: true });
    const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    destination = path.join(paths.backupRoot, `AIChatbot-${stamp}-${crypto.randomUUID()}`);
    await fs.mkdir(destination, { recursive: false });
    const dbPath = path.join(destination, 'chatbot.db');
    source = new DatabaseSync(paths.db, { readOnly: true });
    stage = 'DATABASE_INTEGRITY_VERIFICATION';
    const sourceIntegrity = source.prepare('PRAGMA integrity_check').get().integrity_check;
    if (sourceIntegrity !== 'ok') throw new Error('Source database integrity check failed');
    const counts = {};
    for (const [label, table] of [['users', 'users'], ['conversations', 'chats'], ['messages', 'messages']]) {
      counts[label] = source.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get().count;
    }
    counts.attachments = source.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='image_attachments'").get()
      ? source.prepare('SELECT COUNT(*) AS count FROM image_attachments').get().count : 0;
    stage = 'DATABASE_BOUND_REFERENCE_VERIFICATION';
    const refs = referencedStorage(source);
    stage = 'SQLITE_ONLINE_BACKUP';
    await backup(source, dbPath);
    stage = 'DATABASE_INTEGRITY_VERIFICATION';
    verification = new DatabaseSync(dbPath, { readOnly: true });
    const backupIntegrity = verification.prepare('PRAGMA integrity_check').get().integrity_check;
    if (backupIntegrity !== 'ok') throw new Error('Backup database integrity check failed');
    stage = 'DATABASE_BOUND_REFERENCE_VERIFICATION';
    const backedRefs = referencedStorage(verification);
    if (JSON.stringify(refs) !== JSON.stringify(backedRefs)) throw new Error('Database attachment references changed during backup');
    source.close(); source = undefined;
    verification.close(); verification = undefined;

    stage = 'ATTACHMENT_COPYING';
    const attachmentFiles = await copyTree(paths.attachments, path.join(destination, 'attachments'), [], value => { stage = value; });
    stage = 'DATABASE_BOUND_REFERENCE_VERIFICATION';
    const copiedRelative = new Set(attachmentFiles.map(x => x.path.slice('attachments/'.length)));
    const missing = refs.filter(x => !copiedRelative.has(x));
    if (missing.length) throw new Error('A database-bound attachment is missing from the backup');
    stage = 'CONFIGURATION_VALIDATION';
    const configFiles = await copyConfig(paths.config, path.join(destination, 'config'));
    const dbBytes = await fs.readFile(dbPath);
    const manifest = {
      schemaVersion: 1, createdAt: new Date().toISOString(), complete: true,
      database: { file: 'chatbot.db', size: dbBytes.length, sha256: sha256(dbBytes), integrity: 'ok', counts },
      attachments: { directory: 'attachments', fileCount: attachmentFiles.length, files: attachmentFiles, databaseReferences: refs.length, referencesVerified: true },
      configuration: { included: configFiles, excludedCredentialFiles: true },
      checks: { onlineBackupApi: 'passed', databaseIntegrity: 'passed', attachmentHashes: 'passed', databaseReferences: 'passed', configurationAllowlist: 'passed' }
    };
    stage = 'MANIFEST_CREATION';
    await fs.writeFile(path.join(destination, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
    return { backupDirectory: destination, manifest };
  } catch (e) {
    if (source) source.close();
    if (verification) verification.close();
    // Keep the incomplete directory as evidence; it is never reported as successful.
    if (e instanceof BackupFailure) throw e;
    const reasons = {
      SOURCE_FILE_ACCESS: 'SOURCE_ACCESS_FAILED',
      SQLITE_ONLINE_BACKUP: 'SQLITE_BACKUP_FAILED',
      DATABASE_INTEGRITY_VERIFICATION: 'DATABASE_INTEGRITY_FAILED',
      ATTACHMENT_COPYING: 'ATTACHMENT_COPY_FAILED',
      DATABASE_BOUND_REFERENCE_VERIFICATION: 'DATABASE_REFERENCE_FAILED',
      CONFIGURATION_VALIDATION: 'CONFIGURATION_INVALID',
      MANIFEST_CREATION: 'MANIFEST_CREATION_FAILED'
    };
    throw new BackupFailure(stage, reasons[stage] || 'BACKUP_FAILED');
  }
}

if (require.main === module) {
  try {
    createBackup(parseArgs(process.argv.slice(2))).then(result => {
      process.stdout.write(`${JSON.stringify({ success: true, backupDirectory: result.backupDirectory, databaseSha256: result.manifest.database.sha256, attachmentFiles: result.manifest.attachments.fileCount, referencesVerified: true })}\n`);
    }).catch(error => {
      const failure = error instanceof BackupFailure ? { success: false, stage: error.stage, reason: error.reason } : { success: false, stage: 'BACKUP', reason: 'BACKUP_FAILED' };
      process.stdout.write(`${JSON.stringify(failure)}\n`);
      process.stderr.write(`Backup failed at ${failure.stage}: ${failure.reason}\n`);
      process.exitCode = 1;
    });
  } catch {
    process.stdout.write(`${JSON.stringify({ success: false, stage: 'ARGUMENT_VALIDATION', reason: 'INVALID_ARGUMENTS' })}\n`);
    process.stderr.write('Backup failed at ARGUMENT_VALIDATION: INVALID_ARGUMENTS\n'); process.exitCode = 1;
  }
}
module.exports = { createBackup, parseArgs, referencedStorage };
