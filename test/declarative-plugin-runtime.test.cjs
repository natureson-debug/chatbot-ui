'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const runtime = require('../core/declarative-plugin-runtime');
const registry = require('../core/plugin-registry');
const { DatabaseSync } = require('node:sqlite');
const schema = require('../core/database-schema');
const chats = require('../core/chat-model-selection');
const fs = require('node:fs');
const path = require('node:path');

const n = value => ({ op: 'number', value });
const input = field => ({ op: 'input', field });
const binary = (op, left, right) => ({ op, left, right });
const call = (op, ...args) => ({ op, args });
const prop = (type, extra = {}) => ({ type, ...extra });
const objectSchema = (properties, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, properties, required });
function loadFixture(name) {
    const root = path.join(__dirname, 'fixtures', 'plugins', name);
    return { manifest: JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')),
        definition: JSON.parse(fs.readFileSync(path.join(root, 'definition.json'), 'utf8')) };
}
const gpuFixture = loadFixture('gpu-memory-calculator'), networkFixture = loadFixture('network-transfer-calculator');
const gpuInput = gpuFixture.manifest.inputSchema, gpuOutput = gpuFixture.manifest.outputSchema, gpuDefinition = gpuFixture.definition;
const networkInput = networkFixture.manifest.inputSchema, networkOutput = networkFixture.manifest.outputSchema, networkDefinition = networkFixture.definition;

function run(definition, inputValue, inputSchema, outputSchema) {
    return runtime.executeDefinition({ definition, expectedDefinitionHash: registry.canonical(definition) &&
        require('node:crypto').createHash('sha256').update(registry.canonical(definition)).digest('hex'),
        input: inputValue, inputSchema, outputSchema }).output;
}

test('independent GPU-memory and transfer-time fixtures calculate through shared definitions', () => {
    const gpu = run(gpuDefinition, { parameterCount: 30000000000, bitsPerParameter: 4, overheadPercent: 8,
        kvCacheGiB: 10, workspaceGiB: 2, gpuCount: 2, usableVramGiBPerGpu: 16 }, gpuInput, gpuOutput);
    assert.ok(Math.abs(gpu.estimatedWeightsGiB - 13.9698386) < 0.0001);
    assert.ok(Math.abs(gpu.estimatedTotalGiB - 27.0874257) < 0.0002);
    assert.ok(Math.abs(gpu.estimatedPerGpuGiB - 13.5437129) < 0.0002);

    const network = run(networkDefinition, { dataGiB: 10, bandwidthMbps: 1000, overheadPercent: 12 }, networkInput, networkOutput);
    assert.ok(Math.abs(network.transferSeconds - 96.2072674) < 0.0001);
    assert.equal(network.transferMinutes, 1.6); assert.equal(network.estimate, 'one minute or more');
    assert.deepEqual(run(networkDefinition, { dataGiB: 10, bandwidthMbps: 1000, overheadPercent: 12 }, networkInput, networkOutput), network);
});

test('literal, arithmetic, min/max, abs/round, numeric comparisons and Boolean operations work', () => {
    const inSchema = objectSchema({ a: prop('number'), b: prop('number'), allow: prop('boolean'), block: prop('boolean') });
    const outSchema = objectSchema({ value: prop('number'), accepted: prop('boolean') });
    const definition = { definitionVersion: 1, outputs: {
        value: { op: 'round', precision: 2, value: { op: 'abs', value: binary('subtract', input('a'), input('b')) } },
        accepted: call('and', call('or', input('allow'), { op: 'not', value: input('block') }),
            binary('gte', call('max', input('a'), input('b'), n(-5)), n(0)))
    } };
    assert.deepEqual(run(definition, { a: -2.346, b: 1, allow: false, block: true }, inSchema, outSchema), { value: 3.35, accepted: false });
});

test('input and output schemas are enforced, including limits and unknown properties', () => {
    assert.throws(() => run(gpuDefinition, { parameterCount: 1 }, gpuInput, gpuOutput), { code: 'PLUGIN_INPUT_SCHEMA_INVALID' });
    assert.throws(() => run(gpuDefinition, { parameterCount: 1, bitsPerParameter: 4, overheadPercent: 0,
        kvCacheGiB: 0, workspaceGiB: 0, gpuCount: 1, usableVramGiBPerGpu: 1, extra: true }, gpuInput, gpuOutput),
    { code: 'PLUGIN_INPUT_SCHEMA_INVALID' });
    const schemaOut = objectSchema({ amount: prop('number', { maximum: 10 }) });
    const definition = { definitionVersion: 1, outputs: { amount: n(11) } };
    assert.throws(() => run(definition, {}, objectSchema({}), schemaOut), { code: 'PLUGIN_OUTPUT_SCHEMA_INVALID' });
});

test('invalid operation, unexpected AST properties, division by zero and type errors fail closed', () => {
    const inSchema = objectSchema({ a: prop('number') }), outSchema = objectSchema({ value: prop('number') });
    const execute = expression => run({ definitionVersion: 1, outputs: { value: expression } }, { a: 1 }, inSchema, outSchema);
    assert.throws(() => execute({ op: 'eval', source: '1+1' }), { code: 'PLUGIN_UNKNOWN_OPERATION' });
    assert.throws(() => execute({ op: 'add', left: input('a'), right: n(1), extra: true }), { code: 'PLUGIN_INVALID_EXPRESSION' });
    assert.throws(() => execute(binary('divide', input('a'), n(0))), { code: 'PLUGIN_DIVISION_BY_ZERO' });
    assert.throws(() => execute(binary('add', { op: 'boolean', value: true }, n(1))), { code: 'PLUGIN_INVALID_EXPRESSION' });
});

test('expression depth, node count, evaluation steps, oversized input/output and prototype keys are bounded', () => {
    const inSchema = objectSchema({ a: prop('number') }), outSchema = objectSchema({ value: prop('number') });
    let deep = input('a'); for (let i = 0; i < runtime.LIMITS.maxDepth + 2; i++) deep = binary('add', deep, n(1));
    assert.throws(() => runtime.validateDefinition({ definition: { definitionVersion: 1, outputs: { value: deep } }, inputSchema: inSchema, outputSchema: outSchema }),
        { code: 'PLUGIN_EXPRESSION_DEPTH_EXCEEDED' });
    function balanced(leaves) {
        if (leaves === 1) return n(1);
        const left = Math.floor(leaves / 2); return binary('add', balanced(left), balanced(leaves - left));
    }
    assert.throws(() => runtime.validateDefinition({ definition: { definitionVersion: 1, outputs: { value: balanced(600) } }, inputSchema: inSchema, outputSchema: outSchema }),
        { code: 'PLUGIN_EXPRESSION_TOO_COMPLEX' });
    assert.throws(() => run({ definitionVersion: 1, outputs: { value: balanced(300) } }, { a: 1 }, inSchema, outSchema),
        { code: 'PLUGIN_EVALUATION_LIMIT_EXCEEDED' });

    const fields = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`s${i}`, prop('string', { maxLength: 4096 })]));
    const largeInSchema = objectSchema(fields);
    const largeInput = Object.fromEntries(Object.keys(fields).map(key => [key, 'x'.repeat(4096)]));
    assert.throws(() => run({ definitionVersion: 1, outputs: { } }, largeInput, largeInSchema, objectSchema({})), { code: 'PLUGIN_INPUT_TOO_LARGE' });
    const largeOutSchema = objectSchema(Object.fromEntries(Object.keys(fields).map(key => [key, prop('string', { maxLength: 4096 })])));
    const largeOutput = { definitionVersion: 1, outputs: Object.fromEntries(Object.keys(fields).map(key => [key, { op: 'string', value: 'x'.repeat(4096) }])) };
    assert.throws(() => run(largeOutput, {}, objectSchema({}), largeOutSchema), { code: 'PLUGIN_OUTPUT_TOO_LARGE' });
    const polluted = JSON.parse('{"__proto__":{"admin":true}}');
    assert.throws(() => run({ definitionVersion: 1, outputs: {} }, polluted, objectSchema({}), objectSchema({})), { code: 'PLUGIN_UNSAFE_PROPERTY' });
    const unsafeOutput = { definitionVersion: 1, outputs: { constructor: n(1) } };
    assert.throws(() => runtime.validateDefinition({ definition: unsafeOutput, inputSchema: objectSchema({}), outputSchema: objectSchema({}) }),
        { code: 'PLUGIN_UNSAFE_PROPERTY' });
});

test('hash verification rejects modified definitions before execution', () => {
    assert.throws(() => runtime.executeDefinition({ definition: gpuDefinition, expectedDefinitionHash: '0'.repeat(64),
        input: {}, inputSchema: gpuInput, outputSchema: gpuOutput }), { code: 'PLUGIN_DEFINITION_HASH_MISMATCH' });
});

test('registry validates declarative versions before Testing and never executes reserved executable runtime', t => {
    const db = new DatabaseSync(':memory:'); schema.initializeSchema(db);
    db.exec("INSERT INTO users VALUES('u','u','synthetic',0)");
    chats.insertChat(db, 'studio', 'Studio', 'u', null, 'plugin-studio');
    const plugin = registry.createPlugin({ db, ownerId: 'u', name: 'Fixture', developmentChatId: 'studio' });
    const manifest = { ...gpuFixture.manifest, pluginId: plugin.pluginId };
    const registered = registry.createVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, manifest, definition: gpuDefinition });
    registry.transitionVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '1.0.0', nextState: 'Testing' });
    const sample = { parameterCount: 30000000000, bitsPerParameter: 4, overheadPercent: 8, kvCacheGiB: 10,
        workspaceGiB: 2, gpuCount: 2, usableVramGiBPerGpu: 16 };
    assert.throws(() => registry.executeRegisteredVersion({ db, ownerId: 'u', pluginId: plugin.pluginId,
        version: '1.0.0', purpose: 'invoke', input: sample }), { code: 'PLUGIN_VERSION_NOT_EXECUTABLE' });
    const output = registry.executeRegisteredVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '1.0.0', purpose: 'test', input: sample });
    assert.ok(Math.abs(output.output.estimatedPerGpuGiB - 13.5437129) < 0.0002);
    registry.transitionVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '1.0.0', nextState: 'Approved',
        testEvidence: { passed: true, testRunId: 'fixture-test', manifestHash: registered.manifestHash, definitionHash: registered.definitionHash } });
    registry.transitionVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '1.0.0', nextState: 'Active' });
    assert.equal(registry.executeRegisteredVersion({ db, ownerId: 'u', pluginId: plugin.pluginId, version: '1.0.0', input: sample }).output.estimatedPerGpuGiB,
        output.output.estimatedPerGpuGiB);
    db.close();

    const other = new DatabaseSync(':memory:'); schema.initializeSchema(other); other.exec("INSERT INTO users VALUES('u','u','synthetic',0)");
    chats.insertChat(other, 'studio', 'Studio', 'u', null, 'plugin-studio');
    const exePlugin = registry.createPlugin({ db: other, ownerId: 'u', name: 'Reserved', developmentChatId: 'studio' });
    const exeManifest = { ...manifest, pluginId: exePlugin.pluginId, version: '1.0.0', runtime: { kind: 'isolated-executable' } };
    registry.createVersion({ db: other, ownerId: 'u', pluginId: exePlugin.pluginId, manifest: exeManifest, definition: { artifact: 'not executed' } });
    assert.throws(() => registry.transitionVersion({ db: other, ownerId: 'u', pluginId: exePlugin.pluginId,
        version: '1.0.0', nextState: 'Testing' }), { code: 'PLUGIN_RUNTIME_NOT_SUPPORTED' });
    assert.throws(() => registry.executeRegisteredVersion({ db: other, ownerId: 'u', pluginId: exePlugin.pluginId,
        version: '1.0.0', purpose: 'test', input: {} }), { code: 'PLUGIN_RUNTIME_NOT_SUPPORTED' });
    other.close();
});
