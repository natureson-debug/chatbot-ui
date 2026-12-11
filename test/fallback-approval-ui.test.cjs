'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const appSource = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');

class FakeElement {
    constructor(tagName) {
        this.tagName = tagName;
        this.children = [];
        this.listeners = new Map();
        this.parentNode = null;
        this.isConnected = false;
        this.disabled = false;
        this.attributes = {};
    }
    append(...nodes) { nodes.forEach(node => this.appendChild(node)); }
    appendChild(node) {
        node.parentNode = this;
        node.isConnected = this.isConnected;
        this.children.push(node);
        return node;
    }
    remove() {
        if (!this.parentNode) return;
        this.parentNode.children = this.parentNode.children.filter(child => child !== this);
        this.parentNode = null;
        this.isConnected = false;
    }
    setAttribute(name, value) { this.attributes[name] = value; }
    addEventListener(name, handler) {
        const handlers = this.listeners.get(name) || [];
        handlers.push(handler);
        this.listeners.set(name, handlers);
    }
    click() { return Promise.all((this.listeners.get('click') || []).map(handler => handler())); }
}

function approvalHarness() {
    const sourceStart = appSource.indexOf('function waitForFallbackApproval(');
    const sourceEnd = appSource.indexOf('\nfunction addCodeCopyButtons', sourceStart);
    assert(sourceStart >= 0 && sourceEnd > sourceStart, 'approval UI function is present');
    const context = {
        document: { createElement: tagName => new FakeElement(tagName) },
        fetch: async (...args) => { context.fetchCalls.push(args); return { ok: true }; },
        fetchCalls: []
    };
    vm.createContext(context);
    vm.runInContext(`${appSource.slice(sourceStart, sourceEnd)}\nthis.waitForFallbackApproval = waitForFallbackApproval;`, context);
    const container = new FakeElement('div');
    container.isConnected = true;
    const generation = { controller: new AbortController(), chatId: 'chat-fixture' };
    const challenge = {
        id: 'approval-fixture', executionCost: 'local / non-billable',
        preferred: { providerName: 'Ollama', model: 'mistral:latest' },
        alternative: { providerName: 'llama.cpp', model: 'qwen:latest' }
    };
    const open = () => {
        const pending = context.waitForFallbackApproval(challenge, { container }, generation);
        return { pending, panel: container.children.at(-1) };
    };
    return { container, generation, context, open };
}

function findButton(panel, label) {
    const visit = node => {
        if (node.tagName === 'button' && node.textContent === label) return node;
        for (const child of node.children) {
            const found = visit(child);
            if (found) return found;
        }
        return null;
    };
    return visit(panel);
}

test('approved fallback panel cleanup is scoped to its challenge and a later panel remains functional', async () => {
    const ui = approvalHarness();
    const first = ui.open();
    assert.equal(ui.container.children.includes(first.panel), true);
    await findButton(first.panel, 'Switch & Continue').click();
    const approved = await first.pending;
    assert.equal(approved.approved, true);

    const second = ui.open();
    approved.clearPanel();
    assert.equal(ui.container.children.includes(first.panel), false);
    assert.equal(ui.container.children.includes(second.panel), true, 'late cleanup cannot remove a newer challenge');
    await findButton(second.panel, 'Switch & Continue').click();
    const nextApproval = await second.pending;
    nextApproval.clearPanel();
    assert.equal(ui.container.children.includes(second.panel), false);
});

test('cancellation clears the panel immediately and invalidates the server challenge', async () => {
    const ui = approvalHarness();
    const current = ui.open();
    await findButton(current.panel, 'Cancel Request').click();
    const result = await current.pending;
    assert.equal(result.approved, false);
    assert.equal(ui.container.children.includes(current.panel), false);
    assert.equal(ui.context.fetchCalls.length, 1);
    assert.equal(ui.context.fetchCalls[0][0], '/api/chat/fallback-approval/cancel');
});

test('conversation abort clears its pending panel and submits server-side cancellation', async () => {
    const ui = approvalHarness();
    const current = ui.open();
    ui.generation.controller.abort();
    const result = await current.pending;
    assert.equal(result.approved, false);
    assert.equal(ui.container.children.includes(current.panel), false);
    assert.equal(ui.context.fetchCalls.length, 1);
});

test('approved retry removes its exact panel on response or transport failure before normal response handling', () => {
    const sendStart = appSource.indexOf('async function sendMessage()');
    const sendEnd = appSource.indexOf('sendButton.addEventListener', sendStart);
    const send = appSource.slice(sendStart, sendEnd);
    const approvalStart = send.indexOf('const approval = await waitForFallbackApproval');
    const retryStart = send.indexOf("response = await fetch('/api/chat'", approvalStart);
    const retryEnd = send.indexOf('if (response.status === 409)', retryStart);
    const retry = send.slice(retryStart, retryEnd);
    assert.match(retry, /catch \(error\) \{\s*approval\.clearPanel\(\);\s*throw error;/);
    assert.match(retry, /\}\s*approval\.clearPanel\(\);\s*if \(!generationIsValid\(generation\)\)/);
    assert.equal((retry.match(/response = await fetch\('\/api\/chat'/g) || []).length, 1);
    assert(send.indexOf('approval.clearPanel();', retryStart) < send.indexOf('if (!response.ok)', retryStart));
});
