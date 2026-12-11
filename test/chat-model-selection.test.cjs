'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const schema = require('../core/database-schema');
const { createRoute, resolveInitialSelection, validateDefaultSelection, serializeChats } = require('../core/chat-model-selection');

function fixture(t) {
    const db = new DatabaseSync(':memory:'); schema.initializeSchema(db);
    db.exec("INSERT INTO users VALUES('u','user','synthetic',0),('other','other','synthetic',0); INSERT INTO chats(id,title,user_id,model_selection,model_selection_revision) VALUES('c','one','u',NULL,0),('same-owner-chat','two','u',NULL,0),('other-chat','three','other',NULL,0)");
    t.after(() => db.close());
    const transaction = callback => { db.exec('BEGIN IMMEDIATE'); try { const value = callback(); db.exec('COMMIT'); return value; } catch (e) { db.exec('ROLLBACK'); throw e; } };
    return { db, transaction };
}

test('authorized catalog selection uses compare-and-set and rejects stale and cross-user writes', async t => {
    const f = fixture(t), user = { id: 'u' }, allowed = [{ providerId: 'local', model: 'qwen' }];
    const route = createRoute({ db: f.db, authenticate: () => user, catalog: async () => allowed, transaction: f.transaction });
    const call = async (chat, body, identity = user) => {
        const req = Readable.from([JSON.stringify(body)]);
        Object.assign(req, { method: 'PATCH', headers: { host: 'localhost', origin: 'http://localhost', 'x-chatbot-action': 'chat-model-selection' } });
        const res = new EventEmitter(); res.writeHead = status => { res.status = status; }; res.end = value => { res.body = JSON.parse(value); };
        const handler = createRoute({ db: f.db, authenticate: () => identity, catalog: async () => allowed, transaction: f.transaction });
        await handler(req, res, chat); return res;
    };
    const pair = { providerId: 'local', model: 'qwen' };
    const updated = await call('c', { modelSelection: pair, expectedSelectionRevision: 0 });
    assert.equal(updated.status, 200); assert.equal(updated.body.modelSelectionRevision, 1);
    assert.deepEqual(JSON.parse(f.db.prepare("SELECT model_selection FROM chats WHERE id='c'").get().model_selection), pair);
    assert.equal(f.db.prepare("SELECT model_selection FROM chats WHERE id='same-owner-chat'").get().model_selection, null);
    const stale = await call('c', { modelSelection: null, expectedSelectionRevision: 0 });
    assert.equal(stale.status, 409); assert.equal(stale.body.modelSelectionRevision, 1); assert.deepEqual(stale.body.modelSelection, pair);
    const foreign = await call('other-chat', { modelSelection: pair, expectedSelectionRevision: 0 });
    assert.equal(foreign.status, 404);
    const forged = await call('c', { modelSelection: { providerId: 'unknown', model: 'forged' }, expectedSelectionRevision: 1 });
    assert.equal(forged.status, 400); assert.equal(f.db.prepare("SELECT model_selection_revision FROM chats WHERE id='c'").get().model_selection_revision, 1);
    const reset = await call('c', { modelSelection: null, expectedSelectionRevision: 1 });
    assert.equal(reset.status, 200); assert.equal(reset.body.modelSelection, null); assert.equal(reset.body.modelSelectionRevision, 2);
});

test('concurrent model writes to one conversation produce one winner and one revision conflict', async t => {
    const f = fixture(t), user = { id: 'u' }, allowed = [{ providerId: 'local', model: 'qwen' }];
    const call = async modelSelection => {
        const req = Readable.from([JSON.stringify({ modelSelection, expectedSelectionRevision: 0 })]);
        Object.assign(req, { method: 'PATCH', headers: { host: 'localhost', origin: 'http://localhost', 'x-chatbot-action': 'chat-model-selection' } });
        const res = new EventEmitter(); res.writeHead = status => { res.status = status; }; res.end = body => { res.body = JSON.parse(body); };
        await createRoute({ db: f.db, authenticate: () => user, catalog: async () => allowed, transaction: f.transaction })(req, res, 'c');
        return res.status;
    };
    const statuses = await Promise.all([call(allowed[0]), call(null)]);
    assert.deepEqual(statuses.sort(), [200, 409]);
    assert.equal(f.db.prepare("SELECT model_selection_revision FROM chats WHERE id='c'").get().model_selection_revision, 1);
    assert.equal(f.db.prepare("SELECT model_selection FROM chats WHERE id='same-owner-chat'").get().model_selection, null);
});

test('new chats prefer saved user default; application default is captured only when authorized', () => {
    const user = { providerId: 'saved', model: 'unavailable-alias' };
    assert.deepEqual(resolveInitialSelection(user, { providerId: 'app', model: 'default' }, []), user);
    const choices = [{ providerId: 'app', model: 'default' }];
    assert.deepEqual(resolveInitialSelection(null, choices[0], choices), choices[0]);
    assert.equal(resolveInitialSelection(null, choices[0], []), null);
});

test('user default validation allows exact authorized models and preserves unavailable existing defaults', () => {
    const saved = { providerId: 'local', model: 'removed-model' };
    const allowed = [{ providerId: 'local', model: 'qwen' }];
    assert.deepEqual(validateDefaultSelection({ providerId: 'local', model: 'qwen' }, null, allowed), allowed[0]);
    assert.deepEqual(validateDefaultSelection(saved, saved, []), saved);
    assert.equal(validateDefaultSelection({ providerId: 'unknown', model: 'forged' }, null, allowed), undefined);
    assert.equal(validateDefaultSelection({ providerId: 'local', model: 'qwen', backendModelIdentity: 'forged' }, null, allowed), undefined);
    assert.equal(validateDefaultSelection(null, saved, []), null);
});

test('new conversation captures the current user default without changing existing conversations', t => {
    const f = fixture(t), { insertChat } = require('../core/chat-model-selection');
    // Exercise the same insertion helper against a disposable database.
    f.db.prepare("INSERT INTO user_settings(user_id,model_selection) VALUES('u',?)").run(JSON.stringify({ providerId: 'local', model: 'first' }));
    insertChat(f.db, 'new-before-change', 'before', 'u');
    f.db.prepare("UPDATE user_settings SET model_selection=? WHERE user_id='u'")
        .run(JSON.stringify({ providerId: 'local', model: 'second' }));
    insertChat(f.db, 'new-after-change', 'after', 'u');
    const read = id => f.db.prepare('SELECT model_selection FROM chats WHERE id=?').get(id).model_selection;
    assert.deepEqual(JSON.parse(read('new-before-change')), { providerId: 'local', model: 'first' });
    assert.deepEqual(JSON.parse(read('new-after-change')), { providerId: 'local', model: 'second' });
    assert.equal(read('c'), null);
});

test('chat list serialization includes owned selection identity and revision while preserving null', () => {
    const chats = serializeChats([
        { id: 'one', title: 'One', scroll_top: 0, revision: 3, model_selection: '{"providerId":"local","model":"qwen"}', model_selection_revision: 2 },
        { id: 'two', title: 'Two', scroll_top: 0, revision: 0, model_selection: null, model_selection_revision: 0 }
    ]);
    assert.deepEqual(chats.map(chat => [chat.modelSelection, chat.modelSelectionRevision]), [
        [{ providerId: 'local', model: 'qwen' }, 2], [null, 0]
    ]);
});

test('client selector restoration and selection writes are scoped to the active conversation', () => {
    const fs = require('node:fs'), selector = fs.readFileSync('public/model-selector.js', 'utf8'), app = fs.readFileSync('public/app.js', 'utf8');
    assert.match(selector, /selectConversation\(selection,isCurrent/);
    assert.match(selector, /saveActiveConversationModelSelection/);
    assert.match(app, /modelSelectionRevision: originChat\.modelSelectionRevision/);
    assert.match(app, /chatStore\.chats\[g\.chatId\] === g\.chat/);
    assert.match(app, /captureDefault\(\)/);
});
