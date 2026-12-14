'use strict';

const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');

const MAX_PENDING = 500;
const TTL_MS = 5 * 60 * 1000;

function canonical(value) {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).filter(key => key !== 'fallbackApprovalId').sort()
            .map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

function digest(value) { return createHash('sha256').update(value).digest(); }
function sameDigest(a, b) {
    return Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.length === b.length && timingSafeEqual(a, b);
}
function pair(value) {
    return value && typeof value.providerId === 'string' && value.providerId.length <= 100 &&
        typeof value.model === 'string' && value.model.length <= 4096
        ? { providerId: value.providerId, model: value.model } : null;
}

function createApprovalStore({ now = Date.now, random = randomBytes, ttlMs = TTL_MS, maxPending = MAX_PENDING } = {}) {
    const pending = new Map();
    function prune() {
        const current = now();
        for (const [id, entry] of pending) if (entry.expiresAt <= current) pending.delete(id);
    }
    function binding({ userId, sessionToken, chatId, request }) {
        if ((typeof userId !== 'string' && !Number.isSafeInteger(userId)) || typeof sessionToken !== 'string' || !sessionToken ||
            typeof chatId !== 'string' || !chatId || !request || typeof request !== 'object' || Array.isArray(request)) return null;
        return { userId: String(userId), session: digest(sessionToken), chatId, request: digest(canonical(request)) };
    }
    function matches(entry, bound) {
        return entry.userId === bound.userId && entry.chatId === bound.chatId &&
            sameDigest(entry.session, bound.session) && sameDigest(entry.request, bound.request);
    }
    function create({ userId, sessionToken, chatId, request, preferred, alternative, localNonBillable }) {
        prune();
        const bound = binding({ userId, sessionToken, chatId, request });
        const preferredPair = pair(preferred), alternativePair = pair(alternative);
        if (!bound || !preferredPair || !alternativePair || preferredPair.providerId === alternativePair.providerId &&
            preferredPair.model === alternativePair.model || localNonBillable !== true || pending.size >= maxPending) return null;
        const id = random(32).toString('base64url');
        const expiresAt = now() + ttlMs;
        pending.set(id, { ...bound, preferred: preferredPair, alternative: alternativePair, expiresAt, state: 'pending' });
        return { id, expiresAt };
    }
    function reserve(id, bindingInput) {
        prune();
        if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{40,50}$/.test(id)) return null;
        const entry = pending.get(id), bound = binding(bindingInput);
        if (!entry || entry.state !== 'pending' || !bound || !matches(entry, bound)) return null;
        entry.state = 'processing';
        return { preferred: { ...entry.preferred }, alternative: { ...entry.alternative }, expiresAt: entry.expiresAt };
    }
    function consume(id) {
        const entry = pending.get(id);
        if (!entry || entry.state !== 'processing' || entry.expiresAt <= now()) return false;
        pending.delete(id);
        return true;
    }
    function invalidate(id) { return pending.delete(id); }
    function cancel(id, bindingInput) {
        prune();
        const entry = pending.get(id);
        const userId = bindingInput && String(bindingInput.userId);
        const session = typeof bindingInput?.sessionToken === 'string' ? digest(bindingInput.sessionToken) : null;
        if (!entry || entry.state !== 'pending' || !session || entry.userId !== userId ||
            entry.chatId !== bindingInput.chatId || !sameDigest(entry.session, session)) return false;
        pending.delete(id);
        return true;
    }
    function clear() { pending.clear(); }
    return { create, reserve, consume, invalidate, cancel, clear, size: () => pending.size };
}

const store = createApprovalStore();
module.exports = { createApprovalStore, store, TTL_MS, canonical };
