'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const schema = require('../core/database-schema');
const { createStore } = require('../core/connections');
const chatModels = require('../core/chat-models');
const chats = require('../core/chat-model-selection');
const { createRoute } = require('../core/plugin-studio-generation');

function generatedSse() {
    const content = JSON.stringify({ manifest: { name: 'Capacity Helper', description: 'Calculates capacity.',
        entryPoint: 'capacity/v1', runtime: { kind: 'declarative' },
        inputSchema: { type: 'object', additionalProperties: false, properties: { size: { type: 'number', minimum: 0 } }, required: ['size'] },
        outputSchema: { type: 'object', additionalProperties: false, properties: { result: { type: 'number' } }, required: ['result'] },
        permissions: { network: [], filesystem: [], database: [] } },
    definition: { definitionVersion: 1, outputs: { result: { op: 'input', field: 'size' } } } });
    return new Response([
        `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`,
        'data: [DONE]\n\n'
    ].join(''));
}

function reply() {
    const res = new EventEmitter();
    res.headersSent = false; res.destroyed = false; res.writableFinished = false; res.output = '';
    res.writeHead = status => { res.status = status; res.headersSent = true; };
    res.write = value => { res.output += String(value); };
    res.end = value => { res.output += value ? String(value) : ''; res.writableFinished = true; res.emit('finish'); };
    return res;
}

function request(body, chatId) {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    Object.assign(req, { method: 'POST', url: '/api/plugin-studio/generate', userId: 'u', sessionToken: 'session-u',
        headers: { host: 'localhost', origin: 'http://localhost', 'sec-fetch-site': 'same-origin' } });
    return req;
}

test('Admin connection save and reload preserve per-model structured output through selection and generation', async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-capability-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const store = createStore(path.join(directory, 'chatbot-connections.json'));
    const model = (id, mode) => ({ id, name: id, enabled: true, chat: true,
        parameters: ['temperature', 'max_tokens'], defaults: {}, capabilities: { structuredOutput: mode } });
    const source = { version: 1, revision: 0, defaultId: 'llama', connections: [
        { id: 'llama', name: 'Local llama.cpp', adapter: 'llama.cpp', providerType: 'llama.cpp',
            endpoint: 'http://127.0.0.1:8080', model: 'qwen:latest', backendModelIdentity: 'C:\\models\\qwen.gguf',
            credentialRef: 'local-api-key', parameters: ['temperature', 'max_tokens'], capabilities: { streaming: true, models: true,
                thinking: false, vision: false, tools: false }, contextLimit: null, enabled: true,
            models: [model('qwen:latest', 'json_schema')] },
        { id: 'mac-mini-ollama', name: 'Mac Mini Ollama', adapter: 'ollama', providerType: 'ollama',
            endpoint: 'http://127.0.0.1:11434', model: 'devstral-small-2:24b', credentialRef: null,
            parameters: ['temperature', 'max_tokens'], capabilities: { streaming: true, models: true,
                thinking: false, vision: false, tools: false }, contextLimit: null, enabled: true,
            models: [model('devstral-small-2:24b', 'json_schema')] }
    ] };
    const saved = await store.save(source);
    const reloaded = await createStore(path.join(directory, 'chatbot-connections.json')).read();
    assert.equal(saved.connections[0].models[0].capabilities.structuredOutput, 'json_schema');
    assert.equal(reloaded.connections[1].models[0].capabilities.structuredOutput, 'json_schema');

    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    schema.initializeSchema(db);
    db.exec("INSERT INTO users(id,username,password_hash,is_admin) VALUES('u','user','synthetic',0)");
    chats.insertChat(db, 'studio-llama', 'Llama Studio', 'u', { providerId: 'llama', model: 'qwen:latest' }, 'plugin-studio');
    chats.insertChat(db, 'studio-ollama', 'Ollama Studio', 'u', { providerId: 'mac-mini-ollama', model: 'devstral-small-2:24b' }, 'plugin-studio');

    const calls = [];
    const providers = {
        async models(provider) {
            return [{ id: provider.adapter === 'llama.cpp' ? provider.backendModelIdentity : provider.model }];
        },
        async chat(provider, _input, options) { calls.push({ provider, options }); return generatedSse(); }
    };
    const route = createRoute({ db, connections: store, providers,
        authenticate: req => req.userId ? { id: req.userId } : null,
        revalidate: (_req, user) => user.id === 'u', getSessionIdentity: req => req.sessionToken,
        specification: 'Test protocol.' });

    for (const [index, modelSelection] of [
        { providerId: 'llama', model: 'qwen:latest' },
        { providerId: 'mac-mini-ollama', model: 'devstral-small-2:24b' }
    ].entries()) {
        const selected = chatModels.resolve(reloaded, modelSelection, null);
        assert.equal(selected.capabilities.structuredOutput, 'json_schema');
        const res = reply();
        const body = { chatId: index === 0 ? 'studio-llama' : 'studio-ollama',
            instruction: 'Make a capacity helper.', requestId: require('node:crypto').randomUUID(), modelSelectionRevision: 0 };
        await route(request(body, body.chatId), res);
        assert.equal(res.status, 200, res.output);
        assert.equal(calls[index].provider.capabilities.structuredOutput, 'json_schema');
        assert.equal(calls[index].options.structuredOutput.mode, 'json_schema');
        assert.ok(calls[index].options.structuredOutput.schema);
    }
});

test('Studio generation remains fail-closed for a genuinely unverified model', async t => {
    const db = new DatabaseSync(':memory:'); t.after(() => db.close());
    schema.initializeSchema(db);
    db.exec("INSERT INTO users(id,username,password_hash,is_admin) VALUES('u','user','synthetic',0)");
    chats.insertChat(db, 'studio', 'Studio', 'u', { providerId: 'local', model: 'model-a' }, 'plugin-studio');
    const config = { revision: 1, defaultId: 'local', connections: [{ id: 'local', name: 'Local', adapter: 'ollama',
        endpoint: 'http://127.0.0.1:11434', model: 'model-a', credentialRef: null, parameters: ['max_tokens'],
        capabilities: { streaming: true, models: true }, contextLimit: null, enabled: true,
        models: [{ id: 'model-a', name: 'Model A', enabled: true, chat: true, parameters: ['max_tokens'], defaults: {} }] }] };
    let inferenceCalls = 0;
    const route = createRoute({ db, connections: { async read() { return structuredClone(config); } },
        providers: { async models() { return [{ id: 'model-a' }]; }, async chat() { inferenceCalls++; return generatedSse(); } },
        authenticate: req => req.userId ? { id: 'u' } : null, getSessionIdentity: req => req.sessionToken,
        specification: 'Test protocol.' });
    const body = { chatId: 'studio', instruction: 'Generate.', requestId: require('node:crypto').randomUUID(), modelSelectionRevision: 0 };
    const res = reply(); await route(request(body, body.chatId), res);
    assert.equal(res.status, 409);
    assert.equal(JSON.parse(res.output).code, 'STUDIO_STRUCTURED_OUTPUT_UNAVAILABLE');
    assert.equal(inferenceCalls, 0);
});
