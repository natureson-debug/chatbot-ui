'use strict';

const ref = name => ({ $ref: `#/definitions/${name}` });
const exactObject = (required, properties) => ({ type: 'object', additionalProperties: false, required, properties });
const op = (required, names, properties) => exactObject(['op', ...required], { op: { enum: names }, ...properties });
const expression = ref('expression');
const safeKey = '^(?!(?:__proto__|prototype|constructor)$).{1,128}$';

const objectSchema = exactObject(['type', 'additionalProperties', 'properties', 'required'], {
    type: { const: 'object' }, additionalProperties: { const: false },
    properties: { type: 'object', maxProperties: 64, propertyNames: { pattern: safeKey }, additionalProperties: ref('valueSchema') },
    required: { type: 'array', maxItems: 64, uniqueItems: true, items: { type: 'string', pattern: safeKey } }
});

// This schema constrains provider decoding. The existing registry/runtime
// validators remain authoritative for cross-field and inferred-type rules.
const schemaValue = { anyOf: [
    ref('objectSchema'),
    exactObject(['type'], { type: { enum: ['number', 'integer'] }, minimum: { type: 'number' }, maximum: { type: 'number' } }),
    exactObject(['type'], { type: { const: 'boolean' } }),
    exactObject(['type'], { type: { const: 'string' }, maxLength: { type: 'integer', minimum: 0, maximum: 4096 } }),
    exactObject(['type', 'items', 'maxItems'], { type: { const: 'array' }, items: ref('valueSchema'), maxItems: { type: 'integer', minimum: 0, maximum: 128 } })
] };

const expressionSchema = { anyOf: [
    exactObject(['op', 'value'], { op: { const: 'number' }, value: { type: 'number' } }),
    exactObject(['op', 'value'], { op: { const: 'boolean' }, value: { type: 'boolean' } }),
    exactObject(['op', 'value'], { op: { const: 'string' }, value: { type: 'string', maxLength: 4096 } }),
    exactObject(['op', 'field'], { op: { const: 'input' }, field: { type: 'string', pattern: safeKey } }),
    op(['left', 'right'], ['add', 'subtract', 'multiply', 'divide'], { left: expression, right: expression }),
    op(['left', 'right'], ['lt', 'lte', 'gt', 'gte', 'eq', 'neq'], { left: expression, right: expression }),
    op(['args'], ['min', 'max', 'and', 'or'], { args: { type: 'array', minItems: 2, maxItems: 16, items: expression } }),
    op(['value'], ['abs', 'not'], { value: expression }),
    op(['value', 'precision'], ['round'], { value: expression, precision: { type: 'integer', minimum: 0, maximum: 10 } }),
    op(['condition', 'then', 'else'], ['if'], { condition: expression, then: expression, else: expression }),
    op(['properties'], ['object'], { properties: { type: 'object', maxProperties: 64, propertyNames: { pattern: safeKey }, additionalProperties: expression } }),
    op(['items'], ['array'], { items: { type: 'array', maxItems: 128, items: expression } })
] };

const uiField = { type: 'string', pattern: safeKey };
const uiLabel = { type: 'string', minLength: 1, maxLength: 80, pattern: '^[^<>\\r\\n]+$' };
const uiSize = { enum: ['compact', 'standard', 'wide'] };
const uiOptions = { type: 'array', minItems: 1, maxItems: 32, items: exactObject(['label', 'value'], {
    label: uiLabel, value: { type: ['string', 'number', 'boolean'] }
}) };
const uiInput = { anyOf: [
    exactObject(['field', 'label', 'component'], { field: uiField, label: uiLabel, component: { const: 'number' }, size: uiSize }),
    exactObject(['field', 'label', 'component'], { field: uiField, label: uiLabel, component: { const: 'text' }, size: uiSize }),
    exactObject(['field', 'label', 'component', 'options'], { field: uiField, label: uiLabel, component: { const: 'dropdown' }, size: uiSize, options: uiOptions }),
    exactObject(['field', 'label', 'component'], { field: uiField, label: uiLabel, component: { const: 'checkbox' }, size: uiSize }),
    exactObject(['field', 'label', 'component'], { field: uiField, label: uiLabel, component: { const: 'slider' }, size: uiSize })
] };
const uiOutput = exactObject(['field', 'label', 'component'], {
    field: uiField, label: uiLabel,
    component: { enum: ['text', 'metric'] }, size: { enum: ['compact', 'standard', 'wide'] }
});
const uiContract = exactObject(['uiVersion', 'layout', 'submitMode', 'inputs', 'outputs'], {
    uiVersion: { const: 1 }, layout: { enum: ['vertical', 'horizontal'] },
    submitMode: { enum: ['manual', 'on_input_change'] },
    inputs: { type: 'array', maxItems: 32, items: uiInput }, outputs: { type: 'array', maxItems: 32, items: uiOutput }
});

const PROPOSAL_OUTPUT_SCHEMA = Object.freeze({
    type: 'object', additionalProperties: false, required: ['manifest', 'definition'],
    properties: {
        manifest: exactObject(['name', 'description', 'entryPoint', 'runtime', 'inputSchema', 'outputSchema', 'permissions', 'interaction'], {
            name: { type: 'string', minLength: 1, maxLength: 80 },
            description: { type: 'string', maxLength: 500 },
            entryPoint: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$' },
            runtime: exactObject(['kind'], { kind: { const: 'declarative' } }),
            inputSchema: ref('objectSchema'), outputSchema: ref('objectSchema'),
            interaction: { enum: ['interactive', 'tool', 'hybrid'] },
            permissions: exactObject(['network', 'filesystem', 'database'], {
                network: { const: [] }, filesystem: { const: [] }, database: { const: [] }
            })
        }),
        definition: { type: 'object', additionalProperties: false, required: ['definitionVersion', 'outputs'], properties: {
            definitionVersion: { const: 1 },
            outputs: { type: 'object', maxProperties: 64, propertyNames: { pattern: safeKey }, additionalProperties: expression },
            ui: uiContract
        } }
    },
    definitions: { objectSchema, valueSchema: schemaValue, expression: expressionSchema }
});

function proposalOutputSchemaFor(interaction) {
    if (!['interactive', 'tool', 'hybrid'].includes(interaction)) throw new TypeError('Supported interaction classification required');
    const schema = structuredClone(PROPOSAL_OUTPUT_SCHEMA);
    schema.properties.manifest.properties.interaction = { const: interaction };
    if (interaction === 'tool') delete schema.properties.definition.properties.ui;
    return schema;
}

module.exports = { PROPOSAL_OUTPUT_SCHEMA, proposalOutputSchemaFor };
