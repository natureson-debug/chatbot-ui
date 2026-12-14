'use strict';

function pair(value) {
    return value === null ? null : value && typeof value.providerId === 'string' && value.providerId.length <= 48 &&
        typeof value.model === 'string' && value.model.length <= 512 &&
        Object.keys(value).every(key => key === 'providerId' || key === 'model')
        ? { providerId: value.providerId, model: value.model } : undefined;
}

function same(a, b) {
    const left = pair(a), right = pair(b);
    if (left === undefined || right === undefined) return false;
    return left === null ? right === null : right !== null &&
        left.providerId === right.providerId && left.model === right.model;
}

function validateDefaultSelection(value, existing, catalog) {
    const requested = pair(value);
    if (requested === undefined) return undefined;
    if (requested && !same(requested, existing) && (!Array.isArray(catalog) ||
        catalog.filter(choice => choice?.providerId === requested.providerId && choice?.model === requested.model).length !== 1)) return undefined;
    return requested;
}

function resolveInitialSelection(userDefault, applicationDefault, catalog) {
    if (userDefault !== null && userDefault !== undefined) {
        const saved = pair(userDefault);
        if (saved === undefined) throw new TypeError('Invalid user model default');
        return saved;
    }
    const app = pair(applicationDefault);
    if (app && Array.isArray(catalog) && catalog.filter(item => item?.providerId === app.providerId && item?.model === app.model).length === 1) return app;
    return null;
}

function insertChat(db, id, title, userId, modelSelection, conversationKind = 'standard') {
    if (typeof userId !== 'string' || !userId.trim()) throw new Error('A chat owner is required');
    if (!['standard', 'plugin-studio'].includes(conversationKind)) throw new TypeError('Invalid conversation kind');
    if (modelSelection === undefined) {
        const saved = db.prepare('SELECT model_selection FROM user_settings WHERE user_id=?').get(userId)?.model_selection;
        modelSelection = saved ? JSON.parse(saved) : null;
    }
    const normalized = pair(modelSelection);
    if (normalized === undefined) throw new Error('Invalid chat model selection');
    const raw = normalized === null ? null : JSON.stringify(normalized);
    db.prepare(`INSERT INTO chats (id,title,user_id,model_selection,model_selection_revision,conversation_kind) VALUES(?,?,?,?,0,?)`)
        .run(id, title, userId, raw, conversationKind);
    return { modelSelection: normalized, modelSelectionRevision: 0, conversationKind };
}

function serializeChats(rows) {
    return rows.map(row => {
        const modelSelection = row.model_selection === null ? null : pair(JSON.parse(row.model_selection));
        if (modelSelection === undefined || !Number.isSafeInteger(row.model_selection_revision) || row.model_selection_revision < 0) {
            throw new TypeError('Invalid stored chat model selection');
        }
        return { id: row.id, title: row.title, scroll_top: row.scroll_top, revision: row.revision,
            modelSelection, modelSelectionRevision: row.model_selection_revision,
            conversationKind: row.conversation_kind || 'standard' };
    });
}

function createRoute({ db, authenticate, catalog, transaction, revalidate } = {}) {
    return async function handle(req, res, chatId) {
        const reply = (status, value) => {
            res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(value));
        };
        const user = authenticate?.();
        if (!user) { reply(401, { error: 'Authentication required', code: 'SESSION_EXPIRED' }); return true; }
        const current = () => {
            const value = authenticate?.();
            return value && value.id === user.id;
        };
        if (req.method !== 'PATCH' || !require('./restart-request').validRestartRequest({ ...req,
            headers: { ...req.headers, 'x-chatbot-action': req.headers?.['x-chatbot-action'] === 'chat-model-selection' ? 'restart-ai' : null } })) {
            reply(403, { error: 'Same-origin request required', code: 'CHAT_MODEL_SELECTION_INVALID' }); return true;
        }
        let input;
        try {
            let body = '';
            for await (const chunk of req) { body += chunk; if (body.length > 4096) throw Error(); }
            input = JSON.parse(body);
        } catch { reply(400, { error: 'Invalid model selection request', code: 'CHAT_MODEL_SELECTION_INVALID' }); return true; }
        if (!input || Object.keys(input).some(key => !['modelSelection', 'expectedSelectionRevision'].includes(key))) {
            reply(400, { error: 'Invalid model selection request', code: 'CHAT_MODEL_SELECTION_INVALID' }); return true;
        }
        const requested = pair(input?.modelSelection);
        if (requested === undefined || !Number.isSafeInteger(input?.expectedSelectionRevision) || input.expectedSelectionRevision < 0) {
            reply(400, { error: 'Invalid model selection request', code: 'CHAT_MODEL_SELECTION_INVALID' }); return true;
        }
        try {
            const owned = db.prepare('SELECT model_selection,model_selection_revision FROM chats WHERE id=? AND user_id=?').get(chatId, user.id);
            if (!owned) { reply(404, { error: 'Conversation not found', code: 'CHAT_NOT_FOUND' }); return true; }
            if (owned.model_selection_revision !== input.expectedSelectionRevision) {
                let saved = null; try { saved = owned.model_selection === null ? null : pair(JSON.parse(owned.model_selection)); } catch {}
                reply(409, { error: 'The conversation model changed elsewhere. Reload its current selection.', code: 'CHAT_MODEL_SELECTION_STALE',
                    modelSelection: saved, modelSelectionRevision: owned.model_selection_revision }); return true;
            }
            if (requested) {
                const choices = await catalog();
                if (!Array.isArray(choices) || choices.filter(choice => choice?.providerId === requested.providerId && choice?.model === requested.model).length !== 1) {
                    reply(400, { error: 'Choose a registered, authorized model or the application default.', code: 'MODEL_SELECTION_UNAVAILABLE' }); return true;
                }
            }
            if (!current() || revalidate && !(await revalidate())) {
                reply(401, { error: 'Session expired', code: 'SESSION_EXPIRED' }); return true;
            }
            const revision = owned.model_selection_revision;
            if (revision >= Number.MAX_SAFE_INTEGER) { reply(409, { error: 'Conversation selection revision is exhausted', code: 'CHAT_MODEL_SELECTION_STALE' }); return true; }
            const nextRevision = revision + 1;
            const raw = requested === null ? null : JSON.stringify(requested);
            const result = transaction(() => {
                if (!current()) return 0;
                return db.prepare(`UPDATE chats SET model_selection=?,model_selection_revision=?
                    WHERE id=? AND user_id=? AND model_selection_revision=?`).run(raw, nextRevision, chatId, user.id, revision).changes;
            });
            if (result !== 1) {
                const latest = db.prepare('SELECT model_selection,model_selection_revision FROM chats WHERE id=? AND user_id=?').get(chatId, user.id);
                let saved = null; try { saved = latest?.model_selection === null ? null : pair(JSON.parse(latest?.model_selection)); } catch {}
                reply(409, { error: 'The conversation model changed elsewhere. Reload its current selection.', code: 'CHAT_MODEL_SELECTION_STALE',
                    modelSelection: saved, modelSelectionRevision: latest?.model_selection_revision }); return true;
            }
            reply(200, { modelSelection: requested, modelSelectionRevision: nextRevision });
        } catch {
            reply(400, { error: 'Model selection could not be saved', code: 'CHAT_MODEL_SELECTION_INVALID' });
        }
        return true;
    };
}

module.exports = { pair, same, validateDefaultSelection, resolveInitialSelection, insertChat, serializeChats, createRoute };
