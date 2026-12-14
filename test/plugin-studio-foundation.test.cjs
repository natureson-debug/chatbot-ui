'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const schema = require('../core/database-schema');
const chats = require('../core/chat-model-selection');
const plugins = require('../core/plugin-registry');

function fixture(t) {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,is_admin INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE chats(id TEXT PRIMARY KEY,title TEXT NOT NULL,scroll_top INTEGER NOT NULL DEFAULT 0,user_id TEXT REFERENCES users(id),revision INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT,chat_id TEXT NOT NULL,role TEXT NOT NULL,content TEXT NOT NULL,telemetry_json TEXT,FOREIGN KEY(chat_id) REFERENCES chats(id) ON DELETE CASCADE);
        INSERT INTO users VALUES('u','user','synthetic',0),('v','other','synthetic',0);
        INSERT INTO chats(id,title,user_id,revision) VALUES('legacy','Legacy','u',2);
        INSERT INTO messages(chat_id,role,content,telemetry_json) VALUES('legacy','user','preserve this','{}');`);
    schema.initializeSchema(db);
    t.after(() => db.close());
    return db;
}
function studio(db, id, owner='u') { return chats.insertChat(db, id, 'Studio', owner, null, 'plugin-studio'); }
function manifest(id, version='1.0.0', kind='declarative') {
    return { manifestVersion: 1, pluginId: id, version, apiVersion: '1', name: 'Memory Calculator', description: 'Test manifest',
        entryPoint: 'gpu-memory-estimate/v1', runtime: { kind },
        inputSchema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
        outputSchema: { type: 'object', additionalProperties: false, properties: { value: { type: 'number' } }, required: [] },
        permissions: { network: [], filesystem: [], database: [] } };
}
function create(db) {
    studio(db, 'studio-u');
    return plugins.createPlugin({ db, ownerId: 'u', name: 'Memory Calculator', description: 'Private draft',
        developmentChatId: 'studio-u', id: '00000000-0000-4000-8000-000000000001' });
}

test('conversation kind migration is additive, defaults old history to standard, and is idempotent', t => {
    const db = fixture(t);
    const old = db.prepare("SELECT conversation_kind FROM chats WHERE id='legacy'").get();
    assert.equal(old.conversation_kind, 'standard');
    assert.equal(db.prepare("SELECT content FROM messages WHERE chat_id='legacy'").get().content, 'preserve this');
    schema.initializeSchema(db);
    assert.equal(db.prepare("SELECT conversation_kind FROM chats WHERE id='legacy'").get().conversation_kind, 'standard');
    const created = chats.insertChat(db, 'studio', 'Studio', 'u', null, 'plugin-studio');
    assert.equal(created.conversationKind, 'plugin-studio');
    assert.throws(() => chats.insertChat(db, 'bad', 'Bad', 'u', null, 'system'), /Invalid conversation kind/);
    assert.deepEqual(chats.serializeChats(db.prepare('SELECT id,title,scroll_top,revision,model_selection,model_selection_revision,conversation_kind FROM chats ORDER BY id').all())
        .map(row => [row.id, row.conversationKind]), [['legacy', 'standard'], ['studio', 'plugin-studio']]);
});

test('conversation kind and registry migration rolls back atomically on schema failure', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,is_admin INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE chats(id TEXT PRIMARY KEY,title TEXT NOT NULL,scroll_top INTEGER NOT NULL DEFAULT 0,user_id TEXT REFERENCES users(id),revision INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT,chat_id TEXT NOT NULL,role TEXT NOT NULL,content TEXT NOT NULL,telemetry_json TEXT);
        INSERT INTO users VALUES('u','user','synthetic',0); INSERT INTO chats(id,title,user_id) VALUES('old','old','u');`);
    const proxy = { exec(sql) { if (sql.includes('CREATE TABLE IF NOT EXISTS chatbot_plugins')) throw new Error('injected'); return db.exec(sql); },
        prepare(sql) { return db.prepare(sql); }, get isTransaction() { return db.isTransaction; } };
    assert.throws(() => schema.initializeSchema(proxy), /injected/);
    assert.equal(db.prepare('PRAGMA table_info(chats)').all().some(column => column.name === 'conversation_kind'), false);
    assert.equal(db.prepare("SELECT title FROM chats WHERE id='old'").get().title, 'old');
    db.close();
});

test('plugins require an owner-owned Plugin Studio conversation and remain private', t => {
    const db = fixture(t);
    studio(db, 'studio-u'); studio(db, 'studio-v', 'v');
    const plugin = plugins.createPlugin({ db, ownerId: 'u', name: 'Private', developmentChatId: 'studio-u', id: '00000000-0000-4000-8000-000000000002' });
    assert.equal(plugin.ownerId, 'u');
    assert.equal(plugins.listPlugins({ db, ownerId: 'v' }).length, 0);
    assert.throws(() => plugins.createPlugin({ db, ownerId: 'v', name: 'Forged', developmentChatId: 'studio-u' }), { code: 'PLUGIN_STUDIO_CONVERSATION_REQUIRED' });
    assert.throws(() => plugins.createPlugin({ db, ownerId: 'u', name: 'Wrong kind', developmentChatId: 'legacy' }), { code: 'PLUGIN_STUDIO_CONVERSATION_REQUIRED' });
    assert.throws(() => plugins.createVersion({ db, ownerId: 'v', pluginId: plugin.pluginId,
        manifest: manifest(plugin.pluginId), definition: { operation: 'x' } }), { code: 'PLUGIN_NOT_FOUND' });
});

test('version metadata hashes are server generated and edits stop at Testing', t => {
    const db = fixture(t), plugin = create(db), definition = { definitionVersion: 1, outputs: {} };
    const version = plugins.createVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, manifest: manifest(plugin.pluginId), definition });
    assert.match(version.manifestHash, /^[0-9a-f]{64}$/);
    assert.match(version.definitionHash, /^[0-9a-f]{64}$/);
    const row = db.prepare('SELECT * FROM chatbot_plugin_versions WHERE plugin_id=? AND version=?').get(plugin.pluginId, '1.0.0');
    assert.equal(row.runtime_kind, 'declarative'); assert.equal(row.lifecycle_state, 'Draft');
    plugins.transitionVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '1.0.0', nextState: 'Testing' });
    assert.throws(() => db.prepare("UPDATE chatbot_plugin_versions SET definition_json='{}' WHERE plugin_id=? AND version='1.0.0'").run(plugin.pluginId), /immutable/);
    assert.throws(() => db.prepare("DELETE FROM chatbot_plugin_versions WHERE plugin_id=? AND version='1.0.0'").run(plugin.pluginId), /immutable/);
    assert.throws(() => plugins.transitionVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '1.0.0', nextState: 'Approved' }), { code: 'PLUGIN_TEST_EVIDENCE_REQUIRED' });
    assert.throws(() => plugins.transitionVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '1.0.0', nextState: 'Active' }), { code: 'PLUGIN_INVALID_TRANSITION' });
});

test('only Draft versions can be replaced and hashes follow canonical definition bytes', t => {
    const db = fixture(t), plugin = create(db);
    const first = plugins.createVersion({ db, ownerId: 'u', pluginId: plugin.pluginId,
        manifest: manifest(plugin.pluginId), definition: { definitionVersion: 1, outputs: {} } });
    const updated = plugins.updateDraftVersion({ db, ownerId: 'u', pluginId: plugin.pluginId,
        manifest: manifest(plugin.pluginId), definition: { definitionVersion: 1, outputs: { value: { op: 'number', value: 3 } } } });
    assert.notEqual(updated.definitionHash, first.definitionHash);
    plugins.transitionVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '1.0.0', nextState: 'Testing' });
    assert.throws(() => plugins.updateDraftVersion({ db, ownerId: 'u', pluginId: plugin.pluginId,
        manifest: manifest(plugin.pluginId), definition: { operation: 'changed' } }), { code: 'PLUGIN_VERSION_IMMUTABLE' });
});

test('approval requires matching test evidence; activation, rollback and deletion preserve pointer integrity', t => {
    const db = fixture(t), plugin = create(db);
    const add = version => plugins.createVersion({ db, ownerId: 'u', pluginId: plugin.pluginId,
        manifest: manifest(plugin.pluginId, version), definition: { definitionVersion: 1, outputs: {} } });
    const first = add('1.0.0');
    plugins.transitionVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '1.0.0', nextState: 'Testing' });
    assert.throws(() => plugins.transitionVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '1.0.0', nextState: 'Approved',
        testEvidence: { passed: true, testRunId: 'synthetic', manifestHash: '0'.repeat(64), definitionHash: first.definitionHash } }), { code: 'PLUGIN_TEST_EVIDENCE_REQUIRED' });
    const evidence = { passed: true, testRunId: 'isolated-fixture-run', manifestHash: first.manifestHash, definitionHash: first.definitionHash };
    plugins.transitionVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '1.0.0', nextState: 'Approved', testEvidence: evidence });
    const approved = db.prepare("SELECT approved_by,approved_at,approval_test_run_id,approval_evidence_hash FROM chatbot_plugin_versions WHERE plugin_id=? AND version='1.0.0'").get(plugin.pluginId);
    assert.equal(approved.approved_by, 'u'); assert.equal(approved.approval_test_run_id, evidence.testRunId);
    assert.match(approved.approval_evidence_hash, /^[0-9a-f]{64}$/);
    assert.throws(() => db.prepare('UPDATE chatbot_plugins SET active_version=? WHERE plugin_id=?').run('1.0.0', plugin.pluginId), /invalid/);
    plugins.transitionVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '1.0.0', nextState: 'Active' });
    assert.equal(db.prepare('SELECT active_version FROM chatbot_plugins WHERE plugin_id=?').get(plugin.pluginId).active_version, '1.0.0');
    const second = add('2.0.0');
    plugins.transitionVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '2.0.0', nextState: 'Testing' });
    plugins.transitionVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '2.0.0', nextState: 'Approved',
        testEvidence: { ...evidence, manifestHash: second.manifestHash, definitionHash: second.definitionHash } });
    plugins.transitionVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '2.0.0', nextState: 'Active' });
    assert.equal(db.prepare("SELECT lifecycle_state FROM chatbot_plugin_versions WHERE plugin_id=? AND version='1.0.0'").get(plugin.pluginId).lifecycle_state, 'Disabled');
    assert.equal(db.prepare('SELECT active_version FROM chatbot_plugins WHERE plugin_id=?').get(plugin.pluginId).active_version, '2.0.0');
    plugins.transitionVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '1.0.0', nextState: 'Active' });
    assert.equal(db.prepare('SELECT active_version FROM chatbot_plugins WHERE plugin_id=?').get(plugin.pluginId).active_version, '1.0.0');
    assert.throws(() => plugins.deletePlugin({ db, ownerId: 'u', pluginId: plugin.pluginId }), { code: 'PLUGIN_DELETE_BLOCKED' });
    plugins.transitionVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '1.0.0', nextState: 'Disabled' });
    plugins.deletePlugin({ db, ownerId: 'u', pluginId: plugin.pluginId });
    assert.equal(plugins.listPlugins({ db, ownerId: 'u' }).length, 0);
    assert.throws(() => plugins.transitionVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '2.0.0', nextState: 'Active' }), { code: 'PLUGIN_VERSION_NOT_FOUND' });
});

test('reserved isolated-executable runtime is metadata only and malformed manifests fail closed', t => {
    const db = fixture(t), plugin = create(db);
    const entry = plugins.createVersion({ db, ownerId: 'u', pluginId: plugin.pluginId,
        manifest: manifest(plugin.pluginId, '1.0.0', 'isolated-executable'), definition: { artifactHash: 'pending' } });
    assert.equal(entry.runtimeKind, 'isolated-executable');
    assert.throws(() => plugins.createVersion({ db, ownerId: 'u', pluginId: plugin.pluginId,
        manifest: { ...manifest(plugin.pluginId, '2.0.0'), permissions: { network: ['*'], filesystem: [], database: [] } }, definition: {} }),
    { code: 'PLUGIN_INVALID_MANIFEST' });
    assert.equal(db.prepare('SELECT count(*) n FROM chatbot_plugin_versions').get().n, 1);
});

test('Plugin Studio API derives owner from session and rejects cross-origin mutations', async t => {
    const { Readable } = require('node:stream'), { EventEmitter } = require('node:events');
    const routes = require('../core/plugin-registry-routes'), db = fixture(t);
    studio(db, 'studio-u'); studio(db, 'studio-v', 'v');
    const invoke = async ({ method='POST', url='/api/plugin-studio/plugins', body={}, user='u', origin='http://localhost' }={}) => {
        const req = Readable.from(method === 'GET' ? [] : [JSON.stringify(body)]);
        Object.assign(req, { method, url, headers: { host: 'localhost', origin, 'sec-fetch-site': origin ? 'same-origin' : 'cross-site' } });
        const res = new EventEmitter(); res.writeHead = status => { res.status = status; }; res.end = text => { res.body = text ? JSON.parse(text) : null; };
        await routes.createRoute({ db, authenticate: () => user ? { id: user } : null,
            revalidate: (_req, initial) => initial.id === user })(req, res);
        return res;
    };
    const created = await invoke({ body: { name: 'Private', description: '', developmentChatId: 'studio-u', ownerId: 'v' } });
    assert.equal(created.status, 400); // caller cannot supply an owner field
    const valid = await invoke({ body: { name: 'Private', description: '', developmentChatId: 'studio-u' } });
    assert.equal(valid.status, 201); assert.equal(valid.body.ownerId, 'u');
    const firstVersion = await invoke({ url: `/api/plugin-studio/plugins/${valid.body.pluginId}/versions`,
        body: { manifest: manifest(valid.body.pluginId), definition: { definitionVersion: 1, outputs: {} } } });
    assert.equal(firstVersion.status, 201);
    const ownDetail = await invoke({ method: 'GET', url: `/api/plugin-studio/plugins/${valid.body.pluginId}` });
    assert.equal(ownDetail.status, 200); assert.equal(ownDetail.body.versions[0].version, '1.0.0');
    const ownVersion = await invoke({ method: 'GET', url: `/api/plugin-studio/plugins/${valid.body.pluginId}/versions/1.0.0` });
    assert.equal(ownVersion.status, 200); assert.equal(ownVersion.body.manifest.pluginId, valid.body.pluginId);
    assert.equal((await invoke({ method: 'GET', url: `/api/plugin-studio/plugins/${valid.body.pluginId}`, user: 'v' })).status, 404);
    assert.equal((await invoke({ method: 'GET', url: `/api/plugin-studio/plugins/${valid.body.pluginId}/versions/1.0.0`, user: 'v' })).status, 404);
    const foreign = await invoke({ method: 'POST', url: `/api/plugin-studio/plugins/${valid.body.pluginId}/versions`, user: 'v',
        body: { manifest: manifest(valid.body.pluginId), definition: {} } });
    assert.equal(foreign.status, 404);
    const crossOrigin = await invoke({ body: { name: 'Nope', developmentChatId: 'studio-u' }, origin: 'http://attacker.invalid' });
    assert.equal(crossOrigin.status, 403);
    const ownList = await invoke({ method: 'GET', url: '/api/plugin-studio/plugins' });
    assert.equal(ownList.body.length, 1);
    assert.equal((await invoke({ method: 'GET', url: '/api/plugin-studio/plugins', user: 'v' })).body.length, 0);
});

test('chat client creates and restores standard and Studio conversations independently', () => {
    const fs = require('node:fs'), app = fs.readFileSync('public/app.js', 'utf8'), html = fs.readFileSync('public/index.html', 'utf8');
    assert.match(html, /id="newPluginStudio"/);
    assert.match(html, />Plugin Studio<\/button>/);
    assert.doesNotMatch(html, /id="myPlugins"/);
    assert.match(html, /id="newChat"/);
    assert.match(app, /async function createConversation\(conversationKind = 'standard'\)/);
    assert.match(app, /body: conversationKind === 'plugin-studio' \? JSON\.stringify\(\{ conversationKind \}\)/);
    assert.match(app, /body: JSON\.stringify\(\{ title: 'New Plugin' \}\)/);
    assert.match(app, /newPluginStudioButton\?\.addEventListener\('click', openPluginLibrary\)/);
    assert.doesNotMatch(app, /newPluginStudioButton\?\.addEventListener\('click', \(\) => void createConversation/);
    assert.match(app, /conversationKind: serverChat\.conversationKind === 'plugin-studio'/);
    assert.match(app, /conversationKind === 'plugin-studio' \? 'conversation' : null/);
    assert.match(app, /selectConversation\(chatData\.modelSelection/);
});

test('Studio interface is draft-only, safely renders registry content, and blocks ordinary inference', () => {
    const fs = require('node:fs'), app = fs.readFileSync('public/app.js', 'utf8'), html = fs.readFileSync('public/index.html', 'utf8'), server = fs.readFileSync('server.js', 'utf8');
    assert.match(html, /id="pluginStudioView"/);
    assert.match(app, /element\.textContent = String\(text\)/);
    assert.match(app, /manifestEditor\.value = JSON\.stringify/);
    assert.match(app, /definitionEditor\.value = JSON\.stringify/);
    assert.match(app, /JSON\.parse\(manifestEditor\.value\)/);
    assert.match(app, /JSON\.parse\(definitionEditor\.value\)/);
    assert.throws(() => JSON.parse('{invalid json'), SyntaxError);
    assert.match(app, /Manifest JSON is invalid\./);
    assert.match(app, /Definition JSON is invalid\./);
    assert.match(app, /manifestEditor\.readOnly = immutable/);
    assert.match(app, /definitionEditor\.readOnly = immutable/);
    assert.match(app, /originChat\?\.conversationKind === 'plugin-studio'/);
    assert.match(app, /fetch\('\/api\/plugin-studio\/chat'/);
    assert.match(app, /Use the Plugin Studio development composer/);
    assert.match(server, /chatSelection\.conversation_kind === 'plugin-studio'/);
    assert.match(server, /PLUGIN_STUDIO_INFERENCE_DISABLED/);
    assert.match(app, /Delete plugin/);
    assert.doesNotMatch(app, /studioButton\('(Test|Publish|Activate)'/);
    assert.doesNotMatch(app, /innerHTML\s*=\s*[^\n]*(plugin|detail|manifest|definition)/i);
});

test('Studio sidebar and library navigation preserve the conversation model selector', () => {
    const fs = require('node:fs'), app = fs.readFileSync('public/app.js', 'utf8'), css = fs.readFileSync('public/style.css', 'utf8');
    assert.match(app, /label: 'Chats'/);
    assert.match(app, /label: 'Plugin Chats'/);
    assert.match(app, /item\.conversationKind === 'plugin-studio' \? 'plugin-studio' : 'standard'/);
    assert.ok(app.includes("icon.textContent = '</>';"));
    assert.match(app, /chatModelPickerHome\.appendChild\(chatModelPicker\)/);
    assert.match(app, /studioModelSlot\.appendChild\(chatModelPicker\)/);
    assert.match(app, /studioViewMode = chatData\.conversationKind === 'plugin-studio' \? 'conversation' : null/);
    assert.match(app, /function openPluginLibrary\(\)/);
    assert.match(app, /function openStudioWorkspace\(\)/);
    assert.match(app, /studioNavigation\('library'/);
    assert.match(app, /studioNavigation\('workspace'/);
    assert.match(app, /Open Workspace:/);
    assert.match(app, /renameDefaultStudioConversation\(chatId, cleanName\)/);
    assert.match(app, /chatData\.title !== 'New Plugin'/);
    assert.match(app, /body: JSON\.stringify\(\{ title: 'New Plugin' \}\)/);
    assert.match(css, /\.conversation-code-icon\s*\{[^}]*color:\s*currentColor/);
    assert.doesNotMatch(css, /\.conversation-code-icon[^}]*color:\s*var\(--theme-accent\)/);
});
