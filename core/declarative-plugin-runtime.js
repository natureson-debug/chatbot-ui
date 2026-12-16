'use strict';

const { createHash } = require('node:crypto');

// These limits are application policy. Manifest-supplied limits are not read.
const LIMITS = Object.freeze({
    definitionBytes: 262144,
    inputBytes: 16384,
    outputBytes: 16384,
    maxDepth: 32,
    maxNodes: 1000,
    maxSteps: 512,
    maxStringLength: 4096,
    maxSchemaDepth: 8,
    maxArrayItems: 128,
    maxObjectProperties: 64
});

const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const BINARY_NUMERIC = new Set(['add', 'subtract', 'multiply', 'divide']);
const COMPARISONS = new Set(['lt', 'lte', 'gt', 'gte']);
const EQUALITY = new Set(['eq', 'neq']);

function fail(code) { const error = new Error(code); error.code = code; throw error; }
function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null); }
function exact(value, keys) { return isRecord(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)); }
function hash(value) { return createHash('sha256').update(value).digest('hex'); }
function canonical(value, state = { active: new WeakSet(), nodes: 0 }, depth = 0) {
    state.nodes++;
    if (state.nodes > LIMITS.maxNodes * 16 || depth > LIMITS.maxDepth + 8) fail('PLUGIN_DEFINITION_TOO_LARGE');
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
    if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
    if (!Array.isArray(value) && !isRecord(value)) fail('PLUGIN_INVALID_DEFINITION');
    if (state.active.has(value)) fail('PLUGIN_INVALID_DEFINITION');
    state.active.add(value);
    let result;
    if (Array.isArray(value)) {
        if (value.length > LIMITS.maxArrayItems) fail('PLUGIN_INVALID_DEFINITION');
        result = `[${value.map(item => canonical(item, state, depth + 1)).join(',')}]`;
    } else {
        const keys = Object.keys(value);
        if (keys.length > LIMITS.maxObjectProperties || keys.some(key => UNSAFE_KEYS.has(key))) fail('PLUGIN_UNSAFE_PROPERTY');
        result = `{${keys.sort().map(key => `${JSON.stringify(key)}:${canonical(value[key], state, depth + 1)}`).join(',')}}`;
    }
    state.active.delete(value);
    return result;
}

function validateJsonValue(value, depth = 0) {
    if (depth > LIMITS.maxDepth) fail('PLUGIN_VALUE_TOO_DEEP');
    if (value === null || typeof value === 'boolean') return;
    if (typeof value === 'number') { if (!Number.isFinite(value)) fail('PLUGIN_INVALID_INPUT'); return; }
    if (typeof value === 'string') { if (value.length > LIMITS.maxStringLength) fail('PLUGIN_INPUT_TOO_LARGE'); return; }
    if (Array.isArray(value)) {
        if (value.length > LIMITS.maxArrayItems) fail('PLUGIN_INVALID_INPUT');
        for (const item of value) validateJsonValue(item, depth + 1);
        return;
    }
    if (!isRecord(value)) fail('PLUGIN_INVALID_INPUT');
    const keys = Object.keys(value);
    if (keys.length > LIMITS.maxObjectProperties) fail('PLUGIN_INVALID_INPUT');
    for (const key of keys) {
        if (UNSAFE_KEYS.has(key) || key.length > 128) fail('PLUGIN_UNSAFE_PROPERTY');
        validateJsonValue(value[key], depth + 1);
    }
}

function validateSchema(schema, depth = 0, counter = { nodes: 0 }) {
    counter.nodes++;
    if (depth > LIMITS.maxSchemaDepth || counter.nodes > 256 || !isRecord(schema) || typeof schema.type !== 'string') fail('PLUGIN_INVALID_SCHEMA');
    const keys = Object.keys(schema);
    if (keys.some(key => UNSAFE_KEYS.has(key))) fail('PLUGIN_UNSAFE_PROPERTY');
    if (schema.type === 'object') {
        if (!exact(schema, ['type', 'additionalProperties', 'properties', 'required']) || schema.additionalProperties !== false ||
            !isRecord(schema.properties) || Object.keys(schema.properties).length > LIMITS.maxObjectProperties || !Array.isArray(schema.required) ||
            schema.required.length > LIMITS.maxObjectProperties) fail('PLUGIN_INVALID_SCHEMA');
        for (const [key, child] of Object.entries(schema.properties)) {
            if (!key || key.length > 128 || UNSAFE_KEYS.has(key)) fail('PLUGIN_UNSAFE_PROPERTY');
            validateSchema(child, depth + 1, counter);
        }
        const names = Object.keys(schema.properties);
        if (new Set(schema.required).size !== schema.required.length || schema.required.some(key => typeof key !== 'string' || !names.includes(key))) fail('PLUGIN_INVALID_SCHEMA');
        return 'object';
    }
    if (schema.type === 'number' || schema.type === 'integer') {
        if (keys.some(key => !['type', 'minimum', 'maximum'].includes(key))) fail('PLUGIN_INVALID_SCHEMA');
        for (const key of ['minimum', 'maximum']) if (Object.hasOwn(schema, key) && !Number.isFinite(schema[key])) fail('PLUGIN_INVALID_SCHEMA');
        if (schema.minimum !== undefined && schema.maximum !== undefined && schema.minimum > schema.maximum) fail('PLUGIN_INVALID_SCHEMA');
        return schema.type;
    }
    if (schema.type === 'boolean') {
        if (!exact(schema, ['type'])) fail('PLUGIN_INVALID_SCHEMA');
        return 'boolean';
    }
    if (schema.type === 'string') {
        if (keys.some(key => !['type', 'maxLength'].includes(key)) ||
            (schema.maxLength !== undefined && (!Number.isSafeInteger(schema.maxLength) || schema.maxLength < 0 || schema.maxLength > LIMITS.maxStringLength))) fail('PLUGIN_INVALID_SCHEMA');
        return 'string';
    }
    if (schema.type === 'array') {
        if (!exact(schema, ['type', 'items', 'maxItems']) || !Number.isSafeInteger(schema.maxItems) ||
            schema.maxItems < 0 || schema.maxItems > LIMITS.maxArrayItems) fail('PLUGIN_INVALID_SCHEMA');
        validateSchema(schema.items, depth + 1, counter);
        return 'array';
    }
    fail('PLUGIN_INVALID_SCHEMA');
}

function validateAgainstSchema(value, schema, failureCode = 'PLUGIN_INPUT_SCHEMA_INVALID') {
    const type = schema.type;
    if (type === 'object') {
        if (!isRecord(value)) fail(failureCode);
        const keys = Object.keys(value);
        if (keys.length > LIMITS.maxObjectProperties || keys.some(key => UNSAFE_KEYS.has(key) || !Object.hasOwn(schema.properties, key))) fail(failureCode);
        if (schema.required.some(key => !Object.hasOwn(value, key))) fail(failureCode);
        for (const key of keys) validateAgainstSchema(value[key], schema.properties[key], failureCode);
        return;
    }
    if (type === 'number' || type === 'integer') {
        if (typeof value !== 'number' || !Number.isFinite(value) || (type === 'integer' && !Number.isSafeInteger(value)) ||
            schema.minimum !== undefined && value < schema.minimum || schema.maximum !== undefined && value > schema.maximum) fail(failureCode);
        return;
    }
    if (type === 'boolean') { if (typeof value !== 'boolean') fail(failureCode); return; }
    if (type === 'string') { if (typeof value !== 'string' || value.length > (schema.maxLength ?? LIMITS.maxStringLength)) fail(failureCode); return; }
    if (type === 'array') {
        if (!Array.isArray(value) || value.length > schema.maxItems) fail(failureCode);
        for (const item of value) validateAgainstSchema(item, schema.items, failureCode);
    }
}

function outputType(schema, key) { return schema.properties[key]?.type; }
function numeric(type) { return type === 'number' || type === 'integer'; }
function compatibleTypes(left, right) { return left === right || numeric(left) && numeric(right); }

function validateExpression(node, inputSchema, budget, depth = 1) {
    budget.nodes++;
    if (depth > LIMITS.maxDepth) fail('PLUGIN_EXPRESSION_DEPTH_EXCEEDED');
    if (budget.nodes > LIMITS.maxNodes) fail('PLUGIN_EXPRESSION_TOO_COMPLEX');
    if (!isRecord(node) || typeof node.op !== 'string') fail('PLUGIN_INVALID_EXPRESSION');
    for (const key of Object.keys(node)) if (UNSAFE_KEYS.has(key)) fail('PLUGIN_UNSAFE_PROPERTY');
    const child = value => validateExpression(value, inputSchema, budget, depth + 1);
    if (node.op === 'number') { if (!exact(node, ['op', 'value']) || typeof node.value !== 'number' || !Number.isFinite(node.value)) fail('PLUGIN_INVALID_EXPRESSION'); return 'number'; }
    if (node.op === 'boolean') { if (!exact(node, ['op', 'value']) || typeof node.value !== 'boolean') fail('PLUGIN_INVALID_EXPRESSION'); return 'boolean'; }
    if (node.op === 'string') { if (!exact(node, ['op', 'value']) || typeof node.value !== 'string' || node.value.length > LIMITS.maxStringLength) fail('PLUGIN_INVALID_EXPRESSION'); return 'string'; }
    if (node.op === 'input') {
        if (!exact(node, ['op', 'field']) || typeof node.field !== 'string' || UNSAFE_KEYS.has(node.field) || !Object.hasOwn(inputSchema.properties, node.field)) fail('PLUGIN_INVALID_EXPRESSION');
        return inputSchema.properties[node.field].type;
    }
    if (BINARY_NUMERIC.has(node.op)) {
        if (!exact(node, ['op', 'left', 'right']) || !numeric(child(node.left)) || !numeric(child(node.right))) fail('PLUGIN_INVALID_EXPRESSION');
        return 'number';
    }
    if (COMPARISONS.has(node.op)) {
        if (!exact(node, ['op', 'left', 'right']) || !numeric(child(node.left)) || !numeric(child(node.right))) fail('PLUGIN_INVALID_EXPRESSION');
        return 'boolean';
    }
    if (EQUALITY.has(node.op)) {
        if (!exact(node, ['op', 'left', 'right'])) fail('PLUGIN_INVALID_EXPRESSION');
        const left = child(node.left), right = child(node.right);
        if (!compatibleTypes(left, right) || left === 'object' || left === 'array') fail('PLUGIN_INVALID_EXPRESSION');
        return 'boolean';
    }
    if (node.op === 'min' || node.op === 'max' || node.op === 'and' || node.op === 'or') {
        if (!exact(node, ['op', 'args']) || !Array.isArray(node.args) || node.args.length < 2 || node.args.length > 16) fail('PLUGIN_INVALID_EXPRESSION');
        const expected = node.op === 'and' || node.op === 'or' ? 'boolean' : 'number';
        if (node.args.some(item => expected === 'number' ? !numeric(child(item)) : child(item) !== expected)) fail('PLUGIN_INVALID_EXPRESSION');
        return expected;
    }
    if (node.op === 'abs') { if (!exact(node, ['op', 'value']) || !numeric(child(node.value))) fail('PLUGIN_INVALID_EXPRESSION'); return 'number'; }
    if (node.op === 'round') {
        if (!exact(node, ['op', 'value', 'precision']) || !numeric(child(node.value)) || !Number.isSafeInteger(node.precision) || node.precision < 0 || node.precision > 10) fail('PLUGIN_INVALID_EXPRESSION');
        return 'number';
    }
    if (node.op === 'not') { if (!exact(node, ['op', 'value']) || child(node.value) !== 'boolean') fail('PLUGIN_INVALID_EXPRESSION'); return 'boolean'; }
    if (node.op === 'if') {
        if (!exact(node, ['op', 'condition', 'then', 'else']) || child(node.condition) !== 'boolean') fail('PLUGIN_INVALID_EXPRESSION');
        const thenType = child(node.then), elseType = child(node.else);
        if (!compatibleTypes(thenType, elseType)) fail('PLUGIN_INVALID_EXPRESSION');
        return numeric(thenType) && numeric(elseType) ? 'number' : thenType;
    }
    if (node.op === 'object') {
        if (!exact(node, ['op', 'properties']) || !isRecord(node.properties) || Object.keys(node.properties).length > LIMITS.maxObjectProperties) fail('PLUGIN_INVALID_EXPRESSION');
        for (const [key, value] of Object.entries(node.properties)) {
            if (!key || key.length > 128 || UNSAFE_KEYS.has(key)) fail('PLUGIN_UNSAFE_PROPERTY');
            child(value);
        }
        return 'object';
    }
    if (node.op === 'array') {
        if (!exact(node, ['op', 'items']) || !Array.isArray(node.items) || node.items.length > LIMITS.maxArrayItems) fail('PLUGIN_INVALID_EXPRESSION');
        for (const value of node.items) child(value);
        return 'array';
    }
    fail('PLUGIN_UNKNOWN_OPERATION');
}

function invalidUi(propertyPath, expectedConstraint) {
    const error = Object.assign(new Error('PLUGIN_INVALID_UI_CONTRACT'), { code: 'PLUGIN_INVALID_UI_CONTRACT',
        validationDiagnostic: { artifactSection: 'definition.ui', propertyPath, expectedConstraint } });
    throw error;
}

function validateUiContract(ui, interaction, inputSchema, outputSchema) {
    if (!isRecord(ui) || !exact(ui, ['uiVersion', 'layout', 'submitMode', 'inputs', 'outputs']) || ui.uiVersion !== 1 ||
        !['vertical', 'horizontal'].includes(ui.layout) || !['manual', 'on_input_change'].includes(ui.submitMode) ||
        !Array.isArray(ui.inputs) || ui.inputs.length > 32 || !Array.isArray(ui.outputs) || ui.outputs.length > 32 || interaction === 'tool') {
        invalidUi('definition.ui', 'Use uiVersion 1, a supported layout and submitMode, input/output arrays with at most 32 items each, and no extra properties; tool plugins cannot include UI.');
    }
    const validateItems = (items, direction, schema) => {
        const seen = new Set();
        const path = direction === 'input' ? 'definition.ui.inputs' : 'definition.ui.outputs';
        for (const [index, item] of items.entries()) {
            const itemPath = `${path}[${index}]`;
            const allowed = direction === 'input' ? ['field', 'label', 'component', 'size', 'options'] : ['field', 'label', 'component', 'size'];
            if (!isRecord(item)) invalidUi(itemPath, 'Each control or display must be an object.');
            if (Object.keys(item).some(key => !allowed.includes(key))) invalidUi(itemPath, 'Only the documented field, label, component, size, and input dropdown options are allowed.');
            if (!['field', 'label', 'component'].every(key => Object.hasOwn(item, key))) invalidUi(itemPath, 'Required properties are field, label, and component.');
            if (typeof item.field !== 'string' || !Object.hasOwn(schema.properties, item.field) || seen.has(item.field))
                invalidUi(`${itemPath}.field`, 'Bind to a declared field of the matching input or output schema; each binding must be unique within its list.');
            if (typeof item.label !== 'string' || !item.label.trim() || item.label.length > 80 || /[<>\r\n]/.test(item.label))
                invalidUi(`${itemPath}.label`, 'Use 1–80 non-empty characters without angle brackets or line breaks.');
            if (item.size !== undefined && !['compact', 'standard', 'wide'].includes(item.size))
                invalidUi(`${itemPath}.size`, 'Size must be compact, standard, or wide.');
            seen.add(item.field);
            const type = schema.properties[item.field].type;
            if (direction === 'input') {
                const valid = type === 'number' || type === 'integer'
                    ? ['number', 'slider'].includes(item.component)
                    : type === 'string' ? ['text', 'dropdown'].includes(item.component)
                        : type === 'boolean' ? ['checkbox', 'dropdown'].includes(item.component) : false;
                if (!valid) invalidUi(`${itemPath}.component`, 'Choose a component compatible with the declared input field type.');
                if (item.component === 'slider' && (!Number.isFinite(schema.properties[item.field].minimum) || !Number.isFinite(schema.properties[item.field].maximum) || schema.properties[item.field].minimum >= schema.properties[item.field].maximum))
                    invalidUi(`${itemPath}.component`, 'Slider inputs require finite declared minimum and maximum values with minimum less than maximum.');
                if (item.component === 'dropdown') {
                    if (!Array.isArray(item.options) || item.options.length < 1 || item.options.length > 32)
                        invalidUi(`${itemPath}.options`, 'Dropdowns require 1–32 options; each option has a unique, type-compatible value and a safe label.');
                    const optionValues = new Set();
                    for (const [optionIndex, option] of item.options.entries()) {
                        const optionPath = `${itemPath}.options[${optionIndex}]`;
                        if (!isRecord(option) || !exact(option, ['label', 'value']) || typeof option.label !== 'string' ||
                            !option.label.trim() || option.label.length > 80 || /[<>\r\n]/.test(option.label) || typeof option.value !== type ||
                            (type === 'number' && !Number.isFinite(option.value)) || (type === 'integer' && !Number.isSafeInteger(option.value)) ||
                            numeric(type) && (schema.properties[item.field].minimum !== undefined && option.value < schema.properties[item.field].minimum ||
                                schema.properties[item.field].maximum !== undefined && option.value > schema.properties[item.field].maximum) ||
                            type === 'string' && option.value.length > (schema.properties[item.field].maxLength ?? LIMITS.maxStringLength) ||
                            optionValues.has(JSON.stringify(option.value)))
                            invalidUi(optionPath, 'Option must have exactly label and value; label must be safe and 1–80 characters; value must match the field type and bounds; values must be unique.');
                        optionValues.add(JSON.stringify(option.value));
                    }
                } else if (Object.hasOwn(item, 'options')) invalidUi(`${itemPath}.options`, 'Only dropdown controls may define options.');
            } else {
                const valid = type === 'number' || type === 'integer' ? item.component === 'metric' : item.component === 'text';
                if (!valid) invalidUi(`${itemPath}.component`, 'Use metric for numeric outputs and text for other supported scalar outputs.');
                if (Object.hasOwn(item, 'options')) invalidUi(`${itemPath}.options`, 'Output displays do not accept options.');
            }
        }
    };
    validateItems(ui.inputs, 'input', inputSchema);
    validateItems(ui.outputs, 'output', outputSchema);
}

function validateDefinition(definition, inputSchema, outputSchema, interaction) {
    if (!isRecord(definition) || !['definitionVersion', 'outputs'].every(key => Object.hasOwn(definition, key)) ||
        Object.keys(definition).some(key => !['definitionVersion', 'outputs', 'ui'].includes(key)) ||
        definition.definitionVersion !== 1 || !isRecord(definition.outputs)) fail('PLUGIN_INVALID_DEFINITION');
    if (Object.hasOwn(definition, 'ui')) validateUiContract(definition.ui, interaction, inputSchema, outputSchema);
    const outputNames = Object.keys(outputSchema.properties);
    const expressionNames = Object.keys(definition.outputs);
    if (expressionNames.some(key => UNSAFE_KEYS.has(key) || !outputNames.includes(key)) ||
        outputSchema.required.some(key => !Object.hasOwn(definition.outputs, key))) fail('PLUGIN_INVALID_DEFINITION');
    const budget = { nodes: 0 };
    for (const name of expressionNames) {
        const type = validateExpression(definition.outputs[name], inputSchema, budget);
        const expected = outputType(outputSchema, name);
        if (type !== expected && !(expected === 'integer' && type === 'number')) fail('PLUGIN_OUTPUT_SCHEMA_INVALID');
    }
    return Object.freeze({ nodeCount: budget.nodes });
}

function evaluate(node, input, state, depth = 1) {
    state.steps++;
    if (state.steps > LIMITS.maxSteps || depth > LIMITS.maxDepth) fail('PLUGIN_EVALUATION_LIMIT_EXCEEDED');
    const ev = value => evaluate(value, input, state, depth + 1);
    let result;
    switch (node.op) {
        case 'number': case 'boolean': case 'string': result = node.value; break;
        case 'input': result = input[node.field]; break;
        case 'add': result = ev(node.left) + ev(node.right); break;
        case 'subtract': result = ev(node.left) - ev(node.right); break;
        case 'multiply': result = ev(node.left) * ev(node.right); break;
        case 'divide': { const denominator = ev(node.right); if (denominator === 0) fail('PLUGIN_DIVISION_BY_ZERO'); result = ev(node.left) / denominator; break; }
        case 'min': result = Math.min(...node.args.map(ev)); break;
        case 'max': result = Math.max(...node.args.map(ev)); break;
        case 'abs': result = Math.abs(ev(node.value)); break;
        case 'round': { const scale = 10 ** node.precision; result = Math.round(ev(node.value) * scale) / scale; break; }
        case 'lt': result = ev(node.left) < ev(node.right); break;
        case 'lte': result = ev(node.left) <= ev(node.right); break;
        case 'gt': result = ev(node.left) > ev(node.right); break;
        case 'gte': result = ev(node.left) >= ev(node.right); break;
        case 'eq': result = ev(node.left) === ev(node.right); break;
        case 'neq': result = ev(node.left) !== ev(node.right); break;
        case 'and': result = node.args.every(item => ev(item)); break;
        case 'or': result = node.args.some(item => ev(item)); break;
        case 'not': result = !ev(node.value); break;
        case 'if': result = ev(node.condition) ? ev(node.then) : ev(node.else); break;
        case 'object': result = {}; for (const [key, value] of Object.entries(node.properties)) result[key] = ev(value); break;
        case 'array': result = node.items.map(ev); break;
        default: fail('PLUGIN_UNKNOWN_OPERATION');
    }
    if (typeof result === 'number' && !Number.isFinite(result)) fail('PLUGIN_NON_FINITE_RESULT');
    if (typeof result === 'string' && result.length > LIMITS.maxStringLength) fail('PLUGIN_OUTPUT_TOO_LARGE');
    return result;
}

function executeDefinition({ definition, expectedDefinitionHash, input, inputSchema, outputSchema, interaction } = {}) {
    if (!isRecord(definition) || !isRecord(input)) fail('PLUGIN_INVALID_INPUT');
    validateJsonValue(input);
    const canonicalDefinition = canonical(definition);
    if (Buffer.byteLength(canonicalDefinition, 'utf8') > LIMITS.definitionBytes) fail('PLUGIN_DEFINITION_TOO_LARGE');
    if (typeof expectedDefinitionHash !== 'string' || hash(canonicalDefinition) !== expectedDefinitionHash) fail('PLUGIN_DEFINITION_HASH_MISMATCH');
    if (Buffer.byteLength(JSON.stringify(input), 'utf8') > LIMITS.inputBytes) fail('PLUGIN_INPUT_TOO_LARGE');
    validateSchema(inputSchema); validateSchema(outputSchema);
    if (inputSchema.type !== 'object' || outputSchema.type !== 'object') fail('PLUGIN_INVALID_SCHEMA');
    validateAgainstSchema(input, inputSchema);
    validateDefinition(definition, inputSchema, outputSchema, interaction);
    const output = {};
    const state = { steps: 0 };
    for (const [key, expression] of Object.entries(definition.outputs)) {
        if (UNSAFE_KEYS.has(key)) fail('PLUGIN_UNSAFE_PROPERTY');
        output[key] = evaluate(expression, input, state);
    }
    validateAgainstSchema(output, outputSchema, 'PLUGIN_OUTPUT_SCHEMA_INVALID');
    if (Buffer.byteLength(JSON.stringify(output), 'utf8') > LIMITS.outputBytes) fail('PLUGIN_OUTPUT_TOO_LARGE');
    return { output, steps: state.steps, definitionHash: expectedDefinitionHash };
}

function validateDeclarativeDefinition({ definition, inputSchema, outputSchema, interaction }) {
    const definitionJson = canonical(definition);
    if (Buffer.byteLength(definitionJson, 'utf8') > LIMITS.definitionBytes) fail('PLUGIN_DEFINITION_TOO_LARGE');
    validateSchema(inputSchema); validateSchema(outputSchema);
    return validateDefinition(definition, inputSchema, outputSchema, interaction);
}

module.exports = { LIMITS, validateDefinition: validateDeclarativeDefinition, validateUiContract, executeDefinition };
