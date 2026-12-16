'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const schema = require('../core/database-schema');
const chats = require('../core/chat-model-selection');
const registry = require('../core/plugin-registry');
const { createRoute, parseStrictJson, MAX_OUTPUT_BYTES, MAX_TRANSPORT_BYTES, MAX_EVENT_BYTES, MAX_GENERATION_TOKENS } = require('../core/plugin-studio-generation');

const selection = { providerId: 'local-ollama', model: 'mistral:latest' };
function validProposal(overrides = {}) {
    return { manifest: { name: 'Capacity Helper', description: 'Calculates a capacity estimate.', entryPoint: 'capacity/v1',
        runtime: { kind: 'declarative' },
        inputSchema: { type: 'object', additionalProperties: false, properties: { size: { type: 'number', minimum: 0 } }, required: ['size'] },
        outputSchema: { type: 'object', additionalProperties: false, properties: { result: { type: 'number' } }, required: ['result'] },
        interaction: 'hybrid',
        permissions: { network: [], filesystem: [], database: [] } },
        definition: { definitionVersion: 1, outputs: { result: { op: 'input', field: 'size' } } }, ...overrides };
}
function rawSse(raw, { fragmentBytes = 0, onCancel, holdOpen = false } = {}) {
    const encoded = new TextEncoder().encode(raw);
    return new Response(new ReadableStream({ start(controller) {
        const size = fragmentBytes || encoded.length;
        for (let offset = 0; offset < encoded.length; offset += size) controller.enqueue(encoded.slice(offset, offset + size));
        if (!holdOpen) controller.close();
    }, cancel() { onCancel?.(); } }), { headers: { 'Content-Type': 'text/event-stream' } });
}
function sseEvents(events, options = {}) {
    const done = options.includeDone === false ? '' : 'data: [DONE]\n\n';
    return rawSse(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + done, options);
}
function sse(text, hold = false) {
    const encoder = new TextEncoder();
    return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: null }] })}\n\n`));
        if (!hold) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`));
            controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close();
        }
    } }), { headers: { 'Content-Type': 'text/event-stream' } });
}
function fixture({ content = JSON.stringify(validProposal()), kind = 'plugin-studio', selected, model = selection.model,
    adapter = 'ollama', parameters = ['temperature','max_tokens'], structuredOutput = 'json_schema',
    onDiagnostic = () => {}, useDefaultLogger = false } = {}) {
    const db = new DatabaseSync(':memory:'); schema.initializeSchema(db);
    db.exec("INSERT INTO users(id,username,password_hash,is_admin) VALUES('u','user','synthetic',0),('v','other','synthetic',0)");
    const providerId = adapter === 'ollama' ? 'local-ollama' : 'local-llama';
    chats.insertChat(db, 'studio-u', 'Plugin Chat', 'u', selected || { providerId, model }, kind);
    chats.insertChat(db, 'studio-v', 'Other', 'v', selection, 'plugin-studio');
    db.prepare("INSERT INTO messages(chat_id,role,content) VALUES('studio-u','user','Design a bounded helper')").run();
    const provider = { id: providerId, name: adapter, adapter,
        endpoint: adapter === 'ollama' ? 'http://127.0.0.1:11434' : 'http://127.0.0.1:8080',
        model, credentialRef: null, parameters, capabilities: { streaming: true, models: true },
        models: [{ id: model, name: model, enabled: true, chat: true, parameters, defaults: {},
            ...(structuredOutput ? { capabilities: { structuredOutput } } : {}) }] };
    const config = { revision: 3, defaultId: provider.id, connections: [provider] };
    const calls = { models: 0, chat: 0, input: null, options: null };
    const providers = { async models() { calls.models++; return [{ id: model }]; },
        async chat(actual, input, options) { calls.chat++; calls.input = input; calls.options = options; return sse(content); } };
    const route = createRoute({ db, connections: { async read() { return structuredClone(config); } }, providers,
        authenticate: req => req.userId ? { id: req.userId } : null,
        revalidate: (req, user) => req.userId === user.id,
        getSessionIdentity: req => req.sessionToken,
        ...(useDefaultLogger ? {} : { onDiagnostic }),
        specification: 'Synthetic specification: return strict JSON for the declarative runtime.' });
    return { db, config, providers, calls, route, close: () => db.close() };
}
function response() {
    const res = new EventEmitter(); res.headersSent = false; res.destroyed = false; res.writableFinished = false; res.output = '';
    res.writeHead = status => { res.status = status; res.headersSent = true; };
    res.write = text => { res.output += String(text); };
    res.end = text => { res.output += text ? String(text) : ''; res.writableFinished = true; res.emit('finish'); };
    return res;
}
function req(path, body, { user = 'u', session = 'session-u' } = {}) {
    const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    Object.assign(request, { method: 'POST', url: path, userId: user, sessionToken: session,
        headers: { host: 'localhost', origin: 'http://localhost', 'sec-fetch-site': 'same-origin' } });
    return request;
}
async function invoke(f, path, body, options) {
    const res = response(); await f.route(req(path, body, options), res);
    return { ...res, body: res.output ? JSON.parse(res.output) : null };
}
const genBody = (interaction = 'hybrid') => ({ chatId: 'studio-u', instruction: 'Create a capacity helper.', requestId: require('node:crypto').randomUUID(), modelSelectionRevision: 0, interaction });

test('generation validates a structured proposal, keeps it ephemeral, and creates a private Draft only after apply', async t => {
    const f = fixture(); t.after(f.close);
    const body = genBody();
    const generated = await invoke(f, '/api/plugin-studio/generate', body);
    assert.equal(generated.status, 200);
    assert.equal(generated.body.structuralValidation.valid, true);
    assert.match(generated.body.structuralValidation.message, /not functional testing/);
    assert.equal(generated.body.manifest.pluginId, generated.body.pluginId);
    assert.equal(generated.body.manifest.version, '1.0.0');
    assert.deepEqual(generated.body.provenance, { requestId: body.requestId, providerId: 'local-ollama',
        modelIdentity: 'mistral:latest', structuredOutputMode: 'json_schema', modelSelectionRevision: 0 });
    assert.equal(f.calls.chat, 1);
    assert.equal(f.calls.options.structuredOutput.mode, 'json_schema');
    assert.equal(f.calls.options.structuredOutput.schema.properties.definition.properties.outputs.additionalProperties.$ref,
        '#/definitions/expression');
    const duplicateGeneration = await invoke(f, '/api/plugin-studio/generate', body);
    assert.equal(duplicateGeneration.status, 409);
    assert.equal(duplicateGeneration.body.code, 'STUDIO_GENERATION_DUPLICATE');
    assert.equal(f.calls.chat, 1);
    assert.deepEqual(f.db.prepare("SELECT role,content FROM messages WHERE chat_id='studio-u' ORDER BY id").all().map(row => [row.role,row.content]),
        [['user','Design a bounded helper'],['user','Create a capacity helper.']]);
    assert.equal(f.calls.input.messages[0].role, 'system');
    assert.match(f.calls.input.messages[0].content, /server controls pluginId/);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM chatbot_plugins').get().n, 0);
    const applied = await invoke(f, `/api/plugin-studio/proposals/${generated.body.proposalId}/apply`, {});
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    assert.equal(applied.body.created, true);
    const plugin = registry.getPluginVersion({ db: f.db, ownerId: 'u', pluginId: applied.body.pluginId, version: '1.0.0' });
    assert.equal(plugin.lifecycleState, 'Draft');
    assert.equal(plugin.manifest.name, 'Capacity Helper');
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM chatbot_plugins').get().n, 1);
    const replay = await invoke(f, `/api/plugin-studio/proposals/${generated.body.proposalId}/apply`, {});
    assert.equal(replay.status, 410);
    assert.equal(f.calls.chat, 1);
});

test('actual generation forwards request-specific schemas for Interactive, Tool, and Hybrid', async t => {
    for (const interaction of ['interactive', 'tool', 'hybrid']) {
        const proposal = validProposal({ manifest: { ...validProposal().manifest, interaction } });
        const f = fixture({ content: JSON.stringify(proposal) }); t.after(f.close);
        const result = await invoke(f, '/api/plugin-studio/generate', genBody(interaction));
        assert.equal(result.status, 200);
        const schema = f.calls.options.structuredOutput.schema;
        assert.deepEqual(schema.properties.manifest.properties.interaction, { const: interaction });
        assert.equal(Object.hasOwn(schema.properties.definition.properties, 'ui'), interaction !== 'tool');
    }
});

test('generation rejects a proposal whose interaction classification differs from the selected requirement', async t => {
    const proposal = validProposal({ manifest: { ...validProposal().manifest, interaction: 'tool' }, definition: {
        definitionVersion: 1, outputs: { result: { op: 'input', field: 'size' } },
        ui: { uiVersion: 1, layout: 'vertical', submitMode: 'manual', inputs: [{ field: 'size', label: 'Size', component: 'invalid-component' }], outputs: [] }
    } });
    const f = fixture({ content: JSON.stringify(proposal) }); t.after(f.close);
    const result = await invoke(f, '/api/plugin-studio/generate', genBody());
    assert.equal(result.status, 422);
    assert.equal(result.body.code, 'STUDIO_PROPOSAL_INTERACTION_MISMATCH');
    assert.equal(result.body.validation.propertyPath, 'manifest.interaction');
    assert.equal(f.calls.options.structuredOutput.schema.properties.manifest.properties.interaction.const, 'hybrid');
    assert.equal(Object.hasOwn(f.calls.options.structuredOutput.schema.properties.definition.properties, 'ui'), true);
    assert.equal(f.calls.chat, 1);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM chatbot_plugins').get().count, 0);
});

test('generation carries validated optional declarative UI metadata into the unapplied proposal', async t => {
    const proposal = validProposal({ definition: { definitionVersion: 1,
        outputs: { result: { op: 'input', field: 'size' } },
        ui: { uiVersion: 1, layout: 'horizontal', submitMode: 'manual',
            inputs: [{ field: 'size', label: 'Capacity', component: 'number', size: 'standard' }],
            outputs: [{ field: 'result', label: 'Result', component: 'metric' }] } } });
    const f = fixture({ content: JSON.stringify(proposal) }); t.after(f.close);
    const result = await invoke(f, '/api/plugin-studio/generate', genBody());
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.definition.ui, proposal.definition.ui);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM chatbot_plugins').get().count, 0);
});

test('UI validation diagnostics report a safe path and constraint without generated content', async t => {
    const canary = 'GENERATED-CONTENT-CANARY';
    const proposal = validProposal({ manifest: { ...validProposal().manifest, name: canary }, definition: {
        definitionVersion: 1, outputs: { result: { op: 'input', field: 'size' } },
        ui: { uiVersion: 1, layout: 'vertical', submitMode: 'manual',
            inputs: [{ field: 'size', label: 'Size', component: 'checkbox' }], outputs: [{ field: 'result', label: 'Result', component: 'metric' }] }
    } });
    const diagnostics = [], f = fixture({ content: JSON.stringify(proposal), onDiagnostic: item => diagnostics.push(item) }); t.after(f.close);
    const body = genBody();
    const result = await invoke(f, '/api/plugin-studio/generate', body);
    assert.equal(result.status, 422);
    assert.equal(result.body.code, 'STUDIO_PLUGIN_INVALID_UI_CONTRACT');
    assert.match(result.body.error, /definition\.ui\.inputs\[0\]\.component/);
    assert.deepEqual(result.body.validation, { errorCode: 'STUDIO_PLUGIN_INVALID_UI_CONTRACT', artifactSection: 'definition.ui',
        propertyPath: 'definition.ui.inputs[0].component',
        expectedConstraint: 'Choose a component compatible with the declared input field type.' });
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0].requestId, body.requestId);
    assert.equal(diagnostics[0].failureClassification, 'ui_contract_invalid');
    assert.equal(diagnostics[0].providerId, 'local-ollama');
    assert.equal(diagnostics[0].validation.propertyPath, 'definition.ui.inputs[0].component');
    assert.equal(JSON.stringify(diagnostics).includes(canary), false);
    assert.equal(JSON.stringify(result.body).includes(canary), false);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM chatbot_plugins').get().count, 0);
});

test('default UI validation log contains request provenance and sanitized path only', async t => {
    const canary = 'PRIVATE-GENERATED-NAME';
    const proposal = validProposal({ manifest: { ...validProposal().manifest, name: canary }, definition: {
        definitionVersion: 1, outputs: { result: { op: 'input', field: 'size' } },
        ui: { uiVersion: 1, layout: 'vertical', submitMode: 'manual',
            inputs: [{ field: 'size', label: 'Size', component: 'checkbox' }], outputs: [{ field: 'result', label: 'Result', component: 'metric' }] }
    } });
    const f = fixture({ content: JSON.stringify(proposal), useDefaultLogger: true }); t.after(f.close);
    const logs = [], originalWarn = console.warn; console.warn = (...args) => logs.push(args);
    try { await invoke(f, '/api/plugin-studio/generate', genBody()); }
    finally { console.warn = originalWarn; }
    assert.equal(logs.length, 1);
    assert.equal(logs[0][0], 'PLUGIN_STUDIO_GENERATION_FAILED');
    const diagnostic = JSON.parse(logs[0][1]);
    assert.equal(diagnostic.errorCode, 'STUDIO_PLUGIN_INVALID_UI_CONTRACT');
    assert.equal(diagnostic.validation.propertyPath, 'definition.ui.inputs[0].component');
    assert.equal(diagnostic.providerId, 'local-ollama');
    assert.equal(diagnostic.structuredOutputMode, 'json_schema');
    assert.equal(JSON.stringify(logs).includes(canary), false);
});

test('UI validation rejection preserves an existing saved Draft byte-for-byte', async t => {
    const id = '00000000-0000-4000-8000-000000000001';
    const f = fixture({ content: JSON.stringify(validProposal({ definition: { definitionVersion: 1,
        outputs: { result: { op: 'input', field: 'size' } },
        ui: { uiVersion: 1, layout: 'vertical', submitMode: 'manual',
            inputs: [{ field: 'size', label: 'Size', component: 'checkbox' }], outputs: [{ field: 'result', label: 'Result', component: 'metric' }] }
    } })) }); t.after(f.close);
    const plugin = registry.createPlugin({ db: f.db, ownerId: 'u', name: 'Saved', developmentChatId: 'studio-u', id });
    const saved = validProposal();
    registry.createVersion({ db: f.db, ownerId: 'u', pluginId: id,
        manifest: { manifestVersion: 1, pluginId: id, version: '1.0.0', apiVersion: '1', ...saved.manifest }, definition: saved.definition });
    const before = f.db.prepare('SELECT manifest_hash,definition_hash FROM chatbot_plugin_versions WHERE plugin_id=?').get(plugin.pluginId);
    const body = { ...genBody(), targetPluginId: id, targetVersion: '1.0.0' };
    const result = await invoke(f, '/api/plugin-studio/generate', body);
    assert.equal(result.body.code, 'STUDIO_PLUGIN_INVALID_UI_CONTRACT');
    assert.deepEqual(f.db.prepare('SELECT manifest_hash,definition_hash FROM chatbot_plugin_versions WHERE plugin_id=?').get(plugin.pluginId), before);
});

test('existing Draft proposal applies atomically and stale Draft content is preserved', async t => {
    const f = fixture(); t.after(f.close);
    const id = '00000000-0000-4000-8000-000000000001';
    registry.createPlugin({ db: f.db, ownerId: 'u', name: 'Before', description: 'Before', developmentChatId: 'studio-u', id });
    const manifest = { ...validProposal().manifest, manifestVersion: 1, pluginId: id, version: '1.0.0', apiVersion: '1' };
    registry.createVersion({ db: f.db, ownerId: 'u', pluginId: id, manifest, definition: validProposal().definition });
    let proposed = await invoke(f, '/api/plugin-studio/generate', { ...genBody(), targetPluginId: id, targetVersion: '1.0.0' });
    assert.equal(proposed.status, 200);
    const updated = await invoke(f, `/api/plugin-studio/proposals/${proposed.body.proposalId}/apply`, {});
    assert.equal(updated.status, 200);
    assert.equal(updated.body.created, false);
    assert.equal(registry.getPlugin({ db: f.db, ownerId: 'u', pluginId: id }).name, 'Capacity Helper');

    proposed = await invoke(f, '/api/plugin-studio/generate', { ...genBody(), targetPluginId: id, targetVersion: '1.0.0' });
    const before = registry.getPluginVersion({ db: f.db, ownerId: 'u', pluginId: id, version: '1.0.0' });
    const changed = { ...before.manifest, name: 'Manual concurrent edit' };
    registry.updateDraftVersion({ db: f.db, ownerId: 'u', pluginId: id, manifest: changed, definition: before.definition });
    const stale = await invoke(f, `/api/plugin-studio/proposals/${proposed.body.proposalId}/apply`, {});
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'STUDIO_PROPOSAL_STALE');
    assert.equal(registry.getPluginVersion({ db: f.db, ownerId: 'u', pluginId: id, version: '1.0.0' }).manifest.name, 'Manual concurrent edit');
});

test('invalid JSON, duplicate keys, unsupported operations, permission escalation, and executable runtime are rejected', async t => {
    assert.throws(() => parseStrictJson('{"a":1,"a":2}'), { code: 'STUDIO_PROPOSAL_INVALID_JSON' });
    const cases = [
        '{not json',
        JSON.stringify(validProposal({ definition: { definitionVersion: 1, outputs: { result: { op: 'eval', source: 'x' } } } })),
        JSON.stringify(validProposal({ manifest: { ...validProposal().manifest, permissions: { network: ['*'], filesystem: [], database: [] } } })),
        JSON.stringify(validProposal({ manifest: { ...validProposal().manifest, runtime: { kind: 'isolated-executable' } } }))
    ];
    for (const content of cases) {
        const f = fixture({ content }); t.after(f.close);
        const result = await invoke(f, '/api/plugin-studio/generate', genBody());
        assert.equal(result.status, 422);
        assert.equal(f.calls.chat, 1);
        assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM chatbot_plugins').get().n, 0);
    }
});

test('authorization, conversation type, stale selection, session binding, and duplicate application fail closed', async t => {
    const f = fixture(); t.after(f.close);
    assert.equal((await invoke(f, '/api/plugin-studio/generate', genBody(), { user: null })).status, 401);
    assert.equal((await invoke(f, '/api/plugin-studio/generate', genBody(), { user: 'v' })).status, 404);
    const changed = await invoke(f, '/api/plugin-studio/generate', { ...genBody(), modelSelectionRevision: 1 });
    assert.equal(changed.status, 409);
    const proposal = await invoke(f, '/api/plugin-studio/generate', genBody());
    assert.equal(proposal.body.provenance.modelSelectionRevision, 0);
    assert.equal(proposal.body.provenance.structuredOutputMode, 'json_schema');
    const crossUser = await invoke(f, `/api/plugin-studio/proposals/${proposal.body.proposalId}/apply`, {}, { user: 'v' });
    assert.equal(crossUser.status, 410);
    const replayedSession = await invoke(f, `/api/plugin-studio/proposals/${proposal.body.proposalId}/apply`, {}, { session: 'other-session' });
    assert.equal(replayedSession.status, 410);
    const current = f.db.prepare("SELECT model_selection FROM chats WHERE id='studio-u'").get().model_selection;
    f.db.prepare("UPDATE chats SET model_selection=?,model_selection_revision=1 WHERE id='studio-u'")
        .run(JSON.stringify({ providerId: 'other-local', model: 'other' }));
    const staleApply = await invoke(f, `/api/plugin-studio/proposals/${proposal.body.proposalId}/apply`, {});
    assert.equal(staleApply.status, 409);
    assert.equal(staleApply.body.code, 'STUDIO_PROPOSAL_STALE');
    assert.notEqual(f.db.prepare("SELECT model_selection FROM chats WHERE id='studio-u'").get().model_selection, current);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM chatbot_plugins').get().n, 0);
    const standard = fixture({ kind: 'standard' }); t.after(standard.close);
    assert.equal((await invoke(standard, '/api/plugin-studio/generate', genBody())).status, 404);
});

test('unavailable and unapproved cloud providers cannot generate proposals', async t => {
    const f = fixture(); t.after(f.close);
    f.config.connections[0].adapter = 'openai-compatible';
    f.config.connections[0].endpoint = 'https://cloud.example/v1';
    const denied = await invoke(f, '/api/plugin-studio/generate', genBody());
    assert.equal(denied.status, 403);
    assert.equal(f.calls.chat, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM chatbot_plugins').get().n, 0);

    const unavailable = fixture(); t.after(unavailable.close);
    unavailable.providers.models = async () => { throw new Error('private upstream detail'); };
    const result = await invoke(unavailable, '/api/plugin-studio/generate', genBody());
    assert.equal(result.status, 503);
    assert.equal(unavailable.calls.chat, 0);
    assert.doesNotMatch(JSON.stringify(result.body), /private upstream detail/);
    assert.equal(unavailable.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE chat_id='studio-u'").get().n, 1);
});

test('new plugin creation and Draft insertion roll back together on a storage failure', async t => {
    const f = fixture(); t.after(f.close);
    const generated = await invoke(f, '/api/plugin-studio/generate', genBody());
    f.db.exec(`CREATE TRIGGER reject_generated_version BEFORE INSERT ON chatbot_plugin_versions
        BEGIN SELECT RAISE(ABORT,'synthetic storage failure'); END`);
    const result = await invoke(f, `/api/plugin-studio/proposals/${generated.body.proposalId}/apply`, {});
    assert.equal(result.status, 422);
    assert.doesNotMatch(JSON.stringify(result.body), /synthetic storage failure/);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM chatbot_plugins').get().n, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM chatbot_plugin_versions').get().n, 0);
});

test('oversized proposal content and cancellation do not create or modify Drafts', async t => {
    const oversized = fixture({ content: 'x'.repeat(360 * 1024) }); t.after(oversized.close);
    const large = await invoke(oversized, '/api/plugin-studio/generate', genBody());
    assert.equal(large.status, 413);
    assert.equal(large.body.code, 'STUDIO_GENERATION_CONTENT_LIMIT_EXCEEDED');
    assert.equal(oversized.db.prepare('SELECT COUNT(*) AS n FROM chatbot_plugins').get().n, 0);

    const cancelled = fixture({ content: '' }); t.after(cancelled.close);
    const pluginId = '00000000-0000-4000-8000-000000000002';
    registry.createPlugin({ db: cancelled.db, ownerId: 'u', name: 'Existing', description: 'Keep me', developmentChatId: 'studio-u', id: pluginId });
    const priorManifest = { ...validProposal().manifest, manifestVersion: 1, pluginId, version: '1.0.0', apiVersion: '1' };
    registry.createVersion({ db: cancelled.db, ownerId: 'u', pluginId, manifest: priorManifest, definition: validProposal().definition });
    const prior = registry.getPluginVersion({ db: cancelled.db, ownerId: 'u', pluginId, version: '1.0.0' });
    cancelled.providers.chat = async (_provider, _input, options) => {
        const encoder = new TextEncoder();
        return new Response(new ReadableStream({ start(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"{"}}]}\n\n'));
            options.signal.addEventListener('abort', () => controller.close(), { once: true });
        } }), { headers: { 'Content-Type': 'text/event-stream' } });
    };
    const request = req('/api/plugin-studio/generate', { ...genBody(), targetPluginId: pluginId, targetVersion: '1.0.0' });
    const res = response(); const pending = cancelled.route(request, res);
    await new Promise(resolve => setTimeout(resolve, 20));
    res.destroyed = true; res.emit('close');
    await pending;
    assert.equal(cancelled.db.prepare('SELECT COUNT(*) AS n FROM chatbot_plugins').get().n, 1);
    assert.equal(registry.getPluginVersion({ db: cancelled.db, ownerId: 'u', pluginId, version: '1.0.0' }).definitionHash, prior.definitionHash);
});

test('Standard Chat endpoint remains separate from proposal generation', async t => {
    const f = fixture({ kind: 'standard' }); t.after(f.close);
    assert.equal(await f.route(req('/api/chat', genBody()), response()), false);
    assert.equal(f.calls.chat, 0);
});

test('Studio proposal controls require explicit apply and render generated JSON as text', () => {
    const fs = require('node:fs');
    const app = fs.readFileSync('public/app.js', 'utf8');
    const html = fs.readFileSync('public/index.html', 'utf8');
    assert.match(html, /id="pluginStudioGenerate"[^>]*>Generate Plugin Proposal/);
    assert.match(html, /id="pluginStudioGenerateCancel"/);
    assert.match(html, /id="pluginStudioProposalApply"/);
    assert.match(html, /id="pluginStudioProposalDiscard"/);
    assert.match(app, /pluginApi\('\/api\/plugin-studio\/generate'/);
    assert.match(app, /window\.confirm\('Apply this structurally validated proposal/);
    assert.match(app, /pluginStudioProposalManifest\.textContent\s*=\s*JSON\.stringify/);
    assert.match(app, /pluginStudioProposalDefinition\.textContent\s*=\s*JSON\.stringify/);
    assert.match(app, /pluginStudioProposalProvenance\.textContent/);
    assert.match(app, /modelSelectionRevision !== generation\.selectionRevision/);
});

test('separate SSE transport and content budgets accept valid JSON with large ignored reasoning metadata', async t => {
    const proposal = validProposal({ manifest: { ...validProposal().manifest, name: '容量 🧮 Helper' } });
    const content = JSON.stringify(proposal);
    const f = fixture(); t.after(f.close);
    const reasoning = 'r'.repeat(380 * 1024);
    f.providers.chat = async () => sseEvents([
        { choices: [{ delta: { content, reasoning_content: reasoning }, finish_reason: null }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] }
    ]);
    const result = await invoke(f, '/api/plugin-studio/generate', genBody());
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.manifest.name, '容量 🧮 Helper');
    assert.ok(Buffer.byteLength(content) < MAX_OUTPUT_BYTES);
});

test('incremental UTF-8 decoding preserves multibyte proposal text split across SSE chunks', async t => {
    const proposal = JSON.stringify(validProposal({ manifest: { ...validProposal().manifest, name: '容量 🧮 Helper' } }));
    const f = fixture(); t.after(f.close);
    f.providers.chat = async () => sseEvents([
        { choices: [{ delta: { content: proposal }, finish_reason: null }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] }
    ], { fragmentBytes: 1 });
    const result = await invoke(f, '/api/plugin-studio/generate', genBody());
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.manifest.name, '容量 🧮 Helper');
});

test('transport, event and extracted content limits are independent and abort upstream', async t => {
    assert.equal(MAX_OUTPUT_BYTES, 350 * 1024);
    assert.equal(MAX_TRANSPORT_BYTES, 16 * 1024 * 1024);
    assert.equal(MAX_EVENT_BYTES, 512 * 1024);
    const scenarios = [
        { code: 'STUDIO_GENERATION_CONTENT_LIMIT_EXCEEDED', events: Array.from({ length: 4 }, () => ({ choices: [{ delta: { content: 'x'.repeat(100 * 1024) }, finish_reason: null }] })), holdOpen: true },
        { code: 'STUDIO_GENERATION_TRANSPORT_LIMIT_EXCEEDED', events: Array.from({ length: 36 }, (_, index) => ({ choices: [{ delta: { ...(index === 0 ? { content: JSON.stringify(validProposal()) } : {}), reasoning_content: 'r'.repeat(480 * 1024) }, finish_reason: null }] })), holdOpen: true },
        { code: 'STUDIO_GENERATION_EVENT_LIMIT_EXCEEDED', events: [{ choices: [{ delta: { content: JSON.stringify(validProposal()), reasoning_content: 'r'.repeat(520 * 1024) }, finish_reason: null }] }], holdOpen: true },
        { code: 'STUDIO_GENERATION_EVENT_LIMIT_EXCEEDED', raw: `data: ${'p'.repeat(520 * 1024)}`, holdOpen: true }
    ];
    for (const scenario of scenarios) {
        let cancelled = false;
        const diagnostics = [];
        const f = fixture({ onDiagnostic: value => diagnostics.push(value) }); t.after(f.close);
        const id = '00000000-0000-4000-8000-000000000031';
        registry.createPlugin({ db: f.db, ownerId: 'u', name: 'Preserved', description: 'Draft', developmentChatId: 'studio-u', id });
        const manifest = { ...validProposal().manifest, manifestVersion: 1, pluginId: id, version: '1.0.0', apiVersion: '1' };
        registry.createVersion({ db: f.db, ownerId: 'u', pluginId: id, manifest, definition: validProposal().definition });
        const before = registry.getPluginVersion({ db: f.db, ownerId: 'u', pluginId: id, version: '1.0.0' });
        f.providers.chat = async () => scenario.raw !== undefined ? rawSse(scenario.raw, { holdOpen: scenario.holdOpen, onCancel: () => { cancelled = true; } }) :
            sseEvents(scenario.events, { holdOpen: scenario.holdOpen, onCancel: () => { cancelled = true; } });
        const result = await invoke(f, '/api/plugin-studio/generate', { ...genBody(), targetPluginId: id, targetVersion: '1.0.0' });
        assert.equal(result.status, 413, scenario.code);
        assert.equal(result.body.code, scenario.code);
        assert.equal(cancelled, true, `${scenario.code} should cancel the upstream reader`);
        assert.equal(registry.getPluginVersion({ db: f.db, ownerId: 'u', pluginId: id, version: '1.0.0' }).definitionHash, before.definitionHash);
        assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM chatbot_plugins').get().n, 1);
        assert.equal(diagnostics.length, 1);
        assert.match(diagnostics[0].requestId, /^[a-f0-9-]{36}$/i);
        assert.equal(diagnostics[0].providerId, 'local-ollama');
        assert.equal(diagnostics[0].failureClassification,
            scenario.code === 'STUDIO_GENERATION_CONTENT_LIMIT_EXCEEDED' ? 'proposal_content_limit_exceeded' :
                scenario.code === 'STUDIO_GENERATION_TRANSPORT_LIMIT_EXCEEDED' ? 'transport_limit_exceeded' : 'event_or_buffer_limit_exceeded');
        assert.doesNotMatch(JSON.stringify(diagnostics), /Preserved|Draft|Design a bounded helper|xxxxx|rrrrr/);
    }
});

test('token limit, incomplete and malformed provider streams are classified and preserve the Draft', async t => {
    const cases = [
        { code: 'STUDIO_GENERATION_TOKEN_LIMIT_REACHED', events: [
            { choices: [{ delta: { content: JSON.stringify(validProposal()) }, finish_reason: null }] },
            { choices: [{ delta: {}, finish_reason: 'length' }] }
        ] },
        { code: 'STUDIO_GENERATION_INCOMPLETE_RESPONSE', events: [
            { choices: [{ delta: { content: JSON.stringify(validProposal()) }, finish_reason: null }] },
            { choices: [{ delta: {}, finish_reason: 'stop' }] }
        ], includeDone: false },
        { code: 'STUDIO_GENERATION_INCOMPLETE_RESPONSE', raw: 'data: {malformed}\n\n' }
    ];
    for (const item of cases) {
        const diagnostics = [];
        const f = fixture({ onDiagnostic: value => diagnostics.push(value) }); t.after(f.close);
        const id = '00000000-0000-4000-8000-000000000041';
        registry.createPlugin({ db: f.db, ownerId: 'u', name: 'Keep', description: 'Draft', developmentChatId: 'studio-u', id });
        const manifest = { ...validProposal().manifest, manifestVersion: 1, pluginId: id, version: '1.0.0', apiVersion: '1' };
        registry.createVersion({ db: f.db, ownerId: 'u', pluginId: id, manifest, definition: validProposal().definition });
        const before = registry.getPluginVersion({ db: f.db, ownerId: 'u', pluginId: id, version: '1.0.0' });
        f.providers.chat = async () => item.raw !== undefined ? rawSse(item.raw) : sseEvents(item.events, { includeDone: item.includeDone });
        const result = await invoke(f, '/api/plugin-studio/generate', { ...genBody(), targetPluginId: id, targetVersion: '1.0.0' });
        assert.equal(result.status, item.code === 'STUDIO_GENERATION_TOKEN_LIMIT_REACHED' ? 422 : 502);
        assert.equal(result.body.code, item.code);
        assert.equal(registry.getPluginVersion({ db: f.db, ownerId: 'u', pluginId: id, version: '1.0.0' }).definitionHash, before.definitionHash);
        assert.equal(diagnostics.length, 1);
        if (item.code === 'STUDIO_GENERATION_TOKEN_LIMIT_REACHED') assert.equal(diagnostics[0].finishReason, 'length');
    }
});

test('default diagnostic logger emits only sanitized generation metadata', async t => {
    const f = fixture({ content: 'x'.repeat(360 * 1024), useDefaultLogger: true }); t.after(f.close);
    const logs = [], originalWarn = console.warn;
    console.warn = (...args) => logs.push(args);
    try {
        const result = await invoke(f, '/api/plugin-studio/generate', { ...genBody(), instruction: 'PRIVATE PROMPT MUST NOT BE LOGGED' });
        assert.equal(result.body.code, 'STUDIO_GENERATION_CONTENT_LIMIT_EXCEEDED');
    } finally { console.warn = originalWarn; }
    assert.equal(logs.length, 1);
    assert.equal(logs[0][0], 'PLUGIN_STUDIO_GENERATION_FAILED');
    const diagnostic = JSON.parse(logs[0][1]);
    assert.equal(diagnostic.providerId, 'local-ollama');
    assert.equal(diagnostic.modelIdentity, 'mistral:latest');
    assert.equal(diagnostic.structuredOutputMode, 'json_schema');
    assert.equal(diagnostic.contentBytes, 360 * 1024);
    assert.equal(diagnostic.limits.contentBytes, MAX_OUTPUT_BYTES);
    assert.equal(diagnostic.limits.transportBytes, MAX_TRANSPORT_BYTES);
    assert.equal(diagnostic.limits.eventBytes, MAX_EVENT_BYTES);
    assert.equal(diagnostic.limits.generationTokens, MAX_GENERATION_TOKENS);
    assert.equal(diagnostic.failureClassification, 'proposal_content_limit_exceeded');
    assert.doesNotMatch(JSON.stringify(diagnostic), /PRIVATE PROMPT|x{20}/);
});

test('bounded token generation is required and forwarded to llama.cpp and Ollama adapters', async t => {
    const missing = fixture({ parameters: ['temperature'] }); t.after(missing.close);
    const refused = await invoke(missing, '/api/plugin-studio/generate', genBody());
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'STUDIO_GENERATION_TOKEN_LIMIT_UNSUPPORTED');
    assert.equal(missing.calls.chat, 0);

    for (const adapter of ['llama.cpp', 'ollama']) {
        const f = fixture({ adapter }); t.after(f.close);
        const result = await invoke(f, '/api/plugin-studio/generate', genBody());
        assert.equal(result.status, 200, JSON.stringify(result.body));
        assert.equal(f.calls.input.max_tokens, 8192);
    }

    const { createAdapter } = require('../core/provider-adapter');
    for (const adapterName of ['llama.cpp', 'ollama']) {
        let requestUrl, body;
        const adapter = createAdapter({ fetchImpl: async (url, options) => {
            requestUrl = String(url); body = JSON.parse(options.body); return new Response('');
        }, secret: async () => null });
        const connection = { id: adapterName, adapter: adapterName, endpoint: adapterName === 'ollama' ? 'http://127.0.0.1:11434' : 'http://127.0.0.1:8080',
            model: 'qwen:latest', parameters: ['temperature','max_tokens'], capabilities: { streaming: true }, timeoutMs: 120000 };
        await adapter.chat(connection, { messages: [{ role: 'user', content: 'synthetic' }], max_tokens: MAX_GENERATION_TOKENS }, {});
        if (adapterName === 'llama.cpp') {
            assert.match(requestUrl, /\/v1\/chat\/completions$/);
            assert.equal(body.max_tokens, 8192);
        } else {
            assert.match(requestUrl, /\/api\/chat$/);
            assert.equal(body.options.num_predict, 8192);
        }
    }
});

test('explicit structured-output capability selects JSON Schema or JSON object mode and rejects unknown support', async t => {
    for (const mode of ['json_schema', 'json_object']) {
        const f = fixture({ structuredOutput: mode }); t.after(f.close);
        const result = await invoke(f, '/api/plugin-studio/generate', genBody());
        assert.equal(result.status, 200, JSON.stringify(result.body));
        assert.equal(f.calls.options.structuredOutput.mode, mode);
        assert.equal(result.body.provenance.structuredOutputMode, mode);
        if (mode === 'json_object') assert.equal('schema' in f.calls.options.structuredOutput, false);
    }
    const unknown = fixture({ structuredOutput: null }); t.after(unknown.close);
    const unavailable = await invoke(unknown, '/api/plugin-studio/generate', genBody());
    assert.equal(unavailable.status, 409);
    assert.equal(unavailable.body.code, 'STUDIO_STRUCTURED_OUTPUT_UNAVAILABLE');
    assert.equal(unknown.calls.chat, 0);
    assert.equal(unknown.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE chat_id='studio-u'").get().n, 1);
});

test('connection validation accepts only explicit local per-model structured-output declarations', () => {
    const connections = require('../core/connections');
    const base = { id: 'local', name: 'Local Ollama', adapter: 'ollama', endpoint: 'http://127.0.0.1:11434',
        model: 'fixture', credentialRef: null, parameters: ['temperature','max_tokens'],
        capabilities: { streaming: true, models: true }, contextLimit: null,
        models: [{ id: 'fixture', name: 'Fixture', enabled: true, chat: true, parameters: ['max_tokens'], defaults: {},
            capabilities: { structuredOutput: 'unsupported' } }] };
    const config = connections.validate({ version: 1, revision: 0, defaultId: 'local', connections: [base] });
    const selected = require('../core/provider-models').select(config.connections[0], 'fixture');
    assert.equal(selected.capabilities.structuredOutput, 'unsupported');
    assert.throws(() => connections.validate({ version: 1, revision: 0, defaultId: 'local',
        connections: [{ ...base, capabilities: { ...base.capabilities, structuredOutput: 'json_schema' } }] }));
    const cloud = { ...base, id: 'cloud', name: 'Cloud', adapter: 'openai-compatible', endpoint: 'https://example.invalid/v1',
        credentialRef: 'env:CHATBOT_TEST', providerType: 'custom' };
    assert.throws(() => connections.validate({ version: 1, revision: 0, defaultId: 'cloud', connections: [cloud] }));
});

test('actual local adapters forward native schema and JSON object constraints without affecting ordinary chat', async () => {
    const { createAdapter } = require('../core/provider-adapter');
    const schema = { type: 'object', additionalProperties: false, properties: { ok: { const: true } }, required: ['ok'] };
    for (const adapterName of ['llama.cpp', 'ollama']) for (const mode of ['json_schema', 'json_object']) {
        let requestBody;
        const adapter = createAdapter({ fetchImpl: async (_url, options) => {
            requestBody = JSON.parse(options.body); return new Response('');
        }, secret: async () => null });
        const connection = { id: `local-${adapterName}`, adapter: adapterName,
            endpoint: adapterName === 'ollama' ? 'http://127.0.0.1:11434' : 'http://127.0.0.1:8080',
            model: 'fixture-model', parameters: ['max_tokens'], capabilities: { streaming: true, structuredOutput: mode } };
        await adapter.chat(connection, { messages: [{ role: 'user', content: 'synthetic' }], max_tokens: 32 },
            { structuredOutput: { mode, ...(mode === 'json_schema' ? { schema } : {}) } });
        if (adapterName === 'llama.cpp') {
            assert.deepEqual(requestBody.response_format, mode === 'json_schema' ? { type: 'json_schema', schema } : { type: 'json_object' });
        } else assert.deepEqual(requestBody.format, mode === 'json_schema' ? schema : 'json');

        requestBody = null;
        await adapter.chat(connection, { messages: [{ role: 'user', content: 'ordinary chat' }], max_tokens: 32 }, {});
        assert.equal(Object.hasOwn(requestBody, 'response_format') || Object.hasOwn(requestBody, 'format'), false);
    }
});

test('provider rejection of a declared structured format is explicit and never retries unconstrained', async t => {
    const f = fixture(); t.after(f.close);
    f.providers.chat = async () => { const error = new Error('upstream internal details'); error.code = 'PROVIDER_STRUCTURED_OUTPUT_UNAVAILABLE'; throw error; };
    const result = await invoke(f, '/api/plugin-studio/generate', genBody());
    assert.equal(result.status, 502);
    assert.equal(result.body.code, 'STUDIO_STRUCTURED_OUTPUT_UNAVAILABLE');
    assert.match(result.body.error, /No unconstrained retry/);
    assert.doesNotMatch(JSON.stringify(result.body), /upstream internal details/);
    assert.equal(f.calls.chat, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM chatbot_plugins').get().n, 0);
});

test('proposal provenance uses verified display identity and exposes no backend path', async t => {
    const backendModel = 'C:\\AI\\models\\Qwen-Test.gguf';
    const f = fixture({ adapter: 'llama.cpp', model: backendModel }); t.after(f.close);
    const result = await invoke(f, '/api/plugin-studio/generate', genBody());
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(result.body.provenance, { requestId: JSON.parse(JSON.stringify(result.body.provenance)).requestId,
        providerId: 'local-llama', modelIdentity: 'Qwen-Test', structuredOutputMode: 'json_schema', modelSelectionRevision: 0 });
    assert.doesNotMatch(JSON.stringify(result.body.provenance), /C:\\AI|\\\\/);
});
