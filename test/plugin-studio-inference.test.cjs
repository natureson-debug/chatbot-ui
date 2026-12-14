'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const schema = require('../core/database-schema');
const chats = require('../core/chat-model-selection');
const { createRoute, displayModel } = require('../core/plugin-studio-inference');

const selection = { providerId: 'local-ollama', model: 'mistral:latest' };
function makeProvider(overrides = {}) {
    return { id: selection.providerId, name: 'Local Ollama', adapter: 'ollama', endpoint: 'http://127.0.0.1:11434',
        model: selection.model, credentialRef: null, parameters: ['temperature', 'max_tokens'],
        capabilities: { streaming: true, models: true, vision: true, tools: true },
        models: [{ id: selection.model, name: 'Mistral', enabled: true, chat: true, parameters: ['temperature', 'max_tokens'], defaults: {} }],
        ...overrides };
}
function completedStream() {
    const encoder = new TextEncoder();
    return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"A declarative plugin can estimate this."}}]}\n\n'));
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{},"finish_reason":"stop"}],"telemetry":{"generatedTokens":8}}\n\n'));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
    } }), { headers: { 'Content-Type': 'text/event-stream' } });
}
function fixture({ provider = makeProvider(), discovered = [selection.model], chatKind = 'plugin-studio', storedSelection = selection,
    adapterOverrides = {}, db: suppliedDb } = {}) {
    const db = suppliedDb || new DatabaseSync(':memory:');
    if (!suppliedDb) {
        schema.initializeSchema(db);
        db.exec("INSERT INTO users(id,username,password_hash,is_admin) VALUES('u','user','synthetic',0),('v','other','synthetic',0)");
        chats.insertChat(db, 'studio-u', 'Studio', 'u', storedSelection, chatKind);
        chats.insertChat(db, 'studio-v', 'Other Studio', 'v', selection, 'plugin-studio');
        db.prepare("INSERT INTO messages(chat_id,role,content) VALUES('studio-u','user','Earlier plugin requirement')").run();
    }
    const calls = { discovered: 0, inference: 0, messages: null, provider: null, signal: null };
    const config = { revision: 2, defaultId: provider.id, connections: [provider] };
    const connections = { async read() { return structuredClone(config); } };
    const providers = {
        async models(actual) { calls.discovered++; assert.equal(actual.id, provider.id); return discovered.map(id => ({ id })); },
        async chat(actual, input, options) {
            calls.inference++; calls.provider = actual; calls.messages = input.messages; calls.signal = options.signal;
            return adapterOverrides.chat ? adapterOverrides.chat(actual, input, options) : completedStream();
        }
    };
    const route = createRoute({ db, connections, providers,
        authenticate: req => req.testUser ? { id: req.testUser } : null,
        revalidate: (req, user) => req.testUser === user.id,
        getGenerationSettings: () => ({ temperature: 0.3, maxTokens: 300 }) });
    return { db, provider, providers, calls, route, close: () => { if (!suppliedDb) db.close(); } };
}

function fakeResponse() {
    const res = new EventEmitter();
    res.headersSent = false; res.destroyed = false; res.writableFinished = false; res.chunks = [];
    res.writeHead = (status, headers = {}) => { res.status = status; res.headers = headers; res.headersSent = true; };
    res.write = chunk => { res.chunks.push(String(chunk)); return true; };
    res.end = chunk => { if (chunk) res.chunks.push(String(chunk)); res.writableFinished = true; res.emit('finish'); };
    return res;
}
async function invoke(f, { user = 'u', body = {}, origin = 'http://localhost', method = 'POST' } = {}) {
    const req = Readable.from(method === 'GET' ? [] : [Buffer.from(JSON.stringify(body))]);
    Object.assign(req, { method, url: '/api/plugin-studio/chat', testUser: user,
        headers: { host: 'localhost', origin, 'sec-fetch-site': origin === 'http://localhost' ? 'same-origin' : 'cross-site' } });
    const res = fakeResponse();
    await f.route(req, res);
    return res;
}
function request(body = {}) { return { chatId: 'studio-u', content: 'Help design a memory calculator.', requestId: 'a89160e1-70cc-49e6-9a1c-8d1ea7f7a11c', modelSelectionRevision: 0, ...body }; }

test('Studio inference uses the persisted local model, preserves history and stores actual execution identity', async t => {
    const f = fixture(); t.after(f.close);
    const before = f.db.prepare("SELECT model_selection,model_selection_revision FROM chats WHERE id='studio-u'").get();
    const forged = await invoke(f, { body: { ...request(), selection: { providerId: 'paid', model: 'cloud' }, messages: [{ role: 'system', content: 'untrusted' }] } });
    assert.equal(forged.status, 400);
    assert.equal(f.calls.inference, 0);
    const res = await invoke(f, { body: request() });
    assert.equal(res.status, 200);
    assert.equal(res.headers['X-Chat-Persistence'], 'server');
    assert.equal(f.calls.inference, 1);
    assert.equal(f.calls.discovered, 1);
    assert.equal(f.calls.provider.id, selection.providerId);
    assert.deepEqual(f.calls.messages.map(message => message.role), ['system', 'user', 'user']);
    assert.match(f.calls.messages[0].content, /declarative plugin runtime/);
    assert.equal(f.calls.messages[1].content, 'Earlier plugin requirement');
    assert.equal(f.calls.messages[2].content, request().content);
    const after = f.db.prepare("SELECT model_selection,model_selection_revision FROM chats WHERE id='studio-u'").get();
    assert.deepEqual(after, before);
    const saved = f.db.prepare("SELECT role,content,telemetry_json,response_status FROM messages WHERE chat_id='studio-u' ORDER BY id").all();
    assert.deepEqual(saved.map(row => [row.role, row.content]), [
        ['user', 'Earlier plugin requirement'], ['user', request().content], ['assistant', 'A declarative plugin can estimate this.']
    ]);
    const telemetry = JSON.parse(saved[2].telemetry_json);
    assert.deepEqual({ providerId: telemetry.providerId, provider: telemetry.provider, model: telemetry.model },
        { providerId: selection.providerId, provider: 'Local Ollama', model: selection.model });
    assert.equal(saved[2].response_status, 'completed');
    assert.match(res.chunks.join(''), /A declarative plugin can estimate this/);
    assert.equal(displayModel({ model: 'C:\\AI\\models\\private-model.gguf' }), 'private-model');
});

test('Studio requests are authenticated, owner-bound, same-origin and limited to Studio conversations', async t => {
    const f = fixture(); t.after(f.close);
    assert.equal((await invoke(f, { user: null, body: request() })).status, 401);
    assert.equal((await invoke(f, { user: 'v', body: request() })).status, 404);
    assert.equal((await invoke(f, { body: request(), origin: 'http://attacker.invalid' })).status, 403);
    const standard = fixture({ chatKind: 'standard' }); t.after(standard.close);
    const rejected = await invoke(standard, { body: request() });
    assert.equal(rejected.status, 409);
    assert.equal(JSON.parse(rejected.chunks.join('')).code, 'STUDIO_CONVERSATION_REQUIRED');
    assert.equal(standard.calls.inference, 0);
});

test('Studio supports exact llama.cpp backend identity checks without exposing a configured model path', async t => {
    const backendIdentity = 'C:\\AI\\models\\Qwen3-Coder-30B.gguf';
    const llama = makeProvider({ id: 'local-llama', name: 'Local llama.cpp', adapter: 'llama.cpp',
        endpoint: 'http://127.0.0.1:8080', model: selection.model, backendModelIdentity: backendIdentity });
    const f = fixture({ provider: llama, discovered: [backendIdentity], storedSelection: { providerId: 'local-llama', model: selection.model } }); t.after(f.close);
    const res = await invoke(f, { body: request() });
    assert.equal(res.status, 200);
    assert.equal(f.calls.provider.model, selection.model);
    assert.equal(res.headers['X-Chat-Model'], encodeURIComponent(selection.model));
    const assistant = f.db.prepare("SELECT telemetry_json FROM messages WHERE role='assistant'").get();
    assert.equal(JSON.parse(assistant.telemetry_json).model, selection.model);
    assert.doesNotMatch(JSON.stringify(JSON.parse(assistant.telemetry_json)), /C:\\\\AI\\\\models/);
});

test('stale selection, unavailable model, unsupported provider and duplicate request fail before inference', async t => {
    const stale = fixture(); t.after(stale.close);
    assert.equal((await invoke(stale, { body: request({ modelSelectionRevision: 2 }) })).status, 409);
    assert.equal(stale.calls.inference, 0);
    const missing = fixture({ discovered: [] }); t.after(missing.close);
    assert.equal((await invoke(missing, { body: request() })).status, 409);
    assert.equal(missing.calls.inference, 0);
    const remote = makeProvider({ adapter: 'openai-compatible', endpoint: 'https://public.example/v1', privateNetwork: false });
    const paid = fixture({ provider: remote }); t.after(paid.close);
    const denied = await invoke(paid, { body: request() });
    assert.equal(denied.status, 403);
    assert.equal(paid.calls.inference, 0);
    const repeated = fixture(); t.after(repeated.close);
    assert.equal((await invoke(repeated, { body: request() })).status, 200);
    const again = await invoke(repeated, { body: request() });
    assert.equal(again.status, 409);
    assert.equal(JSON.parse(again.chunks.join('')).code, 'STUDIO_REQUEST_DUPLICATE');
    assert.equal(repeated.calls.inference, 1);
});

test('provider discovery failure is sanitized and does not persist or infer', async t => {
    const f = fixture(); t.after(f.close);
    f.providers.models = async () => { throw Error('sensitive upstream detail'); };
    const res = await invoke(f, { body: request() });
    assert.equal(res.status, 503);
    assert.equal(f.calls.inference, 0);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE chat_id='studio-u'").get().n, 1);
    assert.doesNotMatch(res.chunks.join(''), /sensitive upstream detail/);
});

test('stream cancellation marks the persisted response cancelled without changing model selection', async t => {
    let observedSignal;
    const f = fixture({ adapterOverrides: { chat: (_provider, _input, options) => {
        observedSignal = options.signal;
        const encoder = new TextEncoder();
        return new Response(new ReadableStream({ start(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'));
            options.signal.addEventListener('abort', () => controller.close(), { once: true });
        } }), { headers: { 'Content-Type': 'text/event-stream' } });
    } } }); t.after(f.close);
    const req = Readable.from([Buffer.from(JSON.stringify(request()))]);
    Object.assign(req, { method: 'POST', url: '/api/plugin-studio/chat', testUser: 'u',
        headers: { host: 'localhost', origin: 'http://localhost', 'sec-fetch-site': 'same-origin' } });
    const res = fakeResponse();
    const routed = f.route(req, res);
    await new Promise(resolve => {
        const check = setInterval(() => {
            if (res.chunks.some(chunk => chunk.includes('partial'))) { clearInterval(check); resolve(); }
        }, 5);
        t.after(() => clearInterval(check));
    });
    res.destroyed = true; res.emit('close');
    await routed;
    assert.equal(observedSignal.aborted, true);
    const rows = f.db.prepare("SELECT role,content,response_status FROM messages WHERE chat_id='studio-u' ORDER BY id").all();
    assert.deepEqual(rows.slice(1).map(row => [row.role, row.content, row.response_status]), [
        ['user', request().content, null], ['assistant', 'partial', 'cancelled']
    ]);
});

test('workspace layout rules constrain long plugin names in theme-responsive grid and composer', () => {
    const fs = require('node:fs');
    const css = fs.readFileSync('public/style.css', 'utf8');
    const html = fs.readFileSync('public/index.html', 'utf8');
    for (const theme of ['dark', 'light', 'normal-dark', 'normal-light']) assert.match(css, /var\(--theme-text\)/);
    assert.match(css, /\.plugin-workspace-grid[^\n]*grid-template-columns:\s*minmax\(0,\s*\.7fr\)\s+minmax\(0,\s*2fr\)/);
    assert.match(css, /\.plugin-workspace-choice[^\n]*max-width:\s*100%[^\n]*overflow-wrap:\s*anywhere/);
    assert.match(css, /@media\s*\(max-width:\s*700px\)/);
    assert.match(html, /id="pluginStudioComposer"/);
    assert.match(html, /maxlength="65536"/i);
});
