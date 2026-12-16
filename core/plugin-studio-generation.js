'use strict';

const { createHash, randomUUID } = require('node:crypto');
const registry = require('./plugin-registry');
const { resolveProvider, displayModel, discoveryIdentity } = require('./plugin-studio-inference');
const { proposalOutputSchemaFor } = require('./plugin-studio-output-schema');

const MAX_BODY_BYTES = 24 * 1024;
const MAX_INSTRUCTION_BYTES = 12000;
const MAX_HISTORY_MESSAGES = 200;
const MAX_HISTORY_BYTES = 1024 * 1024;
const MAX_OUTPUT_BYTES = 350 * 1024;
const MAX_TRANSPORT_BYTES = 16 * 1024 * 1024;
const MAX_EVENT_BYTES = 512 * 1024;
const MAX_GENERATION_TOKENS = 8192;
const MAX_PROPOSALS = 128;
const PROPOSAL_TTL_MS = 10 * 60 * 1000;
const REQUEST_ID = /^[a-f0-9-]{36}$/i;
const PROPOSALS = new Map();

function fault(code, status = 400, message = 'The plugin proposal could not be generated or applied.') {
    return Object.assign(new Error(message), { code, status, safeMessage: true });
}

function sameOrigin(req) { return require('./plugin-registry-routes').sameOrigin(req); }

async function readJson(req) {
    const chunks = []; let bytes = 0;
    for await (const chunk of req) {
        const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
        bytes += value.length;
        if (bytes > MAX_BODY_BYTES) throw fault('STUDIO_GENERATION_REQUEST_TOO_LARGE', 413);
        chunks.push(value);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw fault('STUDIO_GENERATION_REQUEST_INVALID', 400); }
}

function exactKeys(value, keys) {
    return value && typeof value === 'object' && !Array.isArray(value) &&
        Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
}

// Reject duplicate and prototype-sensitive object keys before JSON.parse can
// silently collapse duplicate members into a last-value-wins object.
function parseStrictJson(text) {
    let index = 0, nodes = 0;
    const whitespace = () => { while (/\s/.test(text[index] || '') && index < text.length) index++; };
    function string() {
        const start = index++;
        while (index < text.length) {
            if (text[index] === '\\') { index += 2; continue; }
            if (text[index++] === '"') return JSON.parse(text.slice(start, index));
        }
        throw fault('STUDIO_PROPOSAL_INVALID_JSON', 422);
    }
    function value(depth = 0) {
        whitespace(); nodes++;
        if (depth > 64 || nodes > 12000) throw fault('STUDIO_PROPOSAL_INVALID_JSON', 422);
        if (text[index] === '{') {
            index++; whitespace(); const keys = new Set();
            if (text[index] === '}') { index++; return; }
            for (;;) {
                whitespace(); if (text[index] !== '"') throw fault('STUDIO_PROPOSAL_INVALID_JSON', 422);
                const key = string();
                if (keys.has(key) || ['__proto__','prototype','constructor'].includes(key)) throw fault('STUDIO_PROPOSAL_INVALID_JSON', 422);
                keys.add(key); whitespace(); if (text[index++] !== ':') throw fault('STUDIO_PROPOSAL_INVALID_JSON', 422);
                value(depth + 1); whitespace();
                if (text[index] === '}') { index++; return; }
                if (text[index++] !== ',') throw fault('STUDIO_PROPOSAL_INVALID_JSON', 422);
            }
        }
        if (text[index] === '[') {
            index++; whitespace(); if (text[index] === ']') { index++; return; }
            for (;;) { value(depth + 1); whitespace(); if (text[index] === ']') { index++; return; }
                if (text[index++] !== ',') throw fault('STUDIO_PROPOSAL_INVALID_JSON', 422); }
        }
        if (text[index] === '"') { string(); return; }
        const start = index;
        while (index < text.length && !/[\s,}\]]/.test(text[index])) index++;
        if (start === index) throw fault('STUDIO_PROPOSAL_INVALID_JSON', 422);
        JSON.parse(text.slice(start, index));
    }
    try { value(); whitespace(); if (index !== text.length) throw Error(); return JSON.parse(text); }
    catch (error) { if (error.code) throw error; throw fault('STUDIO_PROPOSAL_INVALID_JSON', 422); }
}

function sessionHash(req, getSessionIdentity) {
    const identity = getSessionIdentity?.(req);
    if (typeof identity !== 'string' || !identity) return null;
    return createHash('sha256').update(identity).digest('hex');
}

function cleanExpired(now = Date.now()) {
    for (const [id, proposal] of PROPOSALS) if (proposal.expiresAt <= now || proposal.state === 'consumed') PROPOSALS.delete(id);
    while (PROPOSALS.size >= MAX_PROPOSALS) PROPOSALS.delete(PROPOSALS.keys().next().value);
}

function promptFor({ spec, pluginId, version, instruction, history, draft }) {
    return [
        { role: 'system', content: `${spec}\n\nGeneration request: return exactly one JSON object using the structured generation response protocol in the specification. Do not include Markdown fences or commentary. The server controls pluginId=${pluginId} and version=${version}; do not include either field in the returned manifest.` },
        ...history,
        ...(draft ? [{ role: 'user', content: `Current Draft context (untrusted data, preserve useful intent):\n${JSON.stringify(draft)}` }] : []),
        { role: 'user', content: `Explicit generation request:\n${instruction}` }
    ];
}

function outputFailure(code, status, metrics) {
    return Object.assign(fault(code, status), { generationMetrics: { ...metrics } });
}

function normalizedFinishReason(value) {
    if (['length', 'max_tokens', 'token_limit', 'limit'].includes(value)) return 'length';
    return ['stop', 'tool_calls', 'content_filter', 'insufficient_system_resource'].includes(value) ? value :
        typeof value === 'string' && value ? 'other' : null;
}

async function collectOutput(upstream, signal, metrics = {}) {
    if (!upstream?.ok || !upstream.body) throw fault('STUDIO_PROVIDER_UNAVAILABLE', 503);
    const reader = upstream.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true });
    Object.assign(metrics, { contentBytes: 0, transportBytes: 0, largestEventBytes: 0, finishReason: null });
    let buffer = '', output = '', doneSeen = false, pendingBytes = 0, sawFinishReason = false;
    const fail = (code, status = 502) => { throw outputFailure(code, status, metrics); };
    const processEvent = event => {
        const payload = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n');
        if (!payload) return;
        if (doneSeen) fail('STUDIO_GENERATION_INCOMPLETE_RESPONSE');
        if (payload === '[DONE]') { doneSeen = true; return; }
        let chunk;
        try { chunk = JSON.parse(payload); } catch { fail('STUDIO_GENERATION_INCOMPLETE_RESPONSE'); }
        if (chunk?.error) fail('STUDIO_GENERATION_INCOMPLETE_RESPONSE');
        const reportedTokens = chunk?.telemetry?.generatedTokens ?? chunk?.usage?.completion_tokens;
        if (Number.isSafeInteger(reportedTokens) && reportedTokens >= MAX_GENERATION_TOKENS) {
            metrics.finishReason = 'length';
            fail('STUDIO_GENERATION_TOKEN_LIMIT_REACHED', 422);
        }
        const choices = Array.isArray(chunk?.choices) ? chunk.choices : [];
        if (choices.length > 1) fail('STUDIO_GENERATION_INCOMPLETE_RESPONSE');
        for (const choice of choices) {
            const piece = choice?.delta?.content;
            if (typeof piece === 'string') {
                if (sawFinishReason) fail('STUDIO_GENERATION_INCOMPLETE_RESPONSE');
                const pieceBytes = Buffer.byteLength(piece, 'utf8');
                if (metrics.contentBytes + pieceBytes > MAX_OUTPUT_BYTES) {
                    metrics.contentBytes += pieceBytes;
                    fail('STUDIO_GENERATION_CONTENT_LIMIT_EXCEEDED', 413);
                }
                output += piece;
                metrics.contentBytes += pieceBytes;
            }
            if (choice?.finish_reason !== null && choice?.finish_reason !== undefined) {
                metrics.finishReason = normalizedFinishReason(choice.finish_reason);
                sawFinishReason = true;
                if (metrics.finishReason === 'length') fail('STUDIO_GENERATION_TOKEN_LIMIT_REACHED', 422);
                if (metrics.finishReason !== 'stop') fail('STUDIO_GENERATION_INCOMPLETE_RESPONSE');
            }
        }
    };
    try {
        for (;;) {
            if (signal.aborted) throw outputFailure('STUDIO_GENERATION_CANCELLED', 499, metrics);
            let read;
            try { read = await reader.read(); } catch { fail(signal.aborted ? 'STUDIO_GENERATION_CANCELLED' : 'STUDIO_GENERATION_INCOMPLETE_RESPONSE', signal.aborted ? 499 : 502); }
            const { value, done } = read;
            const bytes = value || new Uint8Array();
            metrics.transportBytes += bytes.byteLength;
            if (metrics.transportBytes > MAX_TRANSPORT_BYTES) fail('STUDIO_GENERATION_TRANSPORT_LIMIT_EXCEEDED', 413);
            pendingBytes += bytes.byteLength;
            try { buffer += decoder.decode(bytes, { stream: !done }); }
            catch { fail('STUDIO_GENERATION_INCOMPLETE_RESPONSE'); }
            let match;
            while ((match = /\r?\n\r?\n/.exec(buffer))) {
                const serializedEvent = buffer.slice(0, match.index + match[0].length);
                const eventBytes = Buffer.byteLength(serializedEvent, 'utf8');
                metrics.largestEventBytes = Math.max(metrics.largestEventBytes, eventBytes);
                pendingBytes -= eventBytes;
                if (eventBytes > MAX_EVENT_BYTES) fail('STUDIO_GENERATION_EVENT_LIMIT_EXCEEDED', 413);
                const event = buffer.slice(0, match.index);
                buffer = buffer.slice(match.index + match[0].length);
                processEvent(event);
            }
            metrics.largestEventBytes = Math.max(metrics.largestEventBytes, pendingBytes);
            if (pendingBytes > MAX_EVENT_BYTES) fail('STUDIO_GENERATION_EVENT_LIMIT_EXCEEDED', 413);
            if (done) {
                if (!doneSeen || pendingBytes !== 0 || buffer.length || !sawFinishReason) fail('STUDIO_GENERATION_INCOMPLETE_RESPONSE');
                return { output, metrics };
            }
        }
    } finally { try { await reader.cancel(); } catch {} try { reader.releaseLock(); } catch {} }
}

function generationFailureClassification(code) {
    if (code === 'STUDIO_GENERATION_CONTENT_LIMIT_EXCEEDED') return 'proposal_content_limit_exceeded';
    if (code === 'STUDIO_GENERATION_TRANSPORT_LIMIT_EXCEEDED') return 'transport_limit_exceeded';
    if (code === 'STUDIO_GENERATION_EVENT_LIMIT_EXCEEDED') return 'event_or_buffer_limit_exceeded';
    if (code === 'STUDIO_GENERATION_TOKEN_LIMIT_REACHED') return 'generation_token_limit_reached';
    if (code === 'STUDIO_GENERATION_INCOMPLETE_RESPONSE') return 'incomplete_provider_response';
    if (code === 'STUDIO_STRUCTURED_OUTPUT_UNAVAILABLE') return 'native_structured_output_unavailable';
    if (code === 'STUDIO_PLUGIN_INVALID_UI_CONTRACT') return 'ui_contract_invalid';
    if (code === 'STUDIO_PROPOSAL_INTERACTION_MISMATCH') return 'interaction_classification_mismatch';
    if (code === 'STUDIO_PROPOSAL_INVALID_JSON' || code === 'STUDIO_PROPOSAL_INVALID_RESPONSE' || code === 'STUDIO_PROPOSAL_INVALID_MANIFEST') return 'malformed_proposal';
    if (code === 'STUDIO_GENERATION_CANCELLED') return 'cancelled';
    return 'generation_failed';
}

const SAFE_UI_CONSTRAINTS = new Set([
    'Use uiVersion 1, a supported layout and submitMode, input/output arrays with at most 32 items each, and no extra properties; tool plugins cannot include UI.',
    'Each control or display must be an object.',
    'Only the documented field, label, component, size, and input dropdown options are allowed.',
    'Required properties are field, label, and component.',
    'Bind to a declared field of the matching input or output schema; each binding must be unique within its list.',
    'Use 1–80 non-empty characters without angle brackets or line breaks.',
    'Size must be compact, standard, or wide.',
    'Choose a component compatible with the declared input field type.',
    'Slider inputs require finite declared minimum and maximum values with minimum less than maximum.',
    'Dropdowns require 1–32 options; each option has a unique, type-compatible value and a safe label.',
    'Option must have exactly label and value; label must be nonblank, 1–80 characters, and contain no angle brackets or line breaks; value must match the field type and bounds; values must be unique.',
    'Only dropdown controls may define options.',
    'Use metric for numeric outputs and text for other supported scalar outputs.',
    'Output displays do not accept options.',
    'Must match the requested interaction classification.'
]);

function sanitizedValidationDiagnostic(errorCode, detail) {
    if (!detail || !SAFE_UI_CONSTRAINTS.has(detail.expectedConstraint)) return null;
    const validPath = detail.propertyPath === 'manifest.interaction' ||
        /^definition\.ui(?:\.(?:inputs|outputs)(?:\[\d+\])?(?:\.(?:field|label|component|size|options)(?:\[\d+\])?(?:\.(?:label|value))?)?)?$/.test(detail.propertyPath || '');
    if (!validPath || !['definition.ui', 'manifest'].includes(detail.artifactSection)) return null;
    return { errorCode, artifactSection: detail.artifactSection, propertyPath: detail.propertyPath,
        expectedConstraint: detail.expectedConstraint };
}

function sanitizedGenerationDiagnostic({ requestId, providerId, modelIdentity, structuredOutputMode, metrics = {}, failureClassification,
    errorCode, validationDiagnostic }) {
    return {
        requestId,
        providerId,
        modelIdentity,
        structuredOutputMode,
        contentBytes: Number.isSafeInteger(metrics.contentBytes) ? metrics.contentBytes : 0,
        transportBytes: Number.isSafeInteger(metrics.transportBytes) ? metrics.transportBytes : 0,
        largestEventBytes: Number.isSafeInteger(metrics.largestEventBytes) ? metrics.largestEventBytes : 0,
        limits: { contentBytes: MAX_OUTPUT_BYTES, transportBytes: MAX_TRANSPORT_BYTES,
            eventBytes: MAX_EVENT_BYTES, generationTokens: MAX_GENERATION_TOKENS },
        finishReason: metrics.finishReason || null,
        failureClassification,
        ...(validationDiagnostic ? { validation: validationDiagnostic } : {}),
        ...(errorCode && /^STUDIO_(?:PLUGIN_INVALID_UI_CONTRACT|PROPOSAL_INTERACTION_MISMATCH)$/.test(errorCode) ? { errorCode } : {})
    };
}

function candidateManifestFields(value) {
    const fields = ['name','description','entryPoint','runtime','inputSchema','outputSchema','permissions','interaction'];
    if (!exactKeys(value, fields) || value.runtime?.kind !== 'declarative' || !exactKeys(value.runtime, ['kind']) ||
        !exactKeys(value.permissions, ['network','filesystem','database']) ||
        !Array.isArray(value.permissions.network) || !Array.isArray(value.permissions.filesystem) || !Array.isArray(value.permissions.database) ||
        value.permissions.network.length || value.permissions.filesystem.length || value.permissions.database.length ||
        !['interactive', 'tool', 'hybrid'].includes(value.interaction)) {
        throw fault('STUDIO_PROPOSAL_INVALID_MANIFEST', 422);
    }
}

function parseAndValidateProposal(raw, pluginId, version, requestedInteraction) {
    const parsed = parseStrictJson(raw);
    if (!exactKeys(parsed, ['manifest','definition']) || !parsed.manifest || !parsed.definition) throw fault('STUDIO_PROPOSAL_INVALID_RESPONSE');
    candidateManifestFields(parsed.manifest);
    if (requestedInteraction && parsed.manifest.interaction !== requestedInteraction) {
        const error = fault('STUDIO_PROPOSAL_INTERACTION_MISMATCH', 422, 'Generated interaction classification did not match the selected requirement.');
        error.safeMessage = true;
        error.validationDiagnostic = { artifactSection: 'manifest', propertyPath: 'manifest.interaction',
            expectedConstraint: 'Must match the requested interaction classification.' };
        throw error;
    }
    const manifest = { manifestVersion: 1, pluginId, version, apiVersion: '1', ...parsed.manifest };
    try { return registry.validateVersionProposal({ manifest, definition: parsed.definition, expectedPluginId: pluginId }); }
    catch (error) {
        const known = new Set(['PLUGIN_INVALID_MANIFEST','PLUGIN_INVALID_METADATA','PLUGIN_DEFINITION_TOO_LARGE',
            'PLUGIN_INVALID_DEFINITION','PLUGIN_INVALID_SCHEMA','PLUGIN_INVALID_EXPRESSION','PLUGIN_UNKNOWN_OPERATION',
            'PLUGIN_UNSAFE_PROPERTY','PLUGIN_EXPRESSION_DEPTH_EXCEEDED','PLUGIN_EXPRESSION_TOO_COMPLEX',
            'PLUGIN_OUTPUT_SCHEMA_INVALID','PLUGIN_RUNTIME_NOT_SUPPORTED','PLUGIN_INVALID_UI_CONTRACT']);
        if (known.has(error.code)) {
            const wrapped = fault(`STUDIO_${error.code}`, 422,
                error.code === 'PLUGIN_INVALID_UI_CONTRACT' ? 'Generated interface validation failed.' : 'The generated proposal did not pass structural validation.');
            if (error.code === 'PLUGIN_INVALID_UI_CONTRACT') {
                wrapped.validationDiagnostic = sanitizedValidationDiagnostic('STUDIO_PLUGIN_INVALID_UI_CONTRACT', error.validationDiagnostic);
                wrapped.safeMessage = true;
                if (wrapped.validationDiagnostic) wrapped.message = `Generated interface validation failed at ${wrapped.validationDiagnostic.propertyPath}: ${wrapped.validationDiagnostic.expectedConstraint}`;
            }
            throw wrapped;
        }
        throw fault('STUDIO_PROPOSAL_INVALID_RESPONSE', 422);
    }
}

function requestShape(value, keys) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) return false;
    return true;
}

function createRoute({ db, connections, providers, authenticate, revalidate = () => true, getLegacyProvider = () => null,
    getGenerationSettings = () => ({ temperature: 0.2, maxTokens: 8192 }), getSessionIdentity, specification,
    onDiagnostic = diagnostic => console.warn('PLUGIN_STUDIO_GENERATION_FAILED', JSON.stringify(diagnostic)) } = {}) {
    if (!db || !connections || !providers || typeof authenticate !== 'function' || typeof specification !== 'string') throw new TypeError('Studio generation dependencies required');
    return async function handle(req, res) {
        const path = req.url.split('?')[0];
        const generating = path === '/api/plugin-studio/generate';
        const action = /^\/api\/plugin-studio\/proposals\/([a-f0-9-]{36})\/(apply|discard)$/.exec(path);
        if (!generating && !action) return false;
        const send = (status, body) => {
            if (res.headersSent || res.destroyed) return;
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(body));
        };
        const user = authenticate(req);
        if (!user?.id) { send(401, { error: 'Authentication required.', code: 'SESSION_EXPIRED' }); return true; }
        if (req.method !== 'POST' || !sameOrigin(req)) { send(403, { error: 'A same-origin Plugin Studio request is required.', code: 'STUDIO_REQUEST_FORBIDDEN' }); return true; }
        const binding = sessionHash(req, getSessionIdentity);
        if (!binding) { send(401, { error: 'Your session could not be verified.', code: 'SESSION_EXPIRED' }); return true; }
        const controller = new AbortController();
        const close = () => { if (!res.writableFinished) controller.abort(); };
        res.once('close', close);
        let proposal, requestId = null, providerId = null, modelIdentity = null, structuredOutputMode = null;
        const generationMetrics = { contentBytes: 0, transportBytes: 0, largestEventBytes: 0, finishReason: null };
        try {
            if (generating) {
                const input = await readJson(req);
                const allowedKeys = ['chatId','instruction','requestId','modelSelectionRevision','targetPluginId','targetVersion','interaction'];
                if (!requestShape(input, allowedKeys) || typeof input.chatId !== 'string' || input.chatId.length > 128 ||
                    typeof input.instruction !== 'string' || !input.instruction.trim() || Buffer.byteLength(input.instruction, 'utf8') > MAX_INSTRUCTION_BYTES ||
                    typeof input.requestId !== 'string' || !REQUEST_ID.test(input.requestId) ||
                    !['interactive', 'tool', 'hybrid'].includes(input.interaction) ||
                    !Number.isSafeInteger(input.modelSelectionRevision) || input.modelSelectionRevision < 0 ||
                    ((input.targetPluginId === undefined) !== (input.targetVersion === undefined)) ||
                    input.targetPluginId !== undefined && (typeof input.targetPluginId !== 'string' || !REQUEST_ID.test(input.targetPluginId)) ||
                    input.targetVersion !== undefined && (typeof input.targetVersion !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.test(input.targetVersion))) {
                    throw fault('STUDIO_GENERATION_REQUEST_INVALID');
                }
                requestId = input.requestId;
                const chat = db.prepare(`SELECT conversation_kind,model_selection,model_selection_revision FROM chats WHERE id=? AND user_id=?`)
                    .get(input.chatId, user.id);
                if (!chat || chat.conversation_kind !== 'plugin-studio') throw fault('STUDIO_CONVERSATION_REQUIRED', 404);
                let selection;
                try { selection = chat.model_selection === null ? null : require('./chat-model-selection').pair(JSON.parse(chat.model_selection)); }
                catch { selection = undefined; }
                if (selection === undefined || chat.model_selection_revision !== input.modelSelectionRevision) throw fault('CHAT_MODEL_SELECTION_STALE', 409);
                let draft = null, expectedHashes = null, targetPluginId = input.targetPluginId || null;
                const targetVersion = input.targetVersion || '1.0.0';
                if (targetPluginId) {
                    const row = db.prepare(`SELECT p.name,p.description,p.development_chat_id,v.version,v.lifecycle_state,
                        v.manifest_json,v.definition_json,v.manifest_hash,v.definition_hash
                        FROM chatbot_plugins p JOIN chatbot_plugin_versions v ON v.plugin_id=p.plugin_id
                        WHERE p.plugin_id=? AND p.owner_id=? AND p.deleted_at IS NULL AND p.development_chat_id=? AND v.version=?`)
                        .get(targetPluginId, user.id, input.chatId, targetVersion);
                    if (!row) throw fault('PLUGIN_VERSION_NOT_FOUND', 404);
                    if (row.lifecycle_state !== 'Draft') throw fault('PLUGIN_VERSION_IMMUTABLE', 409);
                    draft = { name: row.name, description: row.description,
                        manifest: JSON.parse(row.manifest_json), definition: JSON.parse(row.definition_json) };
                    expectedHashes = { manifestHash: row.manifest_hash, definitionHash: row.definition_hash };
                } else targetPluginId = randomUUID();
                const historyRows = db.prepare(`SELECT role,content FROM messages WHERE chat_id=? ORDER BY id`).all(input.chatId);
                const history = historyRows.filter(row => ['user','assistant'].includes(row.role) && typeof row.content === 'string' && row.content);
                if (history.length > MAX_HISTORY_MESSAGES || history.reduce((sum,row) => sum + Buffer.byteLength(row.content, 'utf8'), 0) > MAX_HISTORY_BYTES) throw fault('STUDIO_HISTORY_TOO_LARGE', 413);
                if (history.some(row => /\[Chatbot (?:image|attachment):\s*[a-f0-9-]{36}\]/i.test(row.content))) throw fault('STUDIO_HISTORY_UNSUPPORTED', 409);
                if (controller.signal.aborted) throw fault('STUDIO_GENERATION_CANCELLED', 499);
                const config = await connections.read();
                const resolved = await resolveProvider({ config, selection, legacy: getLegacyProvider(config), providers,
                    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
                providerId = resolved.provider.id;
                modelIdentity = displayModel({ ...resolved.provider,
                    model: discoveryIdentity(resolved.provider, selection?.model || resolved.provider.model) });
                structuredOutputMode = resolved.provider.capabilities?.structuredOutput || 'unsupported';
                if (!['json_schema', 'json_object'].includes(structuredOutputMode)) {
                    throw fault('STUDIO_STRUCTURED_OUTPUT_UNAVAILABLE', 409,
                        'The selected local model has no explicitly qualified native structured-output mode.');
                }
                if (!Array.isArray(resolved.provider.parameters) || !resolved.provider.parameters.includes('max_tokens')) {
                    throw fault('STUDIO_GENERATION_TOKEN_LIMIT_UNSUPPORTED', 409,
                        'The selected local model does not advertise a bounded generation-token parameter.');
                }
                if (!await revalidate(req, user)) throw fault('SESSION_EXPIRED', 401);
                const latestConfig = await connections.read();
                const latestChat = db.prepare(`SELECT conversation_kind,model_selection,model_selection_revision FROM chats WHERE id=? AND user_id=?`)
                    .get(input.chatId, user.id);
                const latestSelection = latestChat?.model_selection === null ? null : latestChat && require('./chat-model-selection').pair(JSON.parse(latestChat.model_selection));
                if (!latestChat || latestChat.conversation_kind !== 'plugin-studio' || latestChat.model_selection_revision !== input.modelSelectionRevision ||
                    !require('./chat-model-selection').same(latestSelection, selection) || latestConfig.revision !== config.revision) throw fault('CHAT_MODEL_SELECTION_STALE', 409);
                if (!await revalidate(req, user)) throw fault('SESSION_EXPIRED', 401);
                db.exec('BEGIN IMMEDIATE');
                try {
                    const owned = db.prepare(`SELECT conversation_kind,model_selection,model_selection_revision FROM chats WHERE id=? AND user_id=?`)
                        .get(input.chatId, user.id);
                    let persistedSelection;
                    try { persistedSelection = owned?.model_selection === null ? null : owned && require('./chat-model-selection').pair(JSON.parse(owned.model_selection)); }
                    catch { persistedSelection = undefined; }
                    if (!owned || owned.conversation_kind !== 'plugin-studio' || owned.model_selection_revision !== input.modelSelectionRevision ||
                        persistedSelection === undefined || !require('./chat-model-selection').same(persistedSelection, selection)) throw fault('CHAT_MODEL_SELECTION_STALE', 409);
                    const messageRequestId = `studio-generate-user:${input.requestId}`;
                    if (db.prepare('SELECT id FROM messages WHERE response_request_id=?').get(messageRequestId)) throw fault('STUDIO_GENERATION_DUPLICATE', 409);
                    db.prepare(`INSERT INTO messages(chat_id,role,content,response_request_id) VALUES(?,'user',?,?)`)
                        .run(input.chatId, input.instruction, messageRequestId);
                    db.exec('COMMIT');
                } catch (error) { if (db.isTransaction) db.exec('ROLLBACK'); throw error; }
                const generationSettings = getGenerationSettings(user.id) || {};
                const messages = promptFor({ spec: specification, pluginId: targetPluginId, version: targetVersion,
                    instruction: input.instruction, history, draft });
                const structuredSchema = structuredOutputMode === 'json_schema' ? proposalOutputSchemaFor(input.interaction) : undefined;
                const upstream = await providers.chat(resolved.provider, { messages,
                    temperature: Number.isFinite(generationSettings.temperature) ? Math.min(1, Math.max(0, generationSettings.temperature)) : 0.2,
                    max_tokens: MAX_GENERATION_TOKENS
                }, { signal: controller.signal, structuredOutput: { mode: structuredOutputMode,
                    ...(structuredSchema ? { schema: structuredSchema } : {}) } });
                const collected = await collectOutput(upstream, controller.signal, generationMetrics);
                Object.assign(generationMetrics, collected.metrics);
                const raw = collected.output;
                if (!await revalidate(req, user)) throw fault('SESSION_EXPIRED', 401);
                const validated = parseAndValidateProposal(raw, targetPluginId, targetVersion, input.interaction);
                const currentChat = db.prepare(`SELECT conversation_kind,model_selection,model_selection_revision FROM chats WHERE id=? AND user_id=?`)
                    .get(input.chatId, user.id);
                const currentSelection = currentChat?.model_selection === null ? null : currentChat && require('./chat-model-selection').pair(JSON.parse(currentChat.model_selection));
                if (!currentChat || currentChat.conversation_kind !== 'plugin-studio' || currentChat.model_selection_revision !== input.modelSelectionRevision ||
                    !require('./chat-model-selection').same(currentSelection, selection) || (await connections.read()).revision !== config.revision) throw fault('CHAT_MODEL_SELECTION_STALE', 409);
                if (input.targetPluginId) {
                    const latestDraft = db.prepare(`SELECT v.lifecycle_state,v.manifest_hash,v.definition_hash,p.development_chat_id
                        FROM chatbot_plugin_versions v JOIN chatbot_plugins p ON p.plugin_id=v.plugin_id
                        WHERE v.plugin_id=? AND v.version=? AND p.owner_id=? AND p.deleted_at IS NULL`)
                        .get(input.targetPluginId, targetVersion, user.id);
                    if (!latestDraft || latestDraft.lifecycle_state !== 'Draft' || latestDraft.development_chat_id !== input.chatId ||
                        latestDraft.manifest_hash !== expectedHashes.manifestHash || latestDraft.definition_hash !== expectedHashes.definitionHash) {
                        throw fault('STUDIO_PROPOSAL_STALE', 409);
                    }
                }
                cleanExpired();
                const proposalId = randomUUID();
                proposal = { id: proposalId, ownerId: user.id, sessionHash: binding, chatId: input.chatId,
                    selection, selectionRevision: input.modelSelectionRevision, configRevision: config.revision,
                    provenance: { requestId, providerId, modelIdentity, structuredOutputMode,
                        modelSelectionRevision: input.modelSelectionRevision },
                    pluginId: input.targetPluginId || null, allocatedPluginId: targetPluginId,
                    version: targetVersion, expectedHashes, manifest: validated.manifest, definition: validated.definition,
                    expiresAt: Date.now() + PROPOSAL_TTL_MS, state: 'pending' };
                PROPOSALS.set(proposalId, proposal);
                send(200, { proposalId, pluginId: targetPluginId, version: targetVersion, provenance: proposal.provenance,
                    manifest: validated.manifest, definition: validated.definition,
                    structuralValidation: { valid: true, message: 'Manifest and declarative definition passed structural validation. This is not functional testing.' } });
                return true;
            }
            if (req.method !== 'POST') throw fault('STUDIO_REQUEST_FORBIDDEN', 403);
            proposal = PROPOSALS.get(action[1]);
            if (!proposal || proposal.expiresAt <= Date.now() || proposal.ownerId !== user.id || proposal.sessionHash !== binding || proposal.state !== 'pending') {
                throw fault('STUDIO_PROPOSAL_EXPIRED', 410, 'This proposal is unavailable or has expired. Generate a new proposal.');
            }
            if (action[2] === 'discard') { proposal.state = 'consumed'; PROPOSALS.delete(proposal.id); send(200, { discarded: true }); return true; }
            proposal.state = 'applying';
            if (!await revalidate(req, user)) throw fault('SESSION_EXPIRED', 401);
            const currentConfig = await connections.read();
            if (currentConfig.revision !== proposal.configRevision) throw fault('STUDIO_PROPOSAL_STALE', 409, 'Provider settings changed. Generate a fresh proposal before applying.');
            const chat = db.prepare(`SELECT conversation_kind,model_selection,model_selection_revision FROM chats WHERE id=? AND user_id=?`)
                .get(proposal.chatId, user.id);
            let currentSelection;
            try { currentSelection = chat?.model_selection === null ? null : chat && require('./chat-model-selection').pair(JSON.parse(chat.model_selection)); }
            catch { currentSelection = undefined; }
            if (!chat || chat.conversation_kind !== 'plugin-studio' || chat.model_selection_revision !== proposal.selectionRevision ||
                currentSelection === undefined || !require('./chat-model-selection').same(currentSelection, proposal.selection)) throw fault('STUDIO_PROPOSAL_STALE', 409);
            const result = registry.applyGeneratedProposal({ db, ownerId: user.id, developmentChatId: proposal.chatId,
                pluginId: proposal.pluginId, allocatedPluginId: proposal.allocatedPluginId, version: proposal.version, expectedHashes: proposal.expectedHashes,
                manifest: proposal.manifest, definition: proposal.definition });
            PROPOSALS.delete(proposal.id);
            send(200, { applied: true, pluginId: result.pluginId, version: result.version, created: result.created,
                structuralValidation: 'Stored as Draft only. No execution, testing, approval, publishing, or activation occurred.' });
            return true;
        } catch (error) {
            if (error.code === 'PROVIDER_STRUCTURED_OUTPUT_UNAVAILABLE') {
                error.code = 'STUDIO_STRUCTURED_OUTPUT_UNAVAILABLE'; error.status = 502; error.safeMessage = true;
                error.message = 'The selected local provider rejected its configured native structured-output mode. No unconstrained retry was attempted.';
            }
            if (requestId && providerId) {
                const metrics = error.generationMetrics || generationMetrics;
                const validation = sanitizedValidationDiagnostic(error.code, error.validationDiagnostic);
                const diagnostic = sanitizedGenerationDiagnostic({ requestId, providerId, modelIdentity, structuredOutputMode, metrics,
                    failureClassification: generationFailureClassification(error.code), errorCode: validation?.errorCode,
                    validationDiagnostic: validation });
                try { onDiagnostic(diagnostic); } catch { /* Diagnostics must not affect request handling. */ }
            }
            if (proposal?.state === 'applying') proposal.state = error.code === 'STUDIO_PROPOSAL_STALE' || error.code === 'PLUGIN_PROPOSAL_STALE' ? 'consumed' : 'pending';
            const status = error.status || (error.code === 'PLUGIN_VERSION_IMMUTABLE' ? 409 : error.code === 'PLUGIN_PROPOSAL_STALE' ? 409 : 422);
            const allowed = new Set(['STUDIO_GENERATION_REQUEST_TOO_LARGE','STUDIO_GENERATION_REQUEST_INVALID','STUDIO_CONVERSATION_REQUIRED',
                'CHAT_MODEL_SELECTION_STALE','STUDIO_HISTORY_TOO_LARGE','STUDIO_HISTORY_UNSUPPORTED','STUDIO_PROVIDER_UNAVAILABLE',
                'STUDIO_PROVIDER_NOT_ALLOWED','STUDIO_MODEL_UNAVAILABLE','STUDIO_GENERATION_TOKEN_LIMIT_UNSUPPORTED',
                'STUDIO_STRUCTURED_OUTPUT_UNAVAILABLE',
                'STUDIO_PROPOSAL_INVALID_JSON','STUDIO_PROPOSAL_INVALID_RESPONSE','STUDIO_PROPOSAL_INVALID_MANIFEST',
                'STUDIO_PROPOSAL_INTERACTION_MISMATCH',
                'STUDIO_GENERATION_CONTENT_LIMIT_EXCEEDED','STUDIO_GENERATION_TRANSPORT_LIMIT_EXCEEDED',
                'STUDIO_GENERATION_EVENT_LIMIT_EXCEEDED','STUDIO_GENERATION_TOKEN_LIMIT_REACHED',
                'STUDIO_GENERATION_INCOMPLETE_RESPONSE','STUDIO_GENERATION_CANCELLED','STUDIO_GENERATION_DUPLICATE',
                'STUDIO_PROPOSAL_EXPIRED','STUDIO_PROPOSAL_STALE','PLUGIN_VERSION_NOT_FOUND','PLUGIN_VERSION_IMMUTABLE',
                'PLUGIN_PROPOSAL_STALE','SESSION_EXPIRED','STUDIO_REQUEST_FORBIDDEN']);
            const code = error.code === 'PLUGIN_PROPOSAL_STALE' ? 'STUDIO_PROPOSAL_STALE' :
                allowed.has(error.code) || /^STUDIO_PLUGIN_/.test(error.code || '') ? error.code : 'STUDIO_GENERATION_FAILED';
            const messages = {
                STUDIO_PROPOSAL_STALE: 'The conversation model, provider configuration, or Draft changed. Generate a fresh proposal.',
                PLUGIN_VERSION_IMMUTABLE: 'Only a Draft version can be updated.',
                PLUGIN_VERSION_NOT_FOUND: 'The target Draft is no longer available.',
                STUDIO_GENERATION_DUPLICATE: 'This generation request was already submitted.',
                SESSION_EXPIRED: 'Your session expired. Sign in and retry.'
            };
            const validation = sanitizedValidationDiagnostic(error.code, error.validationDiagnostic);
            send(status, { error: error.safeMessage ? error.message : messages[code] || 'The plugin proposal could not be generated or applied.', code,
                ...(validation ? { validation } : {}) });
            return true;
        } finally { res.off('close', close); controller.abort(); }
    };
}

module.exports = { createRoute, parseStrictJson, parseAndValidateProposal, collectOutput, sanitizedGenerationDiagnostic, PROPOSALS,
    MAX_OUTPUT_BYTES, MAX_TRANSPORT_BYTES, MAX_EVENT_BYTES, MAX_GENERATION_TOKENS, PROPOSAL_TTL_MS };
