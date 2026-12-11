'use strict';

const preferenceStore = require('./routing-preferences');
const modelRouter = require('./model-router');
const modelCatalog = require('./chat-models');
const providerModels = require('./provider-models');
const CLOUD_ADAPTERS = new Set(['openai-responses', 'deepseek-chat']);

function failure(code) { const error = Error(code); error.code = code; return error; }
const pairKey = pair => JSON.stringify([pair.providerId, pair.model]);
function approvalLabel(value) {
    if (!value || typeof value.providerId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value.providerId) ||
        typeof value.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/.test(value.model) ||
        value.model.startsWith('/') || /(^|\/)\.\.(\/|$)/.test(value.model) || /^[A-Za-z]:/.test(value.model)) return null;
    const providerName = typeof value.providerName === 'string' && /^[A-Za-z0-9][A-Za-z0-9 _().-]{0,79}$/.test(value.providerName)
        ? value.providerName : value.providerId;
    return { providerId: value.providerId, providerName, model: value.model };
}

function expectedDiscoveredIdentity(connection, configuredModel) {
    if (connection.adapter === 'llama.cpp' && configuredModel === connection.model &&
        typeof connection.backendModelIdentity === 'string' && connection.backendModelIdentity.length > 0) {
        return connection.backendModelIdentity;
    }
    return configuredModel;
}

function hasUnambiguousDiscoveredIdentity(models, expectedIdentity) {
    return Array.isArray(models) && models.filter(model => model?.id === expectedIdentity).length === 1;
}

function loadPreferences(db, user, catalog) {
    const raw = db.prepare('SELECT routing_preferences FROM user_settings WHERE user_id=?').get(user)?.routing_preferences;
    if (!raw) return preferenceStore.defaults();
    try {
        const input = JSON.parse(raw);
        const storedIdentities = Object.values(input.priorities || {}).flat();
        // Validate the preference structure while retaining now-missing identities
        // so fallback policy can treat a removed preferred model as unavailable.
        return preferenceStore.validate(input, [...catalog, ...storedIdentities]);
    } catch { return preferenceStore.defaults(); }
}

function providerCost(connection, freeProviders) {
    if (CLOUD_ADAPTERS.has(connection.adapter)) return 'paid';
    let loopback = false;
    try { loopback = require('./connections').isLoopback(new URL(connection.endpoint).hostname); } catch {}
    if (connection.adapter === 'llama.cpp' && loopback) return 'free';
    return freeProviders.has(connection.id) ? 'free' : 'unknown';
}

async function legacyAvailable(signal) {
    const result = await require('./llama-client').readTelemetryResource('/health', { signal });
    if (result.status !== 200) return false;
    try { return JSON.parse(result.text)?.status === 'ok'; } catch { return false; }
}

async function select({ db, user, connections, providers, selection, legacy = null, authorize,
    free = require('./vision-routing').freeProviders(), signal, timeoutMs = 15000, approvedFallback = null } = {}) {
    const authorizeNow = typeof authorize === 'function' ? authorize : () => false;
    if (!authorizeNow()) throw failure('SESSION_EXPIRED');

    const config = structuredClone(await connections.read());
    const legacyProvider = legacy;
    const catalog = modelCatalog.choices(config, legacyProvider);
    const stored = loadPreferences(db, user, catalog);
    if (!stored.enabled) return null;

    const defaultModel = selection && typeof selection.providerId === 'string' && typeof selection.model === 'string'
        ? { providerId: selection.providerId, model: selection.model }
        : modelCatalog.defaultChoice(config, legacyProvider);
    const available = new Map();
    const profiles = new Map();
    const registered = new Map(catalog.map(entry => [pairKey(entry), entry]));
    const bases = new Map(config.connections.map(connection => [connection.id, connection]));
    if (legacyProvider) bases.set(legacyProvider.id, legacyProvider);
    const candidates = [...stored.priorities.text, ...(defaultModel ? [defaultModel] : [])]
        .filter((pair, index, all) => all.findIndex(other => pairKey(other) === pairKey(pair)) === index);
    const deadline = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);

    for (const pair of candidates) {
        if (!authorizeNow()) throw failure('SESSION_EXPIRED');
        const entry = registered.get(pairKey(pair));
        const base = bases.get(pair.providerId);
        if (!entry || !base) continue;
        const cost = providerCost(base, free);
        if (CLOUD_ADAPTERS.has(base.adapter) || cost !== 'free') continue;
        try {
            deadline.throwIfAborted();
            const isAvailable = base.id === 'legacy-local'
                ? await legacyAvailable(deadline)
                : hasUnambiguousDiscoveredIdentity(
                    await providers.models(base, { signal: deadline }),
                    expectedDiscoveredIdentity(base, pair.model));
            const checkedAt = new Date().toISOString();
            available.set(pairKey(pair), { ...pair, state: isAvailable ? 'available' : 'unavailable', checkedAt });
            if (isAvailable && providerModels.ready(base) && entry.capabilities) {
                // The administrator's enabled/chat model registration and a
                // supported streaming adapter are the evidence for text support.
                const observed = require('./model-capabilities').cachedCapabilities(base, pair.model, Date.now(), true);
                const textCapability = observed?.capabilities?.text?.state === 'unsupported'
                    ? observed.capabilities.text
                    : { state: 'verified', scope: 'native', method: 'registered-chat-adapter' };
                profiles.set(pairKey(pair), { providerId: pair.providerId, model: pair.model, checkedAt,
                    capabilities: { text: textCapability } });
            }
        } catch {
            if (signal?.aborted) throw failure('TEXT_ROUTING_CANCELLED');
            available.set(pairKey(pair), { ...pair, state: 'unavailable', checkedAt: new Date().toISOString() });
        }
    }
    if (signal?.aborted) throw failure('TEXT_ROUTING_CANCELLED');

    const decision = modelRouter.decide({
        config, legacy: legacyProvider, defaultModel, request: { task: 'text' }, priorities: stored.priorities,
        authorize: (pair, resolved) => authorizeNow() && registered.has(pairKey(pair)) &&
            !CLOUD_ADAPTERS.has(resolved.adapter) && providerCost(resolved, free) === 'free',
        availability: pair => available.get(pairKey(pair)) ?? { ...pair, state: 'unavailable', checkedAt: new Date().toISOString() },
        costPolicy: (_pair, resolved) => providerCost(resolved, free), approvePaid: () => false,
        capabilities: (_connection, model) => {
            const match = candidates.find(pair => pair.model === model && pair.providerId === _connection.id);
            return match ? profiles.get(pairKey(match)) ?? null : null;
        }
    });

    if (!authorizeNow() || (await connections.read()).revision !== config.revision ||
        JSON.stringify(loadPreferences(db, user, catalog)) !== JSON.stringify(stored)) {
        throw failure('TEXT_ROUTING_CHANGED');
    }
    if (!decision.selected) {
        const reasons = decision.candidates.map(candidate => candidate.reason);
        if (reasons.includes('paid-authorization-required') || reasons.includes('not-authorized')) throw failure('TEXT_PROVIDER_NOT_AUTHORIZED');
        if (reasons.includes('provider-unavailable-or-unverified')) throw failure('TEXT_PROVIDER_UNAVAILABLE');
        if (reasons.includes('text-unknown') || reasons.includes('text-unsupported')) throw failure('TEXT_CAPABILITY_NOT_VERIFIED');
        throw failure('TEXT_NO_ELIGIBLE_MODEL');
    }
    if (decision.fallbackUsed && stored.fallback !== 'next-eligible') {
        if (stored.fallback === 'ask') {
            const approved = approvedFallback?.providerId === decision.selected.providerId &&
                approvedFallback?.model === decision.selected.model;
            if (!approved) {
                const preferred = candidates.find(pair => !available.get(pairKey(pair)) ||
                    available.get(pairKey(pair)).state !== 'available');
                const labels = new Map(modelCatalog.choices(config, legacyProvider)
                    .map(item => [pairKey(item), item]));
                const preferredLabel = preferred && labels.get(pairKey(preferred));
                const alternativeLabel = labels.get(pairKey(decision.selected));
                const selectedProvider = bases.get(decision.selected.providerId);
                const error = failure('TEXT_FALLBACK_CONFIRMATION_REQUIRED');
                const safePreferred = approvalLabel({ ...preferred, providerName: preferredLabel?.providerName });
                const safeAlternative = approvalLabel({ ...decision.selected, providerName: alternativeLabel?.providerName });
                if (safePreferred && safeAlternative && selectedProvider && providerCost(selectedProvider, free) === 'free') {
                    error.fallbackApproval = { preferred: { ...safePreferred, status: 'unavailable' },
                        alternative: { ...safeAlternative, status: 'available' }, localNonBillable: true };
                }
                throw error;
            }
        } else throw failure('TEXT_FALLBACK_DISABLED');
    }

    const provider = modelCatalog.resolve(config, decision.selected, legacyProvider);
    return { provider, decision, conversationDefault: defaultModel,
        notice: decision.fallbackUsed ? 'automatic-text-fallback' : 'automatic-text-routing',
        revalidate: async () => !signal?.aborted && authorizeNow() &&
            (await connections.read()).revision === config.revision &&
            JSON.stringify(loadPreferences(db, user, catalog)) === JSON.stringify(stored) };
}

module.exports = { select, providerCost, legacyAvailable, loadPreferences, expectedDiscoveredIdentity,
    hasUnambiguousDiscoveredIdentity, failure };
