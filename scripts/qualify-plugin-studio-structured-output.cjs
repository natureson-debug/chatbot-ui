'use strict';

// Manual, opt-in qualification for the two approved local Plugin Studio models.
// This utility never persists a capability declaration or touches the app DB.
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const connections = require('../core/connections');
const models = require('../core/provider-models');
const { resolveProvider, discoveryIdentity, displayModel, safeLocalProvider } = require('../core/plugin-studio-inference');
const providers = require('../core/provider-adapter');
const { PROPOSAL_OUTPUT_SCHEMA } = require('../core/plugin-studio-output-schema');
const { collectOutput, parseAndValidateProposal } = require('../core/plugin-studio-generation');
const runtime = require('../core/declarative-plugin-runtime');

const TARGETS = [
    { providerId: 'llama', model: 'qwen:latest', adapter: 'llama.cpp', requireBackendIdentity: true },
    { providerId: 'mac-mini-ollama', model: 'devstral-small-2:24b', adapter: 'ollama', requireBackendIdentity: false }
];
const MAX_TOKENS = 1024;
const CANCEL_TIMEOUT_MS = 12000;
const UNSUPPORTED_STATUS = new Set([400, 404, 415, 422, 501]);

const task = [
    'Generate a private declarative Temperature Converter plugin.',
    'Input: celsius, a number from -273.15 to 100000.',
    'Outputs: fahrenheit = celsius * 9 / 5 + 32; kelvin = celsius + 273.15; aboveFreezing = celsius > 0.',
    'Use only the supported declarative expression tree. No executable code or permissions.',
    'Return exactly the generation protocol JSON object and no prose.'
].join(' ');

function safeError(error) {
    const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,80}$/.test(error.code) ? error.code : 'QUALIFICATION_FAILED';
    const status = Number.isInteger(error?.httpStatus) && error.httpStatus >= 100 && error.httpStatus <= 599 ? error.httpStatus : null;
    return { code, ...(status === null ? {} : { httpStatus: status }) };
}

function messages(specification) {
    return [
        { role: 'system', content: `${specification}\n\nGeneration mode: return only one JSON object with exactly the manifest and definition fields. No Markdown or commentary.` },
        { role: 'user', content: task }
    ];
}

function expectedCases() {
    return [
        { input: { celsius: -40 }, expected: { fahrenheit: -40, kelvin: 233.15, aboveFreezing: false } },
        { input: { celsius: 0 }, expected: { fahrenheit: 32, kelvin: 273.15, aboveFreezing: false } },
        { input: { celsius: 100 }, expected: { fahrenheit: 212, kelvin: 373.15, aboveFreezing: true } }
    ];
}

function runMath(proposal) {
    const cases = expectedCases();
    const results = cases.map(({ input, expected }) => {
        try {
            const actual = runtime.executeDefinition({ definition: proposal.definition, input,
                expectedDefinitionHash: proposal.definitionHash,
                inputSchema: proposal.manifest.inputSchema, outputSchema: proposal.manifest.outputSchema });
            const output = actual.output;
            const matches = output && typeof output === 'object' &&
                Object.keys(expected).every(key => typeof expected[key] === 'number'
                    ? typeof output[key] === 'number' && Math.abs(output[key] - expected[key]) <= 0.005
                    : output[key] === expected[key]) && Object.keys(output).length === Object.keys(expected).length;
            return matches;
        } catch { return false; }
    });
    return { passed: results.every(Boolean), casesPassed: results.filter(Boolean).length, casesTotal: cases.length };
}

async function qualifyMode({ provider, providers: adapter = providers, mode, specification, signal }) {
    const testProvider = { ...provider, capabilities: { ...provider.capabilities, structuredOutput: mode } };
    const pluginId = randomUUID();
    const upstream = await adapter.chat(testProvider, { messages: messages(specification), temperature: 0,
        max_tokens: MAX_TOKENS }, { signal, structuredOutput: { mode,
            ...(mode === 'json_schema' ? { schema: PROPOSAL_OUTPUT_SCHEMA } : {}) } });
    const collected = await collectOutput(upstream, signal);
    const proposal = parseAndValidateProposal(collected.output, pluginId, '1.0.0');
    return { structuralValidation: 'pass', math: runMath(proposal) };
}

async function cancellationCheck({ provider, providers: adapter = providers, mode, specification }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CANCEL_TIMEOUT_MS);
    timer.unref?.();
    let reader;
    try {
        const testProvider = { ...provider, capabilities: { ...provider.capabilities, structuredOutput: mode } };
        const upstream = await adapter.chat(testProvider, { messages: messages(specification), temperature: 0,
            max_tokens: MAX_TOKENS }, { signal: controller.signal, structuredOutput: { mode,
                ...(mode === 'json_schema' ? { schema: PROPOSAL_OUTPUT_SCHEMA } : {}) } });
        if (!upstream?.ok || !upstream.body) return { status: 'failed', abortRequested: false, firstStreamChunk: 'unavailable' };
        reader = upstream.body.getReader();
        let timeoutHandle;
        const first = await Promise.race([
            reader.read().then(value => ({ value })),
            new Promise(resolve => { timeoutHandle = setTimeout(() => resolve({ timeout: true }), CANCEL_TIMEOUT_MS - 250); })
        ]);
        clearTimeout(timeoutHandle);
        controller.abort();
        await reader.cancel().catch(() => {});
        const firstStreamChunk = first.timeout ? 'timeout' : first.value?.done ? 'ended' : 'received';
        return { status: firstStreamChunk === 'received' && controller.signal.aborted ? 'pass' : 'inconclusive',
            abortRequested: controller.signal.aborted, firstStreamChunk };
    } catch (error) {
        controller.abort();
        return { status: 'failed', abortRequested: controller.signal.aborted,
            firstStreamChunk: 'request-failed', error: safeError(error) };
    } finally {
        clearTimeout(timer);
        try { reader?.releaseLock(); } catch {}
    }
}

async function qualifyTarget(config, target, specification, adapter = providers) {
    const result = { providerId: target.providerId, configuredModel: target.model, adapter: target.adapter,
        discovery: 'failed', backendIdentityMatch: 'not-verified', structuredOutput: 'unqualified', structuralValidation: 'not-run',
        mathematicalCorrectness: 'not-run', cancellation: { status: 'not-run' } };
    try {
        const selection = { providerId: target.providerId, model: target.model };
        const configured = config.connections.filter(item => item.id === target.providerId);
        if (configured.length !== 1 || configured[0].adapter !== target.adapter) throw Object.assign(Error(), { code: 'TARGET_CONFIGURATION_MISMATCH' });
        if (configured[0].enabled === false) throw Object.assign(Error(), { code: 'TARGET_PROVIDER_DISABLED' });
        const matchingModels = models.list(configured[0]).filter(item => item.id === target.model);
        const selectedModel = matchingModels.filter(item => item.enabled && item.chat);
        result.configuredModelEntryCount = matchingModels.length;
        result.eligibleModelEntryCount = selectedModel.length;
        if (matchingModels.length > 1) throw Object.assign(Error(), { code: 'TARGET_MODEL_ID_AMBIGUOUS' });
        if (matchingModels.length === 0) throw Object.assign(Error(), { code: 'TARGET_MODEL_NOT_CONFIGURED' });
        if (selectedModel.length !== 1) throw Object.assign(Error(), { code: 'TARGET_MODEL_NOT_ELIGIBLE' });
        const resolved = await resolveProvider({ config, selection, legacy: null, providers: adapter,
            signal: AbortSignal.timeout(8000) });
        const provider = resolved.provider;
        if (!safeLocalProvider(provider) || provider.adapter !== target.adapter) throw Object.assign(Error(), { code: 'LOCAL_PROVIDER_CHECK_FAILED' });
        if (target.requireBackendIdentity && (!provider.backendModelIdentity || provider.model !== target.model)) {
            throw Object.assign(Error(), { code: 'VERIFIED_BACKEND_IDENTITY_REQUIRED' });
        }
        const identity = discoveryIdentity(provider, target.model);
        if (typeof identity !== 'string' || !identity || /[\r\n\0]/.test(identity)) throw Object.assign(Error(), { code: 'BACKEND_IDENTITY_INVALID' });
        if (!provider.parameters.includes('max_tokens')) throw Object.assign(Error(), { code: 'BOUNDED_TOKEN_PARAMETER_REQUIRED' });
        result.configuredStructuredOutput = provider.capabilities?.structuredOutput || 'unverified';
        result.discovery = 'pass';
        result.backendIdentityMatch = target.requireBackendIdentity ? 'exact_configured_backend_identity' : 'exact_discovered_model_id';
        result.verifiedModelIdentity = displayModel({ ...provider, model: identity });

        let mode = 'json_schema', firstError;
        try {
            const validated = await qualifyMode({ provider, providers: adapter, mode, specification, signal: AbortSignal.timeout(180000) });
            result.structuredOutput = mode; result.structuralValidation = validated.structuralValidation;
            result.mathematicalCorrectness = validated.math.passed ? 'pass' : 'fail';
            result.mathCases = validated.math;
        } catch (error) {
            firstError = error;
            result.schemaAttempt = safeError(error);
            if (error.code !== 'PROVIDER_STRUCTURED_OUTPUT_UNAVAILABLE' || !UNSUPPORTED_STATUS.has(error.httpStatus)) {
                result.failure = safeError(error);
            } else {
                mode = 'json_object';
                try {
                    const validated = await qualifyMode({ provider, providers: adapter, mode, specification, signal: AbortSignal.timeout(180000) });
                    result.structuredOutput = mode; result.structuralValidation = validated.structuralValidation;
                    result.mathematicalCorrectness = validated.math.passed ? 'pass' : 'fail';
                    result.mathCases = validated.math;
                    result.fallbackReason = 'schema_mode_rejected';
                } catch (fallbackError) { result.failure = safeError(fallbackError); }
            }
        }
        if (result.structuredOutput !== 'unqualified') {
            result.cancellation = await cancellationCheck({ provider, providers: adapter, mode: result.structuredOutput, specification });
            result.upstreamCancellation = 'not independently observable; client request abort was issued';
        } else if (firstError) result.cancellation = { status: 'not-run', reason: 'no successful structured mode to cancel' };
    } catch (error) { result.failure = safeError(error); }
    return result;
}

function parseProviderFilter(args = process.argv.slice(2)) {
    if (!Array.isArray(args) || args.length === 0) return null;
    if (args.length !== 2 || args[0] !== '--provider' || !TARGETS.some(target => target.providerId === args[1])) {
        throw Object.assign(Error(), { code: 'INVALID_PROVIDER_FILTER' });
    }
    return args[1];
}

async function runQualification({ providerId = null } = {}) {
    if (providerId !== null && !TARGETS.some(target => target.providerId === providerId)) {
        throw Object.assign(Error(), { code: 'INVALID_PROVIDER_FILTER' });
    }
    const config = await connections.read();
    const specification = await fs.readFile(path.join(__dirname, '..', 'core', 'plugin-studio-assistant-spec.md'), 'utf8');
    const results = [];
    for (const target of TARGETS.filter(item => providerId === null || item.providerId === providerId)) {
        results.push(await qualifyTarget(config, target, specification));
    }
    return { utility: 'MP10E.2.3.1', results,
        note: 'No capability declaration was saved. Structural validity is separate from mathematical correctness.' };
}

if (require.main === module) {
    let providerId;
    try { providerId = parseProviderFilter(); }
    catch (error) {
        process.stdout.write(`${JSON.stringify({ utility: 'MP10E.2.3.1', success: false, error: safeError(error) })}\n`);
        process.exitCode = 2;
    }
    if (process.exitCode !== 2) runQualification({ providerId }).then(result => {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        if (result.results.some(item => item.discovery !== 'pass' || item.structuredOutput === 'unqualified' ||
            item.structuralValidation !== 'pass' || item.mathematicalCorrectness !== 'pass' || item.cancellation.status !== 'pass')) process.exitCode = 1;
    }).catch(error => {
        process.stdout.write(`${JSON.stringify({ utility: 'MP10E.2.3.1', success: false, error: safeError(error) })}\n`);
        process.exitCode = 1;
    });
}

module.exports = { TARGETS, task, expectedCases, runMath, qualifyMode, cancellationCheck,
    qualifyTarget, parseProviderFilter, runQualification };
