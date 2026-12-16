'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const registry = require('../core/plugin-registry');

const pluginId = '00000000-0000-4000-8000-000000000001';
function manifest(extra = {}) {
    return { manifestVersion: 1, pluginId, version: '1.0.0', apiVersion: '1', name: 'Temperature Helper',
        description: 'Converts a temperature.', entryPoint: 'temperature/v1', runtime: { kind: 'declarative' },
        inputSchema: { type: 'object', additionalProperties: false, properties: {
            temperature: { type: 'number', minimum: -100, maximum: 200 }, unit: { type: 'string', maxLength: 8 }, enabled: { type: 'boolean' }
        }, required: ['temperature', 'unit'] },
        outputSchema: { type: 'object', additionalProperties: false, properties: { celsius: { type: 'number' }, ok: { type: 'boolean' } }, required: ['celsius', 'ok'] },
        permissions: { network: [], filesystem: [], database: [] }, ...extra };
}
function definition(ui) {
    return { definitionVersion: 1, outputs: {
        celsius: { op: 'input', field: 'temperature' }, ok: { op: 'input', field: 'enabled' }
    }, ...(ui ? { ui } : {}) };
}
function validUi() {
    return { uiVersion: 1, layout: 'vertical', submitMode: 'manual',
        inputs: [
            { field: 'temperature', label: 'Temperature', component: 'slider', size: 'wide' },
            { field: 'unit', label: 'Unit', component: 'dropdown', options: [{ label: 'Celsius', value: 'C' }, { label: 'Fahrenheit', value: 'F' }] },
            { field: 'enabled', label: 'Enabled', component: 'checkbox' }
        ], outputs: [{ field: 'celsius', label: 'Celsius', component: 'metric' }, { field: 'ok', label: 'Valid', component: 'text' }] };
}

test('legacy manifests remain valid and are not assigned an interaction classification', () => {
    const result = registry.validateVersionProposal({ manifest: manifest(), definition: definition(), expectedPluginId: pluginId });
    assert.equal(Object.hasOwn(result.manifest, 'interaction'), false);
});

test('interactive, tool, and hybrid classifications are accepted independently of declarative runtime', () => {
    for (const interaction of ['interactive', 'tool', 'hybrid']) {
        const result = registry.validateVersionProposal({ manifest: manifest({ interaction }), definition: definition(), expectedPluginId: pluginId });
        assert.equal(result.manifest.interaction, interaction);
    }
});

test('valid optional UI binds declared input and output fields and hashes with the definition', () => {
    const result = registry.validateVersionProposal({ manifest: manifest({ interaction: 'hybrid' }), definition: definition(validUi()), expectedPluginId: pluginId });
    assert.deepEqual(result.definition.ui, validUi());
    assert.match(result.definitionHash, /^[a-f0-9]{64}$/);
    const altered = structuredClone(validUi()); altered.layout = 'horizontal';
    const changed = registry.validateVersionProposal({ manifest: manifest({ interaction: 'hybrid' }), definition: definition(altered), expectedPluginId: pluginId });
    assert.notEqual(changed.definitionHash, result.definitionHash);
});

test('Temperature Converter Pro Hybrid fixture matches native schema shape and authoritative validation', () => {
    const { proposalOutputSchemaFor } = require('../core/plugin-studio-output-schema');
    const proposal = { manifest: manifest({ interaction: 'hybrid', name: 'Temperature Converter Pro',
        inputSchema: { type: 'object', additionalProperties: false, properties: { celsius: { type: 'number', minimum: -273.15 } }, required: ['celsius'] },
        outputSchema: { type: 'object', additionalProperties: false, properties: { fahrenheit: { type: 'number' }, kelvin: { type: 'number' } }, required: ['fahrenheit', 'kelvin'] } }),
    definition: { definitionVersion: 1, outputs: {
        fahrenheit: { op: 'add', left: { op: 'multiply', left: { op: 'input', field: 'celsius' }, right: { op: 'divide', left: { op: 'number', value: 9 }, right: { op: 'number', value: 5 } } }, right: { op: 'number', value: 32 } },
        kelvin: { op: 'add', left: { op: 'input', field: 'celsius' }, right: { op: 'number', value: 273.15 } }
    }, ui: { uiVersion: 1, layout: 'vertical', submitMode: 'manual',
        inputs: [{ field: 'celsius', label: 'Celsius', component: 'number' }],
        outputs: [{ field: 'fahrenheit', label: 'Fahrenheit', component: 'metric' }, { field: 'kelvin', label: 'Kelvin', component: 'metric' }] } } };
    const schema = proposalOutputSchemaFor('hybrid');
    assert.deepEqual(schema.properties.manifest.properties.interaction, { const: 'hybrid' });
    assert.deepEqual(schema.properties.definition.properties.ui.properties.layout.enum, ['vertical', 'horizontal']);
    assert.deepEqual(schema.properties.definition.properties.ui.properties.submitMode.enum, ['manual', 'on_input_change']);
    assert.ok(schema.properties.definition.properties.ui.properties.inputs.items.anyOf.some(branch =>
        branch.properties.component.const === 'number' && branch.properties.field.pattern));
    assert.equal(schema.properties.definition.properties.ui.properties.outputs.items.properties.component.enum.includes('metric'), true);
    const validated = registry.validateVersionProposal({ manifest: { manifestVersion: 1, pluginId, version: '1.0.0', apiVersion: '1',
        ...proposal.manifest }, definition: proposal.definition, expectedPluginId: pluginId });
    assert.equal(validated.manifest.interaction, 'hybrid');
    assert.equal(validated.validation.nodeCount, 10);
});

test('tool classifications reject UI metadata while interactive and hybrid may omit it', () => {
    assert.throws(() => registry.validateVersionProposal({ manifest: manifest({ interaction: 'tool' }), definition: definition(validUi()), expectedPluginId: pluginId }),
        error => error.code === 'PLUGIN_INVALID_UI_CONTRACT');
    for (const interaction of ['interactive', 'hybrid']) assert.doesNotThrow(() => registry.validateVersionProposal({
        manifest: manifest({ interaction }), definition: definition(), expectedPluginId: pluginId }));
});

test('unknown UI properties, undeclared fields, mismatched controls and executable markup are rejected', () => {
    const invalid = [
        { ...validUi(), html: '<b>no</b>' },
        { ...validUi(), inputs: [{ field: 'missing', label: 'Missing', component: 'text' }] },
        { ...validUi(), inputs: [{ field: 'unit', label: 'Unit', component: 'dropdown' }] },
        { ...validUi(), inputs: [{ field: 'unit', label: 'Unit', component: 'text', options: [{ label: 'C', value: 'C' }] }] },
        { ...validUi(), inputs: [{ field: 'temperature', label: 'Temperature', component: 'checkbox' }] },
        { ...validUi(), inputs: [{ field: 'unit', label: '<script>', component: 'text' }] },
        { ...validUi(), submitMode: 'javascript' },
        { ...validUi(), inputs: [{ field: 'unit', label: 'Unit', component: 'dropdown', options: [{ label: 'Number', value: 1 }] }] }
    ];
    for (const ui of invalid) assert.throws(() => registry.validateVersionProposal({ manifest: manifest({ interaction: 'interactive' }),
        definition: definition(ui), expectedPluginId: pluginId }), error => error.code === 'PLUGIN_INVALID_UI_CONTRACT');
    const duplicate = validUi(); duplicate.inputs = [
        { field: 'temperature', label: 'Temperature', component: 'number' },
        { field: 'temperature', label: 'Temperature again', component: 'number' }
    ];
    assert.throws(() => registry.validateVersionProposal({ manifest: manifest({ interaction: 'interactive' }),
        definition: definition(duplicate), expectedPluginId: pluginId }), error => error.validationDiagnostic?.propertyPath === 'definition.ui.inputs[1].field');
    assert.throws(() => registry.validateVersionProposal({ manifest: manifest({ interaction: 'interactive' }),
        definition: definition({ ...validUi(), inputs: [{ field: 'unit', label: 'Line\nBreak', component: 'text' }] }),
        expectedPluginId: pluginId }), error => error.validationDiagnostic?.propertyPath === 'definition.ui.inputs[0].label');
    const noRange = manifest({ interaction: 'interactive' }); delete noRange.inputSchema.properties.temperature.minimum;
    delete noRange.inputSchema.properties.temperature.maximum;
    assert.throws(() => registry.validateVersionProposal({ manifest: noRange,
        definition: definition({ ...validUi(), inputs: [{ field: 'temperature', label: 'Temperature', component: 'slider' }] }),
        expectedPluginId: pluginId }), error => error.code === 'PLUGIN_INVALID_UI_CONTRACT');
});

test('request schemas pin each interaction, omit tool UI, and are independent across concurrent requests', async () => {
    const { proposalOutputSchemaFor } = require('../core/plugin-studio-output-schema');
    const [hybrid, interactive, tool] = await Promise.all(['hybrid', 'interactive', 'tool'].map(value => Promise.resolve(proposalOutputSchemaFor(value))));
    assert.deepEqual(hybrid.properties.manifest.properties.interaction, { const: 'hybrid' });
    assert.deepEqual(interactive.properties.manifest.properties.interaction, { const: 'interactive' });
    assert.deepEqual(tool.properties.manifest.properties.interaction, { const: 'tool' });
    assert.equal(Object.hasOwn(hybrid.properties.definition.properties, 'ui'), true);
    assert.equal(Object.hasOwn(interactive.properties.definition.properties, 'ui'), true);
    assert.equal(Object.hasOwn(tool.properties.definition.properties, 'ui'), false);
    hybrid.properties.definition.properties.outputs.maxProperties = 1;
    assert.equal(interactive.properties.definition.properties.outputs.maxProperties, 64);
    assert.equal(proposalOutputSchemaFor('hybrid').properties.definition.properties.outputs.maxProperties, 64);
});

test('native UI schema applies structural control branches and backend retains dynamic binding checks', () => {
    const { proposalOutputSchemaFor } = require('../core/plugin-studio-output-schema');
    const schema = proposalOutputSchemaFor('hybrid');
    const uiInput = schema.properties.definition.properties.ui.properties.inputs.items.anyOf;
    const dropdown = uiInput.find(item => item.properties.component.const === 'dropdown');
    assert.ok(dropdown.required.includes('options'));
    assert.equal(dropdown.additionalProperties, false);
    assert.match(dropdown.properties.label.pattern, /\^/);
    assert.ok(uiInput.filter(item => item.properties.component.const !== 'dropdown').every(item => !Object.hasOwn(item.properties, 'options')));
    assert.deepEqual(schema.properties.definition.properties.ui.properties.inputs.maxItems, 32);
});

test('base proposal schema remains immutable and requires explicit interaction in newly generated manifests', () => {
    const { PROPOSAL_OUTPUT_SCHEMA } = require('../core/plugin-studio-output-schema');
    assert.deepEqual(PROPOSAL_OUTPUT_SCHEMA.properties.manifest.required.includes('interaction'), true);
    assert.equal(PROPOSAL_OUTPUT_SCHEMA.properties.definition.properties.ui.properties.submitMode.enum.includes('on_input_change'), true);
    assert.equal(PROPOSAL_OUTPUT_SCHEMA.properties.definition.additionalProperties, false);
});

test('Studio presents classification and Draft-only interface metadata without adding a renderer or invocation path', () => {
    const fs = require('node:fs');
    const html = fs.readFileSync('public/index.html', 'utf8');
    const app = fs.readFileSync('public/app.js', 'utf8');
    assert.match(html, /data-studio-implementation-tab="interface"/);
    assert.match(html, /id="pluginStudioUiEditor"/);
    assert.match(html, /id="pluginStudioGenerationInteraction"/);
    assert.match(app, /pluginStudioUiSave\.hidden = immutable/);
    assert.match(app, /Interaction classification: \$\{proposal\.manifest\.interaction\}/);
    assert.match(app, /Interaction: \$\{current\?\.interaction \|\| 'Legacy \/ unspecified'\}/);
    assert.doesNotMatch(app, /eval\(|new Function\(|pluginStudioUiEditor.*innerHTML/);
});
