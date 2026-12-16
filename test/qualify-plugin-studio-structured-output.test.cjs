'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { qualifyMode, qualifyTarget, runMath, parseProviderFilter } = require('../scripts/qualify-plugin-studio-structured-output.cjs');
const { createAdapter } = require('../core/provider-adapter');

const inputSchema = { type: 'object', additionalProperties: false,
    properties: { celsius: { type: 'number', minimum: -273.15, maximum: 100000 } }, required: ['celsius'] };
const outputSchema = { type: 'object', additionalProperties: false,
    properties: { fahrenheit: { type: 'number' }, kelvin: { type: 'number' }, aboveFreezing: { type: 'boolean' } },
    required: ['fahrenheit', 'kelvin', 'aboveFreezing'] };
const input = { op: 'input', field: 'celsius' };
const number = value => ({ op: 'number', value });
const definition = { definitionVersion: 1, outputs: {
    fahrenheit: { op: 'add', left: { op: 'divide', left: { op: 'multiply', left: input, right: number(9) }, right: number(5) }, right: number(32) },
    kelvin: { op: 'add', left: input, right: number(273.15) },
    aboveFreezing: { op: 'gt', left: input, right: number(0) }
} };
const candidate = { manifest: { name: 'Temperature Converter', description: 'Converts Celsius to Fahrenheit and Kelvin.',
    entryPoint: 'temperature-converter/v1', runtime: { kind: 'declarative' }, inputSchema, outputSchema,
    permissions: { network: [], filesystem: [], database: [] } }, definition };
const sse = value => new Response([
    `data: ${JSON.stringify({ choices: [{ delta: { content: typeof value === 'string' ? value : JSON.stringify(value) }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`,
    'data: [DONE]\n\n'
].join(''));

test('math qualification is distinct from structural validation', () => {
    const { parseAndValidateProposal } = require('../core/plugin-studio-generation');
    const valid = parseAndValidateProposal(JSON.stringify(candidate), '00000000-0000-4000-8000-000000000000', '1.0.0');
    assert.deepEqual(runMath(valid), { passed: true, casesPassed: 3, casesTotal: 3 });
    const wrongCandidate = structuredClone(candidate);
    wrongCandidate.definition.outputs.fahrenheit.right.value = 31;
    const wrong = parseAndValidateProposal(JSON.stringify(wrongCandidate), '00000000-0000-4000-8000-000000000000', '1.0.0');
    assert.equal(runMath(wrong).passed, false);
});

test('qualification passes the actual proposal schema and strictly validates a streamed proposal', async () => {
    let seen;
    const result = await qualifyMode({ provider: { id: 'llama', adapter: 'llama.cpp', capabilities: {} }, mode: 'json_schema',
        specification: 'spec', signal: AbortSignal.timeout(1000), providers: { chat: async (provider, input, options) => {
            seen = { provider, input, options }; return sse(candidate);
        } } });
    assert.equal(seen.options.structuredOutput.mode, 'json_schema');
    assert.ok(seen.options.structuredOutput.schema.properties.manifest);
    assert.equal(seen.input.max_tokens, 1024);
    assert.equal(result.structuralValidation, 'pass');
    assert.equal(result.math.passed, true);
});

test('malformed generated JSON is not repaired or extracted from prose', async () => {
    await assert.rejects(qualifyMode({ provider: { id: 'llama', adapter: 'llama.cpp', capabilities: {} }, mode: 'json_object',
        specification: 'spec', signal: AbortSignal.timeout(1000), providers: { chat: async () => sse('Here is JSON: {}') } }),
    error => error.code === 'STUDIO_PROPOSAL_INVALID_JSON');
});

test('native-format rejection exposes only HTTP status for safe mode fallback decisions', async () => {
    const adapter = createAdapter({ fetchImpl: async () => new Response('private upstream body', { status: 400 }), secret: async () => null });
    const connection = { id: 'local', adapter: 'ollama', endpoint: 'http://127.0.0.1:11434', model: 'fixture',
        parameters: ['max_tokens'], capabilities: { streaming: true, structuredOutput: 'json_schema' } };
    await assert.rejects(adapter.chat(connection, { messages: [{ role: 'user', content: 'synthetic' }], max_tokens: 8 },
        { structuredOutput: { mode: 'json_schema', schema: { type: 'object' } } }), error => {
        assert.equal(error.code, 'PROVIDER_STRUCTURED_OUTPUT_UNAVAILABLE');
        assert.equal(error.httpStatus, 400);
        assert.doesNotMatch(JSON.stringify(error), /private upstream body/);
        return true;
    });
});

test('target qualification tests JSON object after schema rejection without persisting a declaration', async () => {
    const model = { id: 'qwen:latest', name: 'Qwen', enabled: true, chat: true,
        parameters: ['max_tokens'], defaults: {}, capabilities: { structuredOutput: 'unsupported' } };
    const config = { revision: 3, connections: [{ id: 'llama', name: 'Local', adapter: 'llama.cpp', endpoint: 'http://127.0.0.1:8080',
        enabled: true, model: model.id, backendModelIdentity: 'C:\\models\\qwen.gguf', credentialRef: null,
        parameters: ['max_tokens'], capabilities: { streaming: true, models: true }, contextLimit: null, models: [model] }] };
    let calls = 0;
    const adapter = {
        models: async () => [{ id: config.connections[0].backendModelIdentity }],
        chat: async (_provider, _input, options) => {
            calls++;
            if (options.structuredOutput.mode === 'json_schema') {
                const error = Error('redacted'); error.code = 'PROVIDER_STRUCTURED_OUTPUT_UNAVAILABLE'; error.httpStatus = 400; throw error;
            }
            return sse(candidate);
        }
    };
    const result = await qualifyTarget(config, { providerId: 'llama', model: model.id, adapter: 'llama.cpp', requireBackendIdentity: true }, 'spec', adapter);
    assert.equal(result.discovery, 'pass');
    assert.equal(result.verifiedModelIdentity, 'qwen');
    assert.equal(result.configuredStructuredOutput, 'unsupported');
    assert.equal(result.structuredOutput, 'json_object');
    assert.equal(result.structuralValidation, 'pass');
    assert.equal(result.mathematicalCorrectness, 'pass');
    assert.equal(result.cancellation.status, 'pass');
    assert.equal(result.configuredModelEntryCount, 1);
    assert.equal(result.eligibleModelEntryCount, 1);
    assert.equal(calls, 3);
    assert.doesNotMatch(JSON.stringify(result), /C:\\\\models/);
});

test('provider filter accepts only a configured qualification target', () => {
    assert.equal(parseProviderFilter(['--provider', 'mac-mini-ollama']), 'mac-mini-ollama');
    assert.equal(parseProviderFilter([]), null);
    assert.throws(() => parseProviderFilter(['--provider', 'unknown']), error => error.code === 'INVALID_PROVIDER_FILTER');
});

test('missing, ineligible, and ambiguous configured model entries are distinguished and fail before inference', async () => {
    const model = { id: 'devstral-small-2:24b', enabled: false, chat: false };
    const provider = { id: 'mac-mini-ollama', name: 'Ollama', adapter: 'ollama', endpoint: 'http://127.0.0.1:11434',
        model: 'other', enabled: true, credentialRef: null, parameters: ['max_tokens'], capabilities: { streaming: true, models: true },
        models: [model] };
    const base = { revision: 1, connections: [provider] };
    let inferenceCalls = 0;
    const adapter = { models: async () => { throw Error('should not discover'); }, chat: async () => { inferenceCalls++; } };
    const target = { providerId: 'mac-mini-ollama', model: 'devstral-small-2:24b', adapter: 'ollama' };
    const ineligible = await qualifyTarget(base, target, 'spec', adapter);
    assert.equal(ineligible.failure.code, 'TARGET_MODEL_NOT_ELIGIBLE');
    assert.equal(ineligible.configuredModelEntryCount, 1);
    assert.equal(ineligible.eligibleModelEntryCount, 0);
    const missing = await qualifyTarget({ revision: 1, connections: [{ ...provider, models: [] }] }, target, 'spec', adapter);
    assert.equal(missing.failure.code, 'TARGET_MODEL_NOT_CONFIGURED');
    const duplicate = await qualifyTarget({ revision: 1, connections: [{ ...provider, models: [model, { ...model, enabled: true, chat: true }] }] }, target, 'spec', adapter);
    assert.equal(duplicate.failure.code, 'TARGET_MODEL_ID_AMBIGUOUS');
    assert.equal(inferenceCalls, 0);
});
