'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('public/index.html', 'utf8');
const app = fs.readFileSync('public/app.js', 'utf8');
const css = fs.readFileSync('public/style.css', 'utf8');

function functionSource(name) {
    const start = app.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, `missing function ${name}`);
    const signatureEnd = app.indexOf(') {', start);
    const open = signatureEnd + 2;
    let depth = 0;
    for (let index = open; index < app.length; index++) {
        if (app[index] === '{') depth++;
        else if (app[index] === '}' && --depth === 0) return app.slice(start, index + 1);
    }
    throw new Error(`unterminated function ${name}`);
}

test('Plugin Studio exposes five accessible, non-linear workspace stages', () => {
    for (const stage of ['design', 'implementation', 'testing', 'review', 'release']) {
        assert.match(html, new RegExp(`data-studio-stage="${stage}"`));
        assert.match(html, new RegExp(`id="pluginStage${stage[0].toUpperCase()}${stage.slice(1)}"`));
    }
    assert.match(html, /aria-label="Plugin development stages" role="tablist"/);
    assert.match(html, /data-go-studio-stage="implementation"/);
    assert.match(html, /id="pluginStudioOperation"/);
    assert.match(html, /id="pluginStudioGenerateCancel"/);
    assert.match(html, /id="pluginStudioStop"/);
    const navigation = functionSource('setPluginStudioStage');
    assert.match(navigation, /panel\.hidden = !selected/);
    assert.doesNotMatch(navigation, /pluginApi|fetch\(|lifecycle|\.click\(/i);
    const implementationNavigation = functionSource('setPluginStudioImplementationTab');
    assert.doesNotMatch(implementationNavigation, /replaceChildren|pluginApi|fetch\(/);
    assert.match(html, /Plugin testing is planned for MP10F/);
    assert.match(html, /Review and approval are planned for MP10F/);
    assert.match(html, /Publishing and release are planned for MP10F/);
});

test('Design Send and proposal generation use separate fields and actions', () => {
    assert.match(html, /id="pluginStudioPrompt"/);
    assert.match(html, /id="pluginStudioGenerationInstruction"/);
    assert.match(html, /id="pluginStudioSend" type="submit"/);
    assert.match(html, /id="pluginStudioGenerate" type="button"/);
    const send = functionSource('sendStudioMessage');
    const generate = functionSource('generateStudioProposal');
    assert.match(send, /pluginStudioPrompt\.value/);
    assert.doesNotMatch(send, /pluginStudioGenerate/);
    assert.match(generate, /pluginStudioGenerationInstruction\.value/);
    assert.doesNotMatch(generate, /pluginStudioPrompt\.value/);
    assert.match(generate, /requirements and decisions recorded in this Plugin Studio conversation/);
    assert.match(generate, /previousStudioGenerationInstructions\.set\(studioProposalWorkspaceKey/);
    assert.match(generate, /pluginStudioGenerationInstruction\.value\.trim\(\) === submittedInstruction/);
    const failurePath = generate.slice(generate.indexOf('} catch'), generate.indexOf('} finally'));
    assert.doesNotMatch(failurePath, /pluginStudioGenerationInstruction\.value\s*=/);
    assert.match(app, /studioComposerDrafts\.set/);
    assert.match(app, /setStudioOperation\('Generating and structurally validating a proposal/);
    assert.match(html, /Reuse previous generation request/);
});

test('Implementation preserves proposal protections and manual Draft editing views', () => {
    assert.match(html, /data-studio-implementation-tab="overview"/);
    assert.match(html, /data-studio-implementation-tab="manifest"/);
    assert.match(html, /data-studio-implementation-tab="definition"/);
    assert.match(html, /id="pluginStudioProposalProvenance"/);
    assert.match(html, /id="pluginStudioProposalApply"/);
    assert.match(html, /id="pluginStudioProposalDiscard"/);
    assert.match(app, /modelSelectionRevision !== proposal\.baseModelSelectionRevision/);
    assert.match(app, /Rechecking ownership, selection, and Draft version before atomic save/);
    assert.match(app, /Save Draft/);
    assert.match(app, /method: 'PATCH'/);
    assert.match(app, /studioProposalsByWorkspace/);
    assert.match(app, /restoreStudioProposalForWorkspace\(/);
    assert.match(app, /proposal\.workspaceVersion/);
});

test('My Plugins remains separate and workspace layout stays full-width and responsive', () => {
    const render = functionSource('renderPluginStudioConversation');
    assert.match(app, /async function renderPluginLibrary\(\)/);
    assert.match(app, /pluginApi\('\/api\/plugin-studio\/plugins'\)/);
    assert.match(render, /pluginStudioImplementationContent/);
    assert.doesNotMatch(render, /plugin-workspace-grid|plugin-workspace-list/);
    assert.match(html, /id="pluginStudioBackToLibrary"/);
    assert.match(css, /\.plugin-studio-conversation\s*\{[^}]*width:\s*100%/);
    assert.match(css, /@media \(max-width: 640px\)/);
    assert.match(css, /:focus-visible/);
});

test('Standard Chat retains its own composer and Studio stage navigation does not mutate lifecycle', () => {
    assert.match(html, /id="prompt"/);
    assert.match(app, /fetch\("\/api\/chat"/);
    const stage = functionSource('setPluginStudioStage');
    assert.doesNotMatch(stage, /lifecycleState|\/lifecycle|publish|approve|activate/i);
    assert.match(html, /No tests have been run from this workspace/);
    assert.match(html, /No release action is available here/);
});

test('Studio restructuring introduces unique element ids and labelled tab panels', () => {
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
    assert.equal(new Set(ids).size, ids.length, 'HTML ids must remain unique');
    for (const name of ['Design', 'Implementation', 'Testing', 'Review', 'Release']) {
        assert.match(html, new RegExp(`aria-controls="pluginStage${name}"`));
        assert.match(html, new RegExp(`aria-labelledby="pluginStage${name}Tab"`));
    }
    assert.match(html, /id="pluginImplementationManifest"[^>]*aria-labelledby="pluginImplementationManifestTab"/);
});

test('Interface click activates its panel and renders pending proposal metadata read-only', () => {
    const tabs = ['overview', 'manifest', 'definition', 'interface'].map((name, index) => ({
        dataset: { studioImplementationTab: name }, hidden: false, tabIndex: index ? -1 : 0,
        attributes: { 'aria-selected': String(index === 0) },
        setAttribute(key, value) { this.attributes[key] = value; },
    }));
    const panels = ['overview', 'manifest', 'definition', 'interface'].map((name, index) => ({
        dataset: { studioImplementationPanel: name }, hidden: index !== 0,
    }));
    const tabContainer = { addEventListener(type, callback) { this.click = callback; } };
    const proposalUi = { textContent: '', hidden: true };
    const editor = { hidden: false, value: '{ unsaved draft }' };
    const save = { hidden: false };
    const context = {
        document: {
            querySelectorAll(selector) {
                if (selector === '[data-studio-implementation-tab]') return tabs;
                if (selector === '[data-studio-implementation-panel]') return panels;
                return [];
            },
            querySelector(selector) { return selector === '[data-studio-draft-mode="ui"]' ? { hidden: false } : null; },
        },
        pluginStudioInterfaceTab: tabs[3], currentStudioProposal: null,
        studioProposalPreviewModes: { ui: 'proposal' }, pluginStudioProposalUi: proposalUi,
        pluginStudioUiEditor: editor, pluginStudioUiSave: save,
        currentStudioDraftTarget: { lifecycleState: 'Draft' },
    };
    vm.createContext(context);
    vm.runInContext(`let studioImplementationTab = 'overview';\n${functionSource('setPluginStudioImplementationTab')}\n${functionSource('refreshStudioInterfaceTab')}\n`, context);
    const clickRegistration = app.match(/studioImplementationTabs\?\.addEventListener\('click', event => \{[\s\S]*?\}\);/);
    assert.ok(clickRegistration, 'actual Interface click handler should exist');
    context.studioImplementationTabs = tabContainer;
    vm.runInContext(clickRegistration[0], context);
    tabContainer.click({ target: { closest: () => tabs[3] } });
    assert.equal(tabs[3].attributes['aria-selected'], 'true');
    assert.equal(panels[3].hidden, false);
    assert.equal(panels[0].hidden, true);

    // Run the actual view refresher with the pending, unapplied Hybrid proposal.
    context.currentStudioProposal = { manifest: { interaction: 'hybrid' }, definition: { ui: { layout: 'vertical', inputs: [{ field: 'celsius' }] } } };
    vm.runInContext("refreshStudioInterfaceTab('hybrid', currentStudioProposal.definition.ui)", context);
    assert.equal(tabs[3].hidden, false);
    assert.equal(proposalUi.hidden, false);
    assert.match(proposalUi.textContent, /celsius/);
    assert.equal(editor.hidden, true, 'proposal metadata is previewed read-only');
    assert.equal(editor.value, '{ unsaved draft }', 'tab changes preserve unsaved Draft text');

    // A new Hybrid requirements view has no proposal preview or save action.
    context.currentStudioProposal = null;
    context.studioProposalPreviewModes.ui = 'draft';
    context.currentStudioDraftTarget = null;
    vm.runInContext("refreshStudioInterfaceTab('hybrid', null)", context);
    assert.equal(proposalUi.hidden, true);
    assert.equal(editor.hidden, false);

    // Saved Interactive and Hybrid metadata remains available in the editable Draft view.
    for (const interaction of ['interactive', 'hybrid']) {
        context.currentStudioDraftTarget = { lifecycleState: 'Draft' };
        editor.value = JSON.stringify({ interaction, outputs: [{ field: 'fahrenheit' }] });
        vm.runInContext(`refreshStudioInterfaceTab('${interaction}', { outputs: [{ field: 'fahrenheit' }] })`, context);
        assert.equal(tabs[3].hidden, false);
        assert.equal(editor.hidden, false);
        assert.match(editor.value, /fahrenheit/);
    }

    // Legacy and Tool configurations do not offer Interface, and active navigation falls back.
    vm.runInContext("refreshStudioInterfaceTab(null, null)", context);
    assert.equal(tabs[3].hidden, true, 'legacy plugins hide the Interface tab');
    vm.runInContext("refreshStudioInterfaceTab('hybrid', null)", context);
    context.setPluginStudioImplementationTab('interface');
    const savedDraftText = editor.value;
    vm.runInContext("refreshStudioInterfaceTab('tool', null)", context);
    assert.equal(tabs[3].hidden, true);
    assert.equal(panels[0].hidden, false, 'hiding the active Interface tab returns to Overview');
    assert.equal(editor.value, savedDraftText, 'tab changes preserve the active editor contents');
    tabContainer.click({ target: { closest: () => tabs[3] } });
    assert.equal(panels[0].hidden, false, 'an unavailable Interface tab cannot be activated');
});
