'use strict';

const SYSTEM_PROMPT = [
    'You are the development assistant for this private Plugin Studio conversation.',
    'Help the user clarify plugin requirements, explain proposed behavior, inputs and outputs, and identify limitations or questions.',
    'Work only within the application declarative plugin runtime: validated expression trees and structured JSON contracts.',
    'This endpoint is ordinary development discussion. A separate explicit Generate Plugin Proposal action handles structured artifact generation.',
    'Do not generate executable JavaScript or claim that a plugin has been run, tested, approved, published, or activated.',
    'You have no tools. Do not claim to inspect files, call services, or modify the plugin workspace.'
].join(' ');
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_BODY_BYTES = 96 * 1024;
const MAX_MESSAGE_BYTES = 64 * 1024;
const MAX_HISTORY_MESSAGES = 200;
const MAX_HISTORY_BYTES = 1024 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;

function failure(code, status, message) {
    const error = new Error(message);
    error.code = code;
    error.status = status;
    return error;
}

function safeLocalProvider(provider) {
    if (!provider || !['llama.cpp', 'ollama'].includes(provider.adapter)) return false;
    try {
        const endpoint = new URL(provider.endpoint);
        const connections = require('./connections');
        if (provider.adapter === 'llama.cpp') return connections.isLoopback(endpoint.hostname);
        return connections.isLoopback(endpoint.hostname) || provider.privateNetwork === true;
    } catch { return false; }
}

function parseSelection(raw) {
    if (raw === null) return null;
    try {
        const value = JSON.parse(raw);
        return require('./chat-model-selection').pair(value) || undefined;
    } catch { return undefined; }
}

function validateRequest(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).some(key => !['chatId', 'content', 'requestId', 'modelSelectionRevision'].includes(key)) ||
        typeof input.chatId !== 'string' || input.chatId.length < 1 || input.chatId.length > 128 ||
        typeof input.content !== 'string' || !input.content.trim() || Buffer.byteLength(input.content, 'utf8') > MAX_MESSAGE_BYTES ||
        /\[Chatbot (?:image|attachment):\s*[a-f0-9-]{36}\]/i.test(input.content) ||
        typeof input.requestId !== 'string' || !REQUEST_ID.test(input.requestId) ||
        !Number.isSafeInteger(input.modelSelectionRevision) || input.modelSelectionRevision < 0) {
        throw failure('STUDIO_REQUEST_INVALID', 400, 'Enter a text message and retry.');
    }
    return input;
}

async function readRequest(req) {
    let size = 0, chunks = [];
    for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) throw failure('STUDIO_REQUEST_TOO_LARGE', 413, 'The Plugin Studio request is too large.');
        chunks.push(chunk);
    }
    try { return validateRequest(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
    catch (error) {
        if (error.status) throw error;
        throw failure('STUDIO_REQUEST_INVALID', 400, 'The Plugin Studio request is invalid.');
    }
}

function discoveryIdentity(provider, model) {
    if (provider.adapter === 'llama.cpp' && provider.backendModelIdentity && provider.model === model) return provider.backendModelIdentity;
    return model;
}

async function resolveProvider({ config, selection, legacy, providers, signal }) {
    let chosen = selection;
    if (chosen === null) {
        chosen = require('./chat-models').defaultChoice(config, legacy);
        if (!chosen) throw failure('STUDIO_MODEL_UNAVAILABLE', 409, 'Select an available local model for this Plugin Studio conversation.');
    }
    let provider;
    try { provider = require('./chat-models').resolve(config, chosen, legacy); }
    catch { throw failure('STUDIO_MODEL_UNAVAILABLE', 409, 'The selected model is unavailable. Choose another local model for this conversation.'); }
    if (!safeLocalProvider(provider)) throw failure('STUDIO_PROVIDER_NOT_ALLOWED', 403, 'Plugin Studio inference is limited to configured local llama.cpp and private or loopback Ollama providers.');
    const discoveryProvider = provider.capabilities?.models === true ? provider : {
        ...provider, capabilities: { ...provider.capabilities, models: true }
    };
    let discovered;
    try {
        discovered = await providers.models(discoveryProvider, { signal });
    } catch {
        throw failure('STUDIO_PROVIDER_UNAVAILABLE', 503, 'The selected local model provider is unavailable. No message was sent.');
    }
    const expectedId = discoveryIdentity(provider, chosen.model);
    if (!Array.isArray(discovered) || discovered.filter(item => item?.id === expectedId).length !== 1) {
        throw failure('STUDIO_MODEL_UNAVAILABLE', 409, 'The selected model could not be verified by its configured provider. No message was sent.');
    }
    return { provider, configRevision: config.revision };
}

function reserveExchange({ db, userId, input, selection, authorize = () => true }) {
    const userRequestId = `studio-user:${input.requestId}`;
    const assistantRequestId = `studio-assistant:${input.requestId}`;
    db.exec('BEGIN IMMEDIATE');
    try {
        if (authorize() !== true) throw failure('SESSION_EXPIRED', 401, 'Your session expired. Sign in and retry.');
        const chat = db.prepare(`SELECT id,conversation_kind,model_selection,model_selection_revision
            FROM chats WHERE id=? AND user_id=?`).get(input.chatId, userId);
        if (!chat) throw failure('CHAT_NOT_FOUND', 404, 'Plugin Studio conversation not found.');
        if (chat.conversation_kind !== 'plugin-studio') throw failure('STUDIO_CONVERSATION_REQUIRED', 409, 'Open a Plugin Studio conversation to use its development assistant.');
        const saved = parseSelection(chat.model_selection);
        if (saved === undefined || chat.model_selection_revision !== input.modelSelectionRevision ||
            !require('./chat-model-selection').same(saved, selection)) {
            throw failure('CHAT_MODEL_SELECTION_STALE', 409, 'The conversation model changed. Reload the conversation and retry.');
        }
        if (db.prepare('SELECT id FROM messages WHERE response_request_id IN (?,?)').get(userRequestId, assistantRequestId)) {
            throw failure('STUDIO_REQUEST_DUPLICATE', 409, 'This Plugin Studio request has already been submitted. Reload the conversation.');
        }
        const before = db.prepare(`SELECT role,content FROM messages WHERE chat_id=? ORDER BY id`).all(input.chatId);
        const history = before.filter(message => ['user', 'assistant'].includes(message.role) &&
            typeof message.content === 'string' && message.content.length > 0);
        if (history.length + 1 > MAX_HISTORY_MESSAGES ||
            history.reduce((total, message) => total + Buffer.byteLength(message.content, 'utf8'), Buffer.byteLength(input.content, 'utf8')) > MAX_HISTORY_BYTES) {
            throw failure('STUDIO_HISTORY_TOO_LARGE', 413, 'This Studio conversation is too large to send. Start another Plugin Chat to continue.');
        }
        if (history.some(message => /\[Chatbot (?:image|attachment):\s*[a-f0-9-]{36}\]/i.test(message.content))) {
            throw failure('STUDIO_HISTORY_UNSUPPORTED', 409, 'Plugin Studio inference supports text history only. Remove unsupported attachment references before continuing.');
        }
        const insert = db.prepare(`INSERT INTO messages(chat_id,role,content,response_request_id)
            VALUES(?,?,?,?)`);
        insert.run(input.chatId, 'user', input.content, userRequestId);
        const assistant = insert.run(input.chatId, 'assistant', '', assistantRequestId);
        db.exec('COMMIT');
        return { assistantId: assistant.lastInsertRowid,
            messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...history, { role: 'user', content: input.content }] };
    } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
    }
}

function updateAssistant(db, id, content, telemetry, status) {
    db.prepare(`UPDATE messages SET content=?,telemetry_json=?,response_status=? WHERE id=?`)
        .run(content, telemetry ? JSON.stringify(telemetry) : null, status, id);
}

function telemetryFor(provider, observation) {
    const result = { providerId: provider.id, provider: provider.name, model: displayModel(provider) };
    if (!observation || typeof observation !== 'object') return result;
    for (const key of ['generatedTokens','generationSpeed','generationSeconds','promptTokens','cachedTokens',
        'promptSeconds','totalSeconds','loadSeconds','contextUsedTokens','contextCapacityTokens']) {
        const value = observation[key];
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) result[key] = value;
    }
    return result;
}

function displayModel(provider) {
    const model = String(provider.model || '');
    return /[\\/]/.test(model) ? model.split(/[\\/]/).pop().replace(/\.gguf$/i, '') : model;
}

async function streamCompletion({ upstream, res, signal, provider, db, assistantId }) {
    if (!upstream?.ok || !upstream.body) throw failure('STUDIO_INFERENCE_FAILED', 502, 'The selected local provider could not start this response.');
    const reader = upstream.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let buffer = '', data = [], output = '', observation = null, doneSeen = false, totalBytes = 0;
    const send = (status, body) => {
        if (!res.destroyed) {
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(body));
        }
    };
    try {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'Connection': 'keep-alive',
            'X-Chat-Persistence': 'server', 'X-Chat-Provider': encodeURIComponent(provider.name),
            'X-Chat-Model': encodeURIComponent(displayModel(provider)) });
        while (!doneSeen) {
            const { value, done } = await reader.read();
            if (done) {
                buffer += decoder.decode();
                if (buffer.trim() || data.length) throw failure('STUDIO_STREAM_INCOMPLETE', 502, 'The local provider returned an incomplete response.');
                break;
            }
            totalBytes += value.byteLength;
            if (totalBytes > MAX_RESPONSE_BYTES) throw failure('STUDIO_RESPONSE_TOO_LARGE', 502, 'The local provider response exceeded the allowed size.');
            buffer += decoder.decode(value, { stream: true });
            if (buffer.length > 1024 * 1024) throw failure('STUDIO_STREAM_INCOMPLETE', 502, 'The local provider response was invalid.');
            let boundary;
            while ((boundary = buffer.indexOf('\n\n')) >= 0) {
                const event = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
                const payload = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
                if (!payload) continue;
                if (payload === '[DONE]') { doneSeen = true; break; }
                const chunk = JSON.parse(payload);
                if (!chunk || typeof chunk !== 'object' || chunk.error) throw failure('STUDIO_STREAM_INCOMPLETE', 502, 'The local provider returned an invalid response.');
                const piece = chunk.choices?.[0]?.delta?.content;
                if (typeof piece === 'string') output += piece;
                if (output.length > MAX_RESPONSE_BYTES) throw failure('STUDIO_RESPONSE_TOO_LARGE', 502, 'The local provider response exceeded the allowed size.');
                if (chunk.telemetry && typeof chunk.telemetry === 'object') observation = telemetryFor(provider, chunk.telemetry);
                if (!res.destroyed) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
            }
        }
        if (!doneSeen || signal.aborted) throw failure(signal.aborted ? 'STUDIO_INFERENCE_CANCELLED' : 'STUDIO_STREAM_INCOMPLETE', 502, 'The response did not complete.');
        const telemetry = telemetryFor(provider, observation);
        updateAssistant(db, assistantId, output, telemetry, 'completed');
        if (!res.destroyed) res.end('data: {"responseStatus":"completed"}\n\ndata: [DONE]\n\n');
        return { output, telemetry };
    } catch (error) {
        if (signal.aborted) {
            updateAssistant(db, assistantId, output, telemetryFor(provider, observation), 'cancelled');
            return { output, telemetry: telemetryFor(provider, observation), cancelled: true };
        }
        updateAssistant(db, assistantId, output, telemetryFor(provider, observation), 'failed');
        if (!res.headersSent) send(error.status || 502, { error: error.message || 'Studio inference failed.', code: error.code || 'STUDIO_INFERENCE_FAILED' });
        else if (!res.destroyed) res.end(`data: ${JSON.stringify({ error: 'Studio response was interrupted.', responseStatus: 'interrupted' })}\n\n`);
        return { output, telemetry: telemetryFor(provider, observation), error };
    } finally {
        try { await reader.cancel(); } catch {}
        try { reader.releaseLock(); } catch {}
    }
}

function createRoute({ db, connections, providers, authenticate, revalidate = () => true, getLegacyProvider = () => null,
    getGenerationSettings = () => ({ temperature: 0.7, max_tokens: 4096 }) } = {}) {
    if (!db || !connections || !providers || typeof authenticate !== 'function') throw new TypeError('Studio inference dependencies required');
    return async function handle(req, res) {
        if (req.url.split('?')[0] !== '/api/plugin-studio/chat') return false;
        const send = (status, body) => {
            if (res.headersSent || res.destroyed) return;
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(body));
        };
        const user = authenticate(req);
        if (!user?.id) { send(401, { error: 'Authentication required.', code: 'SESSION_EXPIRED' }); return true; }
        if (req.method !== 'POST' || !require('./plugin-registry-routes').sameOrigin(req)) {
            send(403, { error: 'A same-origin Plugin Studio request is required.', code: 'STUDIO_REQUEST_FORBIDDEN' }); return true;
        }
        let input, provider, config, selection, reservation;
        const controller = new AbortController();
        const disconnected = () => { if (!res.writableFinished) controller.abort(); };
        res.once('close', disconnected);
        try {
            input = await readRequest(req);
            if (controller.signal.aborted) throw failure('STUDIO_INFERENCE_CANCELLED', 499, 'The request was cancelled.');
            const chat = db.prepare(`SELECT conversation_kind,model_selection,model_selection_revision
                FROM chats WHERE id=? AND user_id=?`).get(input.chatId, user.id);
            if (!chat) throw failure('CHAT_NOT_FOUND', 404, 'Plugin Studio conversation not found.');
            if (chat.conversation_kind !== 'plugin-studio') throw failure('STUDIO_CONVERSATION_REQUIRED', 409, 'Open a Plugin Studio conversation to use its development assistant.');
            selection = parseSelection(chat.model_selection);
            if (selection === undefined || chat.model_selection_revision !== input.modelSelectionRevision) {
                throw failure('CHAT_MODEL_SELECTION_STALE', 409, 'The conversation model changed. Reload the conversation and retry.');
            }
            config = await connections.read();
            provider = (await resolveProvider({ config, selection, legacy: getLegacyProvider(config), providers,
                signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) })).provider;
            if (!await revalidate(req, user)) throw failure('SESSION_EXPIRED', 401, 'Your session expired. Sign in and retry.');
            const latestConfig = await connections.read();
            const latestChat = db.prepare(`SELECT conversation_kind,model_selection,model_selection_revision
                FROM chats WHERE id=? AND user_id=?`).get(input.chatId, user.id);
            const latestSelection = latestChat && parseSelection(latestChat.model_selection);
            if (latestConfig.revision !== config.revision || !latestChat || latestChat.conversation_kind !== 'plugin-studio' ||
                latestChat.model_selection_revision !== input.modelSelectionRevision || latestSelection === undefined ||
                !require('./chat-model-selection').same(latestSelection, selection)) {
                throw failure('CHAT_MODEL_SELECTION_STALE', 409, 'The conversation model or provider settings changed. Reload and retry.');
            }
            reservation = reserveExchange({ db, userId: user.id, input, selection,
                authorize: () => authenticate(req)?.id === user.id });
            const settings = getGenerationSettings(user.id) || {};
            const generation = { messages: reservation.messages,
                ...(Number.isFinite(settings.temperature) ? { temperature: Math.min(2, Math.max(0, settings.temperature)) } : {}),
                ...(Number.isSafeInteger(settings.max_tokens ?? settings.maxTokens) ?
                    { max_tokens: Math.min(32768, Math.max(1, settings.max_tokens ?? settings.maxTokens)) } : {}) };
            const upstream = await providers.chat(provider, generation, { signal: controller.signal });
            if (!upstream?.ok) throw failure('STUDIO_PROVIDER_UNAVAILABLE', 503, 'The selected local provider could not complete this response.');
            await streamCompletion({ upstream, res, signal: controller.signal,
                provider: { ...provider, model: displayModel(provider) }, db, assistantId: reservation.assistantId });
        } catch (error) {
            if (reservation && provider) updateAssistant(db, reservation.assistantId, '',
                telemetryFor(provider), controller.signal.aborted ? 'cancelled' : 'failed');
            const known = error.status ? error : failure('STUDIO_INFERENCE_FAILED', 500, 'Plugin Studio inference could not be completed.');
            send(known.status || 500, { error: known.message, code: known.code });
        } finally { res.off('close', disconnected); controller.abort(); }
        return true;
    };
}

module.exports = { SYSTEM_PROMPT, createRoute, safeLocalProvider, discoveryIdentity, resolveProvider, reserveExchange, streamCompletion, telemetryFor, displayModel };
