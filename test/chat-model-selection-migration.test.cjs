'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const schema = require('../core/database-schema');

function previousSchema() {
    const db = new DatabaseSync(':memory:');
    db.exec(`
      CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,is_admin INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE chats(id TEXT PRIMARY KEY,title TEXT NOT NULL,scroll_top INTEGER NOT NULL DEFAULT 0,user_id TEXT REFERENCES users(id),revision INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT,chat_id TEXT NOT NULL,role TEXT NOT NULL,content TEXT NOT NULL,telemetry_json TEXT,display_content TEXT,response_status TEXT,response_request_id TEXT,FOREIGN KEY(chat_id) REFERENCES chats(id) ON DELETE CASCADE);
      CREATE TABLE user_settings(user_id TEXT PRIMARY KEY,system_prompt TEXT NOT NULL DEFAULT '',temperature REAL NOT NULL DEFAULT .7,max_tokens INTEGER NOT NULL DEFAULT 4096,thinking INTEGER NOT NULL DEFAULT 0,theme TEXT NOT NULL DEFAULT 'dark',model_selection TEXT,routing_preferences TEXT,FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE);
      INSERT INTO users VALUES('u','user','synthetic',0),('n','null-default','synthetic',0);
      INSERT INTO user_settings(user_id,model_selection) VALUES('u','{"providerId":"local","model":"qwen:latest"}'),('n',NULL);
      INSERT INTO chats(id,title,user_id,revision) VALUES('a','old explicit','u',2),('b','old null','n',3);
      INSERT INTO messages(chat_id,role,content,telemetry_json) VALUES('a','assistant','historical','{"provider":"llama","model":"qwen:latest"}');
    `);
    return db;
}

test('chat-model-selection-v1 backfills explicit defaults, preserves NULL and history, and is idempotent', t => {
    const db = previousSchema(); t.after(() => db.close());
    schema.initializeSchema(db);
    const columns = db.prepare('PRAGMA table_info(chats)').all();
    assert(columns.some(column => column.name === 'model_selection'));
    assert(columns.some(column => column.name === 'model_selection_revision' && column.notnull === 1 && column.dflt_value === '0'));
    assert.deepEqual(JSON.parse(db.prepare("SELECT model_selection FROM chats WHERE id='a'").get().model_selection),
        { providerId: 'local', model: 'qwen:latest' });
    assert.equal(db.prepare("SELECT model_selection FROM chats WHERE id='b'").get().model_selection, null);
    assert.equal(db.prepare("SELECT model_selection FROM user_settings WHERE user_id='u'").get().model_selection,
        '{"providerId":"local","model":"qwen:latest"}');
    const history = db.prepare("SELECT content,telemetry_json FROM messages WHERE chat_id='a'").get();
    assert.equal(history.content, 'historical');
    assert.equal(history.telemetry_json, '{"provider":"llama","model":"qwen:latest"}');
    db.prepare("UPDATE chats SET model_selection=NULL,model_selection_revision=3 WHERE id='a'").run();
    schema.initializeSchema(db);
    const existing = db.prepare("SELECT model_selection,model_selection_revision FROM chats WHERE id='a'").get();
    assert.equal(existing.model_selection, null);
    assert.equal(existing.model_selection_revision, 3);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});

test('selection migration rolls back columns and backfill if a later migration step fails', () => {
    const db = previousSchema();
    const proxy = {
        exec(sql) { if (sql.includes('CREATE TABLE IF NOT EXISTS image_attachments')) throw new Error('injected migration interruption'); return db.exec(sql); },
        prepare(sql) { return db.prepare(sql); },
        get isTransaction() { return db.isTransaction; }
    };
    assert.throws(() => schema.initializeSchema(proxy), /injected migration interruption/);
    assert(!db.prepare('PRAGMA table_info(chats)').all().some(column => column.name === 'model_selection'));
    assert(!db.prepare('PRAGMA table_info(chats)').all().some(column => column.name === 'model_selection_revision'));
    assert.equal(db.prepare("SELECT revision FROM chats WHERE id='a'").get().revision, 2);
    db.close();
});
