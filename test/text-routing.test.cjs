'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const preferences = require('../core/routing-preferences');
const routing = require('../core/text-routing');

const pair = (providerId, model) => ({ providerId, model });
function fixture(t) {
    const db = new DatabaseSync(':memory:');
    require('../core/database-schema').initializeSchema(db);
    db.exec("INSERT INTO users VALUES('u','User','synthetic',0)");
    t.after(() => db.close());
    const config = { version: 1, revision: 4, defaultId: 'local', connections: [
        { id: 'local', name: 'Local llama', adapter: 'llama.cpp', endpoint: 'http://127.0.0.1:8080/v1', model: 'mistral',
            credentialRef: 'local-api-key', enabled: true, parameters: [], capabilities: { streaming: true, models: true },
            models: [{ id: 'mistral', name: 'Mistral', enabled: true, chat: true, parameters: [], defaults: {} }] },
        { id: 'mac-mini-ollama', name: 'Mac Mini', adapter: 'ollama', endpoint: 'http://192.168.1.25:11434', model: 'qwen',
            credentialRef: null, privateNetwork: true, enabled: true, parameters: [], capabilities: { streaming: true, models: true },
            models: [{ id: 'qwen', name: 'Qwen', enabled: true, chat: true, parameters: [], defaults: {} }] }
    ] };
    const discovered = new Map([['local', ['mistral']], ['mac-mini-ollama', ['qwen']]]);
    const connections = { read: async () => config };
    const providers = { models: async c => (discovered.get(c.id) || []).map(id => ({ id })) };
    const models = config.connections.map(c => pair(c.id, c.model));
    const value = preferences.defaults();
    value.enabled = true;
    value.priorities.text = [models[1], models[0]];
    value.fallback = 'next-eligible';
    preferences.save(db, 'u', value, models);
    return { db, config, discovered, connections, providers, models, value };
}

test('disabled routing leaves manual selection and performs no provider discovery', async t => {
    const f = fixture(t); preferences.save(f.db, 'u', { ...f.value, enabled: false }, f.models);
    f.providers.models = async () => { throw Error('discovery should not run'); };
    assert.equal(await routing.select({ ...f, user: 'u', selection: f.models[0], authorize: () => true }), null);
});

test('text priorities run before the conversation default without mutating it', async t => {
    const f = fixture(t), selectedDefault = { ...f.models[0] }, before = JSON.stringify(f.config);
    const result = await routing.select({ ...f, user: 'u', selection: selectedDefault, authorize: () => true, free: new Set(['mac-mini-ollama']) });
    assert.deepEqual({ providerId: result.provider.id, model: result.provider.model }, f.models[1]);
    assert.deepEqual(result.conversationDefault, selectedDefault);
    assert.deepEqual(f.config.defaultId, 'local');
    assert.equal(JSON.stringify(f.config), before);
    assert.equal(result.decision.fallbackUsed, false);
});

test('legacy Keep and Ask preferences are ignored by text routing and selection stays conversation-scoped', async t => {
    const f = fixture(t);
    f.db.exec("INSERT INTO chats(id,title,user_id) VALUES('chat','Synthetic','u')");
    const original = pair('local', 'mistral');
    f.db.prepare("UPDATE chats SET model_selection=?,model_selection_revision=7 WHERE id='chat'").run(JSON.stringify(original));
    for (const postTask of ['keep-specialized', 'ask']) {
        preferences.save(f.db, 'u', { ...f.value, postTask }, f.models);
        const result = await routing.select({ ...f, user: 'u', chatId: 'chat', selection: original,
            authorize: () => true, free: new Set(['mac-mini-ollama']) });
        assert.equal(result.notice, 'automatic-text-routing');
        assert.equal('postTask' in result, false);
        const saved = f.db.prepare("SELECT model_selection,model_selection_revision FROM chats WHERE id='chat'").get();
        assert.equal(saved.model_selection, JSON.stringify(original));
        assert.equal(saved.model_selection_revision, 7);
    }
});

test('explicit llama backend identity resolves a configured alias for availability only', async t => {
    const f = fixture(t), local = f.config.connections[0], backendPath = String.raw`C:\AI\models\qwen.gguf`;
    local.backendModelIdentity = backendPath;
    f.discovered.set('mac-mini-ollama', []);
    f.discovered.set('local', [backendPath]);
    const result = await routing.select({ ...f, user: 'u', selection: f.models[0], authorize: () => true,
        free: new Set(['mac-mini-ollama']) });
    assert.equal(result.provider.id, 'local');
    assert.equal(result.provider.model, 'mistral');
    assert.equal(result.provider.backendModelIdentity, backendPath);
    assert.deepEqual(result.decision.selected, f.models[0]);
    assert.deepEqual(result.conversationDefault, f.models[0]);
});

test('discovery identities remain exact without mapping and stale or ambiguous mappings fail closed', async t => {
    const f = fixture(t), local = f.config.connections[0], backendPath = String.raw`C:\AI\models\qwen.gguf`;
    f.discovered.set('mac-mini-ollama', []);
    f.discovered.set('local', [backendPath]);
    await assert.rejects(routing.select({ ...f, user: 'u', selection: f.models[0], authorize: () => true,
        free: new Set(['mac-mini-ollama']) }), { code: 'TEXT_PROVIDER_UNAVAILABLE' });

    local.backendModelIdentity = backendPath;
    f.discovered.set('local', [String.raw`C:\AI\models\replacement.gguf`]);
    await assert.rejects(routing.select({ ...f, user: 'u', selection: f.models[0], authorize: () => true,
        free: new Set(['mac-mini-ollama']) }), { code: 'TEXT_PROVIDER_UNAVAILABLE' });
    assert.equal(routing.hasUnambiguousDiscoveredIdentity([{ id: backendPath }], backendPath), true);
    assert.equal(routing.hasUnambiguousDiscoveredIdentity([{ id: backendPath }, { id: backendPath }], backendPath), false);
});

test('backend identity mapping does not bypass local provider authorization', async t => {
    const f = fixture(t), local = f.config.connections[0];
    local.endpoint = 'http://10.0.0.8:8080/v1';
    local.privateNetwork = true;
    local.backendModelIdentity = String.raw`C:\AI\models\qwen.gguf`;
    f.discovered.set('mac-mini-ollama', []);
    let discovered = false;
    f.providers.models = async c => { if (c.id === 'local') discovered = true; return c.id === 'local' ? [{ id: c.model }] : []; };
    await assert.rejects(routing.select({ ...f, user: 'u', selection: f.models[0], authorize: () => true,
        free: new Set(['mac-mini-ollama']) }), { code: 'TEXT_PROVIDER_NOT_AUTHORIZED' });
    assert.equal(discovered, false);
});

test('unavailable preferred model follows next-eligible policy only', async t => {
    const f = fixture(t); f.discovered.set('mac-mini-ollama', []);
    const result = await routing.select({ ...f, user: 'u', selection: f.models[0], authorize: () => true, free: new Set(['mac-mini-ollama']) });
    assert.equal(result.provider.id, 'local');
    assert.equal(result.decision.fallbackUsed, true);
    for (const [fallback, code] of [['ask', 'TEXT_FALLBACK_CONFIRMATION_REQUIRED'], ['never', 'TEXT_FALLBACK_DISABLED']]) {
        preferences.save(f.db, 'u', { ...f.value, fallback }, f.models);
        await assert.rejects(routing.select({ ...f, user: 'u', selection: f.models[0], authorize: () => true, free: new Set(['mac-mini-ollama']) }), { code });
    }
});

test('unavailable providers fail clearly and never trigger inference retry', async t => {
    const f = fixture(t); f.discovered.set('mac-mini-ollama', []); f.discovered.set('local', []);
    await assert.rejects(routing.select({ ...f, user: 'u', selection: f.models[0], authorize: () => true, free: new Set(['mac-mini-ollama']) }), { code: 'TEXT_PROVIDER_UNAVAILABLE' });
});

test('paid cloud model is never discovered or selected by automatic text routing', async t => {
    const f = fixture(t);
    const cloud = { id: 'deepseek-cloud', name: 'Cloud', adapter: 'deepseek-chat', endpoint: 'https://api.invalid', model: 'paid-model',
        credentialRef: 'protected:deepseek-cloud', enabled: true, parameters: [], capabilities: { streaming: true },
        models: [{ id: 'paid-model', name: 'Paid', enabled: true, chat: true, parameters: [], defaults: {} }] };
    f.config.connections.push(cloud);
    const cloudPair = pair(cloud.id, cloud.model);
    preferences.save(f.db, 'u', { ...f.value, priorities: { ...f.value.priorities, text: [cloudPair] }, fallback: 'next-eligible' }, [...f.models, cloudPair]);
    let discoveredCloud = false;
    f.providers.models = async c => { if (c.id === cloud.id) discoveredCloud = true; return [{ id: c.model }]; };
    const result = await routing.select({ ...f, user: 'u', selection: f.models[0], authorize: () => true, free: new Set([cloud.id]) });
    assert.equal(result.provider.id, 'local');
    assert.equal(result.decision.fallbackUsed, true);
    assert.equal(discoveredCloud, false);
});

test('session revocation during model discovery prevents execution selection', async t => {
    const f = fixture(t); let allowed = true;
    f.providers.models = async c => { allowed = false; return [{ id: c.model }]; };
    await assert.rejects(routing.select({ ...f, user: 'u', selection: f.models[0], authorize: () => allowed, free: new Set(['mac-mini-ollama']) }), { code: 'SESSION_EXPIRED' });
});

test('cancelled request during bounded model discovery cannot be selected', async t => {
    const f = fixture(t), controller = new AbortController();
    f.providers.models = async c => { controller.abort(); return [{ id: c.model }]; };
    await assert.rejects(routing.select({ ...f, user: 'u', selection: f.models[0], authorize: () => true,
        free: new Set(['mac-mini-ollama']), signal: controller.signal }), { code: 'TEXT_ROUTING_CANCELLED' });
});

test('priority can route when the configured default is unavailable', async t => {
    const f = fixture(t); f.config.connections[0].enabled = false;
    const result = await routing.select({ ...f, user: 'u', selection: null, authorize: () => true, free: new Set(['mac-mini-ollama']) });
    assert.equal(result.provider.id, 'mac-mini-ollama');
    assert.equal(result.conversationDefault, null);
});

test('removed preferred model remains unavailable for fallback-policy evaluation', async t => {
    const f = fixture(t); f.config.connections.pop(); f.discovered.delete('mac-mini-ollama');
    const selection = f.models[0];
    const result = await routing.select({ ...f, user: 'u', selection, authorize: () => true, free: new Set(['mac-mini-ollama']) });
    assert.equal(result.provider.id, 'local');
    assert.equal(result.decision.fallbackUsed, true);
    preferences.save(f.db, 'u', { ...f.value, fallback: 'ask' }, f.models);
    await assert.rejects(routing.select({ ...f, user: 'u', selection, authorize: () => true, free: new Set(['mac-mini-ollama']) }), { code: 'TEXT_FALLBACK_CONFIRMATION_REQUIRED' });
});

test('explicitly unsupported text metadata cannot be overridden by chat registration', async t => {
    const f = fixture(t), ollama = f.config.connections[1];
    ollama.model = 'vision-only-fixture';
    ollama.models = [{ id: ollama.model, name: 'Vision only', enabled: true, chat: true, parameters: [], defaults: {} }];
    const preferred = pair(ollama.id, ollama.model);
    f.discovered.set(ollama.id, [ollama.model]);
    const discovery = require('../core/model-capabilities').createDiscovery();
    await discovery(ollama, ollama.model, { fetchImpl: async () => new Response(JSON.stringify({ capabilities: ['vision'] }), { status: 200 }), secret: async () => null });
    preferences.save(f.db, 'u', { ...f.value, priorities: { ...f.value.priorities, text: [preferred] } }, [f.models[0], preferred]);
    const result = await routing.select({ ...f, user: 'u', selection: f.models[0], authorize: () => true, free: new Set([ollama.id]) });
    assert.equal(result.provider.id, 'local');
    assert.equal(result.decision.candidates[0].reason, 'text-unsupported');
});

test('ordinary chat integration routes text only and reports the execution identity', () => {
    const server = require('node:fs').readFileSync(require.resolve('../server'), 'utf8');
    const route = server.slice(server.indexOf('if (req.method === "POST" && req.url === "/api/chat")'), server.indexOf('// Return the currently authenticated user'));
    assert(route.indexOf('if(autoVisionEnabled)') < route.indexOf("require('./core/text-routing').select"));
    assert.match(route, /!containsImage && !clientRequest\.useTools/);
    assert.match(route, /provider = textRouting\.provider/);
    assert(route.indexOf("require('./core/text-routing').select") < route.indexOf("code: 'PROVIDER_CONFIGURATION_REQUIRED'"));
    assert.match(route, /"X-Chat-Model": encodeURIComponent\(selectedConnection\?\.model \|\| provider\.model\)/);
    assert.match(route, /"X-Chat-Provider": encodeURIComponent\(provider\.name\)/);
    const app = require('node:fs').readFileSync('public/app.js', 'utf8');
    assert.match(app, /responseIdentity=\{model:decodeURIComponent\(requestModel\),provider:/);
    assert.match(app, /telemetry: \{\.\.\.responseIdentity,\.\.\.responseTelemetry\}/);
});

test('historical image references do not classify a text follow-up as a vision request', () => {
    const imageRouting = require('../core/vision-routing');
    assert.equal(imageRouting.currentImage({ messages: [
        { role: 'user', content: 'What is in this picture?\n[Chatbot image: 11111111-1111-4111-8111-111111111111]' },
        { role: 'assistant', content: 'A red car.' },
        { role: 'user', content: 'Can you elaborate?' }
    ] }), false);
});
