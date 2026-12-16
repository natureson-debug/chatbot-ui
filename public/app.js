const chat = document.getElementById("chat");
const promptBox = document.getElementById("prompt");
const sendButton = document.getElementById("send");
const stopButton = document.getElementById("stop");
stopButton.disabled = true;
const newChatButton = document.getElementById("newChat");
const newPluginStudioButton = document.getElementById('newPluginStudio');
const deleteChatButton = document.getElementById("deleteChat");
const pluginStudioView = document.getElementById('pluginStudioView');
const pluginStudioContent = document.getElementById('pluginStudioContent');
const pluginStudioImplementationContent = document.getElementById('pluginStudioImplementationContent');
const pluginStudioTitle = document.getElementById('pluginStudioTitle');
const pluginStudioStatus = document.getElementById('pluginStudioStatus');
const pluginStudioConversation = document.getElementById('pluginStudioConversation');
const pluginStudioMessages = document.getElementById('pluginStudioMessages');
const pluginStudioComposer = document.getElementById('pluginStudioComposer');
const pluginStudioPrompt = document.getElementById('pluginStudioPrompt');
const pluginStudioGenerationInstruction = document.getElementById('pluginStudioGenerationInstruction');
const pluginStudioReuseGenerationInstruction = document.getElementById('pluginStudioReuseGenerationInstruction');
const pluginStudioProposalStatus = document.getElementById('pluginStudioProposalStatus');
const pluginWorkspaceName = document.getElementById('pluginWorkspaceName');
const pluginWorkspaceMetadata = document.getElementById('pluginWorkspaceMetadata');
const pluginStudioStages = document.getElementById('pluginStudioStages');
const pluginStudioBackToLibrary = document.getElementById('pluginStudioBackToLibrary');
const pluginStudioOperation = document.getElementById('pluginStudioOperation');
const pluginStudioOperationStatus = document.getElementById('pluginStudioOperationStatus');
const pluginStudioManifestEditor = document.getElementById('pluginStudioManifestEditor');
const pluginStudioDefinitionEditor = document.getElementById('pluginStudioDefinitionEditor');
const pluginStudioSend = document.getElementById('pluginStudioSend');
const pluginStudioStop = document.getElementById('pluginStudioStop');
const pluginStudioInferenceStatus = document.getElementById('pluginStudioInferenceStatus');
const pluginStudioGenerate = document.getElementById('pluginStudioGenerate');
const pluginStudioGenerateCancel = document.getElementById('pluginStudioGenerateCancel');
const pluginStudioProposalReview = document.getElementById('pluginStudioProposalReview');
const pluginStudioProposalTitle = document.getElementById('pluginStudioProposalTitle');
const pluginStudioProposalDescription = document.getElementById('pluginStudioProposalDescription');
const pluginStudioProposalInteraction = document.getElementById('pluginStudioProposalInteraction');
const pluginStudioProposalProvenance = document.getElementById('pluginStudioProposalProvenance');
const pluginStudioProposalValidation = document.getElementById('pluginStudioProposalValidation');
const pluginStudioProposalManifest = document.getElementById('pluginStudioProposalManifest');
const pluginStudioProposalDefinition = document.getElementById('pluginStudioProposalDefinition');
const pluginStudioProposalUi = document.getElementById('pluginStudioProposalUi');
const pluginStudioUiEditor = document.getElementById('pluginStudioUiEditor');
const pluginStudioUiStatus = document.getElementById('pluginStudioUiStatus');
const pluginStudioUiSave = document.getElementById('pluginStudioUiSave');
const pluginStudioInterfaceTab = document.getElementById('pluginImplementationInterfaceTab');
const pluginStudioGenerationInteraction = document.getElementById('pluginStudioGenerationInteraction');
const pluginStudioProposalApply = document.getElementById('pluginStudioProposalApply');
const pluginStudioProposalDiscard = document.getElementById('pluginStudioProposalDiscard');
const studioModelSlot = document.getElementById('studioModelSlot');
const chatModelPicker = document.querySelector('.chat-model-picker');
const chatModelPickerHome = document.getElementById('chatModelPickerHome');
const chatFooter = document.querySelector('footer');
let studioViewMode = null;
let studioWorkspaceStage = 'design';
let studioImplementationTab = 'overview';
let studioRenderSequence = 0;
let studioLibraryRenderSequence = 0;
let renderingStudioWorkspaceChatId = null;
let renderedStudioWorkspaceChatId = null;
const selectedStudioPlugins = new Map();
const previousStudioGenerationInstructions = new Map();
const studioComposerDrafts = new Map();
const studioProposalsByWorkspace = new Map();
const studioProposalPreviewModes = { manifest: 'proposal', definition: 'proposal', ui: 'proposal' };
let activeStudioGeneration = null;
let activeStudioProposalGeneration = null;
let currentStudioDraftTarget = null;
let currentStudioProposal = null;
let studioPromptChatId = null;
let studioOperationChatId = null;
const settingsToggle = document.getElementById("settingsToggle");
const settingsPanel = document.getElementById("settingsPanel");
const routingPreferencesScript=document.createElement('script');routingPreferencesScript.src='/routing-preferences.js';document.head.appendChild(routingPreferencesScript);
const thinkingToggle = document.getElementById("thinking");
const systemPromptBox = document.getElementById("systemPrompt");
const themeSelect = document.getElementById("theme");
const userSettingsStatus = document.getElementById("userSettingsStatus");
const temperatureInput = document.getElementById("temperature");
const maxTokensInput = document.getElementById("maxTokens");
const statusText = document.getElementById("status");
const chatList = document.getElementById("chatList");
const activeChatTitle = document.getElementById("activeChatTitle");
const chatContextMenu = document.getElementById("chatContextMenu");
const renameChatAction = document.getElementById("renameChatAction");

const chatActionsToggle = document.getElementById("chatActionsToggle");
const attachmentInput = document.getElementById("attachment");
const attachmentName = document.getElementById("attachmentName");
const removeAttachmentButton = document.getElementById("removeAttachment");
const imagePreview=document.createElement('img');imagePreview.alt='Selected image preview';imagePreview.hidden=true;imagePreview.style.cssText='max-width:96px;max-height:72px;object-fit:contain';attachmentName.before(imagePreview);
let previewUrl=null;
function clearImagePreview(){if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=null;imagePreview.removeAttribute('src');imagePreview.hidden=true;}
attachmentInput.addEventListener('change',()=>{clearImagePreview();const file=attachmentInput.files[0];if(file&&/\.(png|jpe?g|webp)$/i.test(file.name)){previewUrl=URL.createObjectURL(file);imagePreview.src=previewUrl;imagePreview.hidden=false;}});
window.addEventListener('pagehide',clearImagePreview);

async function notifyChatOperation(severity, title, message) {
    try {
        if (globalThis.ChatbotNotifications) {
            globalThis.ChatbotNotifications.show({ severity, title, message });
            return;
        }
    } catch {
        console.warn("Could not display chat notification.");
    }
    if (severity === "error" || severity === "warning") {
        if (typeof terminalAlert === "function") await terminalAlert(message, "LINK ERROR");
        else alert(message);
    }
}

attachmentInput.addEventListener("change", () => {
    const file = attachmentInput.files[0];

    if (file && (
        ! /\.(txt|pdf|docx|png|jpe?g|webp)$/i.test(file.name) ||
        file.size > (/\.txt$/i.test(file.name) ? 100 * 1024 : /\.(png|jpe?g|webp)$/i.test(file.name)?(globalThis.chatCapabilities?.imageMaxBytes()||10*1024*1024):8*1024*1024)
    )) {
        void notifyChatOperation('error','Attachment rejected','Unsupported format or upload size exceeded. Images support PNG, JPEG and WebP up to the server limit.');clearImagePreview();
        attachmentInput.value = "";
        attachmentName.textContent = "";
        attachmentName.hidden = true;
        removeAttachmentButton.hidden = true;
        return;
    }

    attachmentName.textContent = file ? file.name : "";
    attachmentName.hidden = !file;
    removeAttachmentButton.hidden = !file;
});

removeAttachmentButton.addEventListener("click", () => {
    clearImagePreview();
    attachmentInput.value = "";
    attachmentName.textContent = "";
    attachmentName.hidden = true;
    removeAttachmentButton.hidden = true;
});

async function readSelectedAttachment(chatId,selection) {
    const file = attachmentInput.files[0];
    if (!file) return null;
    const isImage=/\.(png|jpe?g|webp)$/i.test(file.name);
    if (isImage && !globalThis.chatCapabilities?.imageAllowed()) throw Error('Image capability unavailable or unverified');

    if (/\.txt$/i.test(file.name)) return {name:file.name,content:await file.text()};
    const base64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(Error('Attachment read failed'));reader.onload=()=>resolve(reader.result.split(',')[1]);reader.readAsDataURL(file);});
    const response=await fetch(isImage?'/api/images':'/api/attachments',{method:'POST',headers:{'Content-Type':'application/json','X-Chatbot-Action':'extensions'},body:JSON.stringify({name:file.name,base64,...(isImage?{chatId,selection}: {})})});
    if(!response.ok)throw Error(isImage?'Image upload failed. Check the system image-input setting, format, size, quota and conversation access.':'Unsupported attachment or extraction failed');const item=await response.json();
    return {name:item.name,content:'[Chatbot '+(isImage?'image':'attachment')+': '+item.id+']'};
}

chatActionsToggle.addEventListener("click", (event) => {
    event.stopPropagation();

    if (!loginScreen.hidden || !chatStore.activeChatId) {
        return;
    }

    contextMenuChatId = chatStore.activeChatId;

    const rect = chatActionsToggle.getBoundingClientRect();
    chatContextMenu.hidden = false;
    const menuWidth = chatContextMenu.getBoundingClientRect().width;


const left = Math.max(
    8,
    Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8)
);

chatContextMenu.style.left = `${left}px`;
chatContextMenu.style.top = `${rect.bottom}px`;
    
});

let contextMenuChatId = null;


async function loadAiRuntime() {
    const epoch = sessionEpoch;
    try {
        const response = await fetch("/api/ai/runtime", {
            cache: "no-store",
            credentials: "same-origin"
        });
        if (epoch !== sessionEpoch) return;

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        let runtime = await response.json();
        runtime = globalThis.chatModelSelector?.runtime() || runtime;
        if (epoch !== sessionEpoch) return;
        if (typeof globalThis.loadExtensionChoices === "function") await globalThis.loadExtensionChoices(runtime.capabilities);

        if (
            Number.isInteger(runtime.contextLimit) &&
            runtime.contextLimit > 0
        ) {
            contextLimit = runtime.contextLimit;
        }
        if (runtime.connectionId && runtime.contextLimit === null) contextLimit = null;
        if (typeof runtime.modelName === "string" && runtime.modelName.trim()) {
            activeModelName = runtime.modelName.trim();
        }

    } catch (error) {
        if (epoch !== sessionEpoch) return;
        console.error(
            "Failed to load AI runtime information:",
            error
        );
    }
}

async function loadUserSettings() {
    const epoch = sessionEpoch;
    try {
        const response = await fetch("/api/settings", {
            cache: "no-store",
            credentials: "same-origin"
        });
        if (epoch !== sessionEpoch) return;

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        const settings = await response.json();
        if (epoch !== sessionEpoch) return;

        systemPromptBox.value = settings.systemPrompt;
        const theme = globalThis.ChatbotTheme
            ? globalThis.ChatbotTheme.normalize(settings.theme)
            : settings.theme === "light" ? "normal-light" : settings.theme;
        themeSelect.value = theme;
        applyTheme(theme);
        temperatureInput.value = settings.temperature;
        maxTokensInput.value = settings.maxTokens;
        thinkingToggle.checked = settings.thinking;
        if(globalThis.chatModelSelector) await globalThis.chatModelSelector.load(settings.modelSelection,()=>epoch===sessionEpoch);

    } catch (error) {
        if (epoch !== sessionEpoch) return;
        console.error("Failed to load user settings:", error);

        systemPromptBox.value = "";
        themeSelect.value = "dark";
        applyTheme("dark");
        temperatureInput.value = "0.7";
        maxTokensInput.value = "4096";
        thinkingToggle.checked = false;
    }
}    

function applyTheme(theme) {
    const supportedThemes = ["dark", "light", "normal-dark", "normal-light"];
    const normalized = globalThis.ChatbotTheme
        ? globalThis.ChatbotTheme.normalize(theme)
        : theme === "light" ? "normal-light" : theme;
    document.body.dataset.theme = supportedThemes.includes(normalized) ? normalized : "dark";
    globalThis.ChatbotTheme?.remember(document.body.dataset.theme);
}

let chatStore = {
    activeChatId: null,
    chats: {}
};

let messages = [];

chat.innerHTML = "";
chatList.innerHTML = "";

let generating = false;
let sessionEpoch = 0;
let nextGenerationId = 0;
let activeGeneration = null;
let historyLoadSequence = 0;
function requireServerRevision(value) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid server chat revision");
    return value;
}
async function readHistorySnapshot(response) {
    const header = response.headers.get("X-Chat-Revision");
    if (header === null || !/^(0|[1-9][0-9]*)$/.test(header)) throw new Error("Missing or invalid chat revision");
    const serverRevision = requireServerRevision(Number(header));
    const history = await response.json();
    if (!Array.isArray(history)) throw new Error("Invalid chat history");
    return { serverRevision, messages: history };
}
async function reconcileConversation(chatId) {
    const target = chatStore.chats[chatId];
    if (!target) return;
    const epoch = sessionEpoch;
    const requestId = (target.reconciliationId || 0) + 1;
    target.reconciliationId = requestId;
    target.lifecyclePending = true;
    target.historyRevision = (target.historyRevision || 0) + 1;
    const revision = target.historyRevision;
    invalidateGeneration(chatId);
    delete target.transientResponse;
    // Discard rejected/uncertain local output even if reconciliation fails.
    target.messages = [];
    const current = () => epoch === sessionEpoch && chatStore.chats[chatId] === target &&
        target.reconciliationId === requestId && target.historyRevision === revision;
    if (chatStore.activeChatId === chatId) { messages = target.messages; restoreChat(); }
    try {
        const response = await fetch(`/api/chats/${encodeURIComponent(chatId)}/messages`,
            { credentials: "same-origin", cache: "no-store" });
        if (!current()) return;
        if (response.status === 404) {
            delete chatStore.chats[chatId];
            if (chatStore.activeChatId === chatId) {
                chatStore.activeChatId = Object.keys(chatStore.chats)[0] ?? null;
                messages = chatStore.activeChatId ? chatStore.chats[chatStore.activeChatId].messages : [];
                if (chatStore.activeChatId) {
                    const activeId = chatStore.activeChatId;
                    globalThis.chatModelSelector?.selectConversation(chatStore.chats[activeId].modelSelection, () => chatStore.activeChatId === activeId);
                }
                if (chatStore.activeChatId) restoreChat(); else chat.innerHTML = "";
            }
            renderChatList();
            return;
        }
        if (!response.ok) throw new Error(`History reload failed: HTTP ${response.status}`);
        const snapshot = await readHistorySnapshot(response);
        if (!current()) return;
        target.messages = snapshot.messages;
        target.serverRevision = snapshot.serverRevision;
        target.lifecyclePending = false;
        if (chatStore.activeChatId === chatId) { messages = target.messages; restoreChat(); }
        renderChatList();
    } catch (error) {
        if (!current()) return;
        console.error("Conversation reconciliation failed:", error);
        if (chatStore.activeChatId === chatId) statusText.textContent = "History could not be verified. Reload before sending.";
    }
}
const assistantViews = new WeakMap();
function generationIsValid(g) {
    return activeGeneration === g && !g.invalid && g.epoch === sessionEpoch &&
        chatStore.chats[g.chatId] === g.chat &&
        (g.chat.historyRevision || 0) === g.revision && g.chat.messages === g.messages;
}
function invalidateGeneration(chatId = null) {
    const g = activeGeneration;
    if (!g || (chatId !== null && g.chatId !== chatId)) return;
    g.invalid = true;
    g.controller.abort();
    g.view?.container.remove();
    if (activeGeneration === g) {
        activeGeneration = null;
        generating = false;
        controller = null;
        sendButton.disabled = false;
        stopButton.disabled = true;
    }
}
function replaceSession() {
    sessionEpoch++;
    activeStudioGeneration?.controller.abort();
    activeStudioProposalGeneration?.controller.abort();
    activeStudioGeneration = null;
    activeStudioProposalGeneration = null;
    studioComposerDrafts.clear();
    previousStudioGenerationInstructions.clear();
    studioProposalsByWorkspace.clear();
    selectedStudioPlugins.clear();
    currentStudioProposal = null;
    studioPromptChatId = null;
    studioOperationChatId = null;
    setStudioOperation('');
    renderedStudioWorkspaceChatId = null;
    renderingStudioWorkspaceChatId = null;
    globalThis.chatRoutingPreferences?.reset();
    globalThis.chatModelSelector?.reset();
    invalidateGeneration();
    return sessionEpoch;
}
let controller = null;
let contextLimit = 8192;
let activeModelName = "Assistant";

async function checkHealth() {
    try {
        const response = await fetch("/health");
        const data = await response.json();

        if (data.status === "ok") {
            statusText.textContent = "Connected";
        } else {
            statusText.textContent = "Backend unavailable";
        }
    } catch {
        statusText.textContent = "Disconnected";
    }
}

function formatPartialTelemetry(t) {
    const number = (key, digits) => typeof t[key] === "number" && Number.isFinite(t[key]) && t[key] >= 0
        ? (digits === undefined ? String(t[key]) : t[key].toFixed(digits)) : "N/A";
    const used=Number.isSafeInteger(t.contextUsedTokens)&&t.contextUsedTokens>=0?t.contextUsedTokens.toLocaleString('en-US'):null;
    const capacity=Number.isSafeInteger(t.contextCapacityTokens)&&t.contextCapacityTokens>0?t.contextCapacityTokens.toLocaleString('en-US'):null;
    const context=used===null&&capacity===null?'N/A':(used??'N/A')+' / '+(capacity??'N/A');
    return 'Generated: '+number('generatedTokens')+' \u2022 '+number('generationSpeed',1)+' t/s \u2022 '+
        number('generationSeconds',2)+' s | Context: '+context+' \u2022 Cached: '+number('cachedTokens')+' \u2022 Prompt: '+number('promptTokens');
}

function addMessage(role, content = "", mount = true) {
    const container = document.createElement("div");
    container.className = `message ${role}`;

    const roleLabel = document.createElement("div");
    roleLabel.className = "role";
    roleLabel.textContent =
        role === "user" ? "You" : activeModelName;

    const text = document.createElement("div");
    text.textContent = content;

    const telemetry = document.createElement("div");
    telemetry.className = "telemetry";  

    container.appendChild(roleLabel);
    let thinking = null;
    let reasoning = null;
    const notice = document.createElement("div");
    notice.className = "completion-notice";
    notice.hidden = true;
    notice.setAttribute("role", "status");
    if (role === "assistant") {
        thinking = document.createElement("details");
        thinking.className = "message-thinking";
        thinking.hidden = true;
        const summary = document.createElement("summary");
        summary.textContent = "Thinking";
        reasoning = document.createElement("div");
        reasoning.className = "message-reasoning";
        thinking.appendChild(summary);
        thinking.appendChild(reasoning);
        container.appendChild(thinking);
    }
    container.appendChild(text);

    if (role === "assistant") {
        container.appendChild(notice);
        container.appendChild(telemetry);
    }

    if (mount) {
        chat.appendChild(container);
        chat.scrollTop = chat.scrollHeight;
    }

    return {container, text, telemetry, thinking, reasoning, notice, roleLabel};
}

function waitForFallbackApproval(challenge, message, generation) {
    return new Promise(resolve => {
        const panel = document.createElement('section');
        panel.className = 'text-fallback-approval';
        panel.setAttribute('role', 'group');
        panel.setAttribute('aria-label', 'Approve model fallback');
        const title = document.createElement('strong');
        title.textContent = 'Preferred model unavailable';
        const preferred = document.createElement('p');
        preferred.textContent = `${challenge.preferred.providerName} / ${challenge.preferred.model} — unavailable`;
        const alternative = document.createElement('p');
        alternative.textContent = `Proposed alternative: ${challenge.alternative.providerName} / ${challenge.alternative.model}`;
        const cost = document.createElement('p');
        cost.textContent = `Execution: ${challenge.executionCost}`;
        const controls = document.createElement('div');
        controls.className = 'text-fallback-approval-actions';
        const approve = document.createElement('button');
        approve.type = 'button';
        approve.textContent = 'Switch & Continue';
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.textContent = 'Cancel Request';
        let settled = false;
        const clearPanel = () => {
            panel.remove();
            if (generation.fallbackApprovalPanel === panel) generation.fallbackApprovalPanel = null;
        };
        const cleanup = () => generation.controller.signal.removeEventListener('abort', onAbort);
        const finish = value => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve({ approved: value, clearPanel });
        };
        const cancelOnServer = () => fetch('/api/chat/fallback-approval/cancel', {
            method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Chatbot-Action': 'fallback-approval' },
            body: JSON.stringify({ id: challenge.id, chatId: generation.chatId })
        }).catch(() => {});
        const onAbort = () => {
            void cancelOnServer();
            clearPanel();
            finish(false);
        };
        approve.addEventListener('click', () => {
            approve.disabled = true;
            cancel.disabled = true;
            cost.textContent = 'Approval submitted; checking current eligibility…';
            finish(true);
        }, { once: true });
        cancel.addEventListener('click', async () => {
            approve.disabled = true;
            cancel.disabled = true;
            clearPanel();
            finish(false);
            void cancelOnServer();
        }, { once: true });
        controls.append(approve, cancel);
        panel.append(title, preferred, alternative, cost, controls);
        message.container.appendChild(panel);
        generation.fallbackApprovalPanel = panel;
        generation.controller.signal.addEventListener('abort', onAbort, { once: true });
        if (generation.controller.signal.aborted) onAbort();
    });
}

function addCodeCopyButtons(messageElement) {
    messageElement.querySelectorAll("pre").forEach((pre) => {
        const code = pre.querySelector("code");
        if (!code || pre.querySelector(".code-copy-button")) return;

        const button = document.createElement("button");
        button.type = "button";
        button.className = "code-copy-button";
        button.setAttribute("aria-label", "Copy code");
        button.setAttribute("aria-live", "polite");
        button.title = "Copy code";

        const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        icon.setAttribute("viewBox", "0 0 24 24");
        icon.setAttribute("aria-hidden", "true");
        const iconPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
        iconPath.setAttribute("d", "M8 8V4h12v12h-4M4 8h12v12H4z");
        iconPath.setAttribute("fill", "none");
        iconPath.setAttribute("stroke", "currentColor");
        iconPath.setAttribute("stroke-width", "1.8");
        iconPath.setAttribute("stroke-linejoin", "round");
        icon.appendChild(iconPath);
        button.appendChild(icon);

        const label = document.createElement("span");
        label.textContent = "Copy";
        button.appendChild(label);

        button.addEventListener("click", async (event) => {
            event.stopPropagation();
            try {
                await navigator.clipboard.writeText(code.textContent);
                button.classList.add("copied");
                label.textContent = "Copied";
                button.setAttribute("aria-label", "Code copied");
                button.title = "Copied";
                window.setTimeout(() => {
                    button.classList.remove("copied");
                    label.textContent = "Copy";
                    button.setAttribute("aria-label", "Copy code");
                    button.title = "Copy code";
                }, 1500);
            } catch (error) {
                console.error("Failed to copy code block:", error);
                button.classList.remove("copied");
                label.textContent = "Failed";
                button.setAttribute("aria-label", "Copy failed");
                button.title = "Copy failed";
                window.setTimeout(() => {
                    label.textContent = "Copy";
                    button.setAttribute("aria-label", "Copy code");
                    button.title = "Copy code";
                }, 1500);
            }
        });

        pre.appendChild(button);
    });
}

function restoreChat() {
    const activeChat = chatStore.chats[chatStore.activeChatId];
    if (activeChat?.conversationKind === 'plugin-studio') {
        syncConversationView();
        return;
    }
    chat.innerHTML = "";

    messages.forEach((message) => {
        const retained = assistantViews.get(message);
        if (retained) {
            retained.thinking.hidden = !thinkingToggle.checked || !retained.reasoning.textContent;
            if (!thinkingToggle.checked) retained.thinking.open = false;
            chat.appendChild(retained.container);
            return;
        }
        const restoredMessage =
    addMessage(
        message.role,
        message.displayContent ?? message.content
    );

        if(message.role==='user'){const refs=[...message.content.matchAll(/\[Chatbot image: ([a-f0-9-]{36})\]/g)];if(refs.length===1){const thumbnail=document.createElement('img');thumbnail.src='/api/images/'+refs[0][1];thumbnail.alt='Attached image';thumbnail.loading='lazy';thumbnail.style.cssText='max-width:min(100%,240px);max-height:180px;object-fit:contain;display:block';thumbnail.addEventListener('error',()=>{thumbnail.alt='Image unavailable';});restoredMessage.text.appendChild(thumbnail);}}
        if (message.role === "assistant") {
            restoredMessage.text.innerHTML =
                DOMPurify.sanitize(
                    marked.parse(message.content)
                );
            addCodeCopyButtons(restoredMessage.text);
            if(message.telemetry?.model)restoredMessage.roleLabel.textContent=[message.telemetry.provider,message.telemetry.model].filter(Boolean).join(" / ");
            if(message.responseStatus&&message.responseStatus!=='completed'){
                restoredMessage.notice.textContent='Response status: '+message.responseStatus+'. Output may be incomplete.';
                restoredMessage.notice.hidden=false;
            }
            if (message.telemetry) {
                const t = message.telemetry;

                restoredMessage.telemetry.textContent = formatPartialTelemetry(t);
            }
        }
    });

    if (activeGeneration && activeGeneration.chat === chatStore.chats[chatStore.activeChatId] && activeGeneration.view && !activeGeneration.saved) {
        const view = activeGeneration.view;
        view.thinking.hidden = !thinkingToggle.checked || !view.reasoning.textContent;
        if (!thinkingToggle.checked) view.thinking.open = false;
        chat.appendChild(view.container);
    }

    const transient = chatStore.chats[chatStore.activeChatId].transientResponse;
    if (transient) {
        transient.thinking.hidden = !thinkingToggle.checked || !transient.reasoning.textContent;
        if (!thinkingToggle.checked) transient.thinking.open = false;
        chat.appendChild(transient.container);
    }

    const savedScrollTop =
        chatStore.chats[
            chatStore.activeChatId
        ].scrollTop;

    if (savedScrollTop !== undefined) {
        chat.scrollTop = savedScrollTop;
    }
}

function updateDeleteChatButtonState() {
    deleteChatButton.disabled = Object.keys(chatStore.chats).length === 0;
    deleteChatButton.textContent = "Clear chat";
}

function studioNode(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = String(text);
    return element;
}

function studioButton(label, className, handler) {
    const button = studioNode('button', className, label);
    button.type = 'button';
    button.addEventListener('click', handler);
    return button;
}

async function pluginApi(url, options = {}) {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options,
        headers: { ...(options.headers || {}), ...(options.body ? { 'Content-Type': 'application/json' } : {}) } });
    let body = null;
    try { body = await response.json(); } catch { /* Report a sanitized status below. */ }
    if (!response.ok) throw Object.assign(new Error(body?.code || `HTTP_${response.status}`), { code: body?.code || 'PLUGIN_REQUEST_FAILED', status: response.status });
    return body;
}

function studioApiStatus(message, isError = false) {
    pluginStudioStatus.textContent = message;
    pluginStudioStatus.classList.toggle('error', isError);
}

function setStudioOperation(message, kind = 'none') {
    pluginStudioOperationStatus.textContent = message || '';
    pluginStudioOperation.hidden = !message;
    pluginStudioGenerateCancel.hidden = kind !== 'proposal';
    pluginStudioStop.hidden = kind !== 'chat';
}

async function renameDefaultStudioConversation(chatId, requestedTitle) {
    const chatData = chatStore.chats[chatId];
    if (!chatData || chatData.conversationKind !== 'plugin-studio' || chatData.title !== 'New Plugin') return null;
    const response = await fetch(`/api/chats/${encodeURIComponent(chatId)}`, {
        method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: requestedTitle })
    });
    if (!response.ok) return false;
    if (chatStore.chats[chatId] === chatData && chatData.title === 'New Plugin') {
        chatData.title = requestedTitle;
        updateActiveChatTitle();
        renderChatList();
    }
    return true;
}

function studioNavigation(activeView, parent) {
    const nav = studioNode('nav', 'plugin-studio-navigation');
    nav.setAttribute('aria-label', 'Plugin Studio views');
    for (const [view, label, handler] of [
        ['library', 'My Plugins', openPluginLibrary],
        ['workspace', 'Workspace', openStudioWorkspace]
    ]) {
        const button = studioButton(label, 'plugin-studio-tab', handler);
        button.setAttribute('aria-current', activeView === view ? 'page' : 'false');
        if (activeView === view) button.classList.add('active');
        nav.appendChild(button);
    }
    parent.appendChild(nav);
    return nav;
}

const STUDIO_STAGES = ['design', 'implementation', 'testing', 'review', 'release'];
function setPluginStudioStage(stage, { focus = false } = {}) {
    if (!STUDIO_STAGES.includes(stage)) return;
    studioWorkspaceStage = stage;
    for (const name of STUDIO_STAGES) {
        const button = document.querySelector(`[data-studio-stage="${name}"]`);
        const panel = document.getElementById(`pluginStage${name[0].toUpperCase()}${name.slice(1)}`);
        if (!button || !panel) continue;
        const selected = name === stage;
        button.setAttribute('aria-selected', String(selected));
        button.tabIndex = selected ? 0 : -1;
        panel.hidden = !selected;
        if (focus && selected) button.focus();
    }
}

function setPluginStudioImplementationTab(tab, { focus = false } = {}) {
    if (!['overview', 'manifest', 'definition', 'interface'].includes(tab)) return;
    const requestedTab = [...document.querySelectorAll('[data-studio-implementation-tab]')]
        .find(button => button.dataset.studioImplementationTab === tab);
    if (!requestedTab || requestedTab.hidden) return;
    studioImplementationTab = tab;
    for (const button of document.querySelectorAll('[data-studio-implementation-tab]')) {
        const selected = button.dataset.studioImplementationTab === tab;
        button.setAttribute('aria-selected', String(selected));
        button.tabIndex = selected ? 0 : -1;
        if (focus && selected) button.focus();
    }
    for (const panel of document.querySelectorAll('[data-studio-implementation-panel]')) {
        panel.hidden = panel.dataset.studioImplementationPanel !== tab;
    }
}

function studioProposalWorkspaceKey(chatId, pluginId, version = null) {
    return `${chatId}\u0000${pluginId || ''}\u0000${version || ''}`;
}

function restoreStudioProposalForWorkspace(chatId, pluginId, version = null) {
    const key = studioProposalWorkspaceKey(chatId, pluginId, version);
    if (currentStudioProposal && currentStudioProposal.workspaceKey !== key) clearStudioProposal({ forget: false });
    const proposal = studioProposalsByWorkspace.get(key);
    if (proposal && currentStudioProposal !== proposal) showStudioProposal(proposal);
}

function syncStudioGenerationReuseButton(chatId) {
    const target = currentStudioDraftTarget?.chatId === chatId && !currentStudioDraftTarget.loading ? currentStudioDraftTarget : null;
    const key = studioProposalWorkspaceKey(chatId, target?.pluginId || null, target?.version || null);
    pluginStudioReuseGenerationInstruction.disabled = !previousStudioGenerationInstructions.has(key);
}

function installStudioTabNavigation(container, selector, activate) {
    container?.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const tabs = [...container.querySelectorAll(selector)];
        const current = tabs.indexOf(document.activeElement);
        if (current < 0 || !tabs.length) return;
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 :
            (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        activate(tabs[next].dataset.studioStage || tabs[next].dataset.studioImplementationTab, { focus: true });
    });
}

pluginStudioStages?.addEventListener('click', event => {
    const button = event.target.closest('[data-studio-stage]');
    if (button) setPluginStudioStage(button.dataset.studioStage);
});
installStudioTabNavigation(pluginStudioStages, '[data-studio-stage]', setPluginStudioStage);
document.querySelectorAll('[data-go-studio-stage]').forEach(button => button.addEventListener('click', () =>
    setPluginStudioStage(button.dataset.goStudioStage)));
const studioImplementationTabs = document.querySelector('.plugin-studio-subtabs');
studioImplementationTabs?.addEventListener('click', event => {
    const button = event.target.closest('[data-studio-implementation-tab]');
    if (button) setPluginStudioImplementationTab(button.dataset.studioImplementationTab);
});
installStudioTabNavigation(studioImplementationTabs, '[data-studio-implementation-tab]', setPluginStudioImplementationTab);

function createNewPluginConversation() { void createConversation('plugin-studio'); }

function renderPluginCreateForm(chatId, parent, retryPluginId = null, defaults = {}) {
    const form = studioNode('form', 'plugin-studio-form');
    const title = studioNode('h2', '', retryPluginId ? 'Create initial draft' : 'Create private plugin');
    const nameLabel = studioNode('label', '', 'Plugin name');
    const name = studioNode('input'); name.required = true; name.maxLength = 80; name.autocomplete = 'off';
    name.value = defaults.name || '';
    const descriptionLabel = studioNode('label', '', 'Description');
    const description = studioNode('textarea'); description.rows = 2; description.maxLength = 500;
    description.value = defaults.description || '';
    const interactionLabel = studioNode('label', '', 'Interaction type');
    const interaction = studioNode('select');
    for (const [value, label] of [['hybrid', 'Hybrid'], ['interactive', 'Interactive'], ['tool', 'Tool']]) {
        const option = studioNode('option', '', label); option.value = value; interaction.appendChild(option);
    }
    interaction.value = defaults.interaction || 'hybrid';
    interactionLabel.appendChild(interaction);
    const submit = studioNode('button', '', retryPluginId ? 'Create initial Draft' : 'Create plugin and Draft'); submit.type = 'submit';
    const localStatus = studioNode('p', 'plugin-editor-status'); localStatus.setAttribute('role', 'status');
    nameLabel.appendChild(name); descriptionLabel.appendChild(description);
    form.append(title, nameLabel, descriptionLabel, interactionLabel, submit, localStatus);
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const cleanName = name.value.trim(), cleanDescription = description.value.trim();
        if (!cleanName) { localStatus.textContent = 'Enter a plugin name.'; return; }
        submit.disabled = true; localStatus.textContent = 'Saving private Draft…';
        let pluginId = retryPluginId;
        try {
            if (!pluginId) {
                const created = await pluginApi('/api/plugin-studio/plugins', { method: 'POST', body: JSON.stringify({
                    name: cleanName, description: cleanDescription, developmentChatId: chatId
                }) });
                pluginId = created.pluginId;
            }
            const manifest = { manifestVersion: 1, pluginId, version: '1.0.0', apiVersion: '1',
                name: cleanName, description: cleanDescription, entryPoint: 'plugin/v1', runtime: { kind: 'declarative' },
                interaction: interaction.value,
                inputSchema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
                outputSchema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
                permissions: { network: [], filesystem: [], database: [] } };
            await pluginApi(`/api/plugin-studio/plugins/${encodeURIComponent(pluginId)}/versions`, { method: 'POST',
                body: JSON.stringify({ manifest, definition: { definitionVersion: 1, outputs: {} } }) });
            selectedStudioPlugins.set(chatId, pluginId);
            const renamed = await renameDefaultStudioConversation(chatId, cleanName);
            studioApiStatus(renamed === false
                ? 'Draft created. The conversation title could not be updated; rename it manually if desired.'
                : 'Draft created. Edit its manifest and declarative definition below.', renamed === false);
            await renderPluginStudioConversation(chatId);
        } catch (error) {
            if (pluginId && !retryPluginId) {
                studioApiStatus(`Plugin identity was saved; its initial Draft was not (${error.code || 'request failed'}). Retry below.`, true);
                parent.replaceChildren();
                renderPluginCreateForm(chatId, parent, pluginId, { name: cleanName, description: cleanDescription });
            } else {
                localStatus.textContent = error.code === 'PLUGIN_STUDIO_CONVERSATION_REQUIRED'
                    ? 'This Plugin Studio conversation could not be verified.' : `Could not save the Draft (${error.code || 'request failed'}).`;
                submit.disabled = false;
            }
        }
    });
    parent.appendChild(form);
}

function renderPluginVersionEditor(chatId, plugin, overview, manifestParent, definitionParent, versionInfo, version, sequence) {
    const state = versionInfo.lifecycleState;
    const immutable = state !== 'Draft';
    const metadata = studioNode('div', 'plugin-version-metadata');
    metadata.append(studioNode('p', '', `Version ${versionInfo.version} · ${versionInfo.runtimeKind} · ${state}`));
    metadata.append(studioNode('p', 'plugin-hash-line', `Manifest SHA-256 ${versionInfo.manifestHash}`));
    metadata.append(studioNode('p', 'plugin-hash-line', `Definition SHA-256 ${versionInfo.definitionHash}`));
    if (immutable) metadata.append(studioNode('p', 'plugin-readonly-note', 'This version is read-only because it has left Draft.'));
    const manifestLabel = studioNode('label', 'plugin-json-label', 'Manifest JSON');
    const localStatus = studioNode('p', 'plugin-editor-status'); localStatus.setAttribute('role', 'status');
    const manifestEditor = studioNode('textarea', 'plugin-json-editor'); manifestEditor.spellcheck = false; manifestEditor.rows = 14;
    manifestEditor.value = JSON.stringify(versionInfo.manifest, null, 2); manifestEditor.readOnly = immutable;
    const definitionLabel = studioNode('label', 'plugin-json-label', 'Declarative definition JSON');
    const definitionEditor = studioNode('textarea', 'plugin-json-editor'); definitionEditor.spellcheck = false; definitionEditor.rows = 18;
    definitionEditor.value = JSON.stringify(versionInfo.definition, null, 2); definitionEditor.readOnly = immutable;
    manifestLabel.appendChild(manifestEditor); definitionLabel.appendChild(definitionEditor);
    overview.append(metadata);
    const interactionLabel = studioNode('label', 'plugin-interaction-label', 'Interaction type');
    const interactionSelect = studioNode('select', 'plugin-interaction-select');
    const legacy = studioNode('option', '', 'Legacy / unspecified'); legacy.value = ''; interactionSelect.appendChild(legacy);
    for (const [value, label] of [['interactive', 'Interactive'], ['tool', 'Tool'], ['hybrid', 'Hybrid']]) {
        const option = studioNode('option', '', label); option.value = value; interactionSelect.appendChild(option);
    }
    interactionSelect.value = versionInfo.manifest.interaction || '';
    interactionSelect.disabled = immutable;
    const interactionStatus = studioNode('p', 'plugin-editor-status', versionInfo.manifest.interaction
        ? `Classification: ${versionInfo.manifest.interaction}. This describes intended interaction only; it grants no permissions.`
        : 'Legacy / unspecified. Existing classification is preserved until you choose and save one.');
    interactionSelect.addEventListener('change', () => {
        try {
            const manifest = JSON.parse(manifestEditor.value);
            if (interactionSelect.value) manifest.interaction = interactionSelect.value;
            else delete manifest.interaction;
            manifestEditor.value = JSON.stringify(manifest, null, 2);
            interactionStatus.textContent = `Unsaved classification: ${interactionSelect.value || 'Legacy / unspecified'}. Use Save Draft to persist it.`;
            refreshStudioInterfaceTab(interactionSelect.value, versionInfo.definition?.ui);
        } catch { interactionStatus.textContent = 'Manifest JSON is invalid; correct it before changing the classification.'; }
    });
    interactionLabel.appendChild(interactionSelect);
    overview.append(interactionLabel, interactionStatus);
    pluginStudioUiEditor.value = versionInfo.definition?.ui ? JSON.stringify(versionInfo.definition.ui, null, 2) : '';
    pluginStudioUiEditor.readOnly = immutable;
    pluginStudioUiSave.hidden = immutable;
    pluginStudioUiStatus.textContent = immutable ? 'Immutable versions are read-only.' : 'Optional. Leave blank to keep this version without custom interface metadata.';
    refreshStudioInterfaceTab(versionInfo.manifest.interaction, versionInfo.definition?.ui);
    pluginStudioUiSave.onclick = async () => {
        if (immutable) return;
        let manifest, definition;
        try { manifest = JSON.parse(manifestEditor.value); } catch { pluginStudioUiStatus.textContent = 'Manifest JSON is invalid.'; return; }
        try { definition = JSON.parse(definitionEditor.value); } catch { pluginStudioUiStatus.textContent = 'Declarative definition JSON is invalid.'; return; }
        try {
            const uiText = pluginStudioUiEditor.value.trim();
            if (uiText) definition.ui = JSON.parse(uiText); else delete definition.ui;
        } catch { pluginStudioUiStatus.textContent = 'Interface JSON is invalid.'; return; }
        pluginStudioUiSave.disabled = true; pluginStudioUiStatus.textContent = 'Validating and saving interface metadata…';
        try {
            await pluginApi(`/api/plugin-studio/plugins/${encodeURIComponent(plugin.pluginId)}/versions/${encodeURIComponent(version)}`,
                { method: 'PATCH', body: JSON.stringify({ manifest, definition }) });
            if (sequence !== studioRenderSequence || chatStore.activeChatId !== chatId) return;
            pluginStudioUiStatus.textContent = 'Interface metadata saved and validated. It is not rendered or invoked.';
            renderedStudioWorkspaceChatId = null;
            await renderPluginStudioConversation(chatId, plugin.pluginId, version);
        } catch (error) {
            pluginStudioUiStatus.textContent = `Interface metadata was not saved (${error.code || 'validation failed'}).`;
            pluginStudioUiSave.disabled = false;
        }
    };
    manifestParent.replaceChildren(manifestLabel);
    definitionParent.replaceChildren(definitionLabel);
    overview.appendChild(localStatus);
    if (!immutable) {
        const actions = studioNode('div', 'plugin-editor-actions');
        const save = studioButton('Save Draft', '', async () => {
            if (activeStudioProposalGeneration?.chatId === chatId && activeStudioProposalGeneration.workspacePluginId === plugin.pluginId) {
                activeStudioProposalGeneration.controller.abort();
            }
            let manifest, definition;
            try { manifest = JSON.parse(manifestEditor.value); } catch { localStatus.textContent = 'Manifest JSON is invalid.'; manifestEditor.focus(); return; }
            try { definition = JSON.parse(definitionEditor.value); } catch { localStatus.textContent = 'Definition JSON is invalid.'; definitionEditor.focus(); return; }
            save.disabled = true; localStatus.textContent = 'Validating and saving Draft…';
            try {
                await pluginApi(`/api/plugin-studio/plugins/${encodeURIComponent(plugin.pluginId)}/versions/${encodeURIComponent(version)}`,
                    { method: 'PATCH', body: JSON.stringify({ manifest, definition }) });
                if (sequence !== studioRenderSequence || chatStore.activeChatId !== chatId) return;
                localStatus.textContent = 'Draft saved and structurally validated.';
                renderedStudioWorkspaceChatId = null;
                await renderPluginStudioConversation(chatId, plugin.pluginId, version);
            } catch (error) {
                localStatus.textContent = error.code === 'PLUGIN_INVALID_MANIFEST' ? 'Manifest or definition does not match the supported schema.' :
                    `Draft was not saved (${error.code || 'request failed'}).`;
                save.disabled = false;
            }
        });
        actions.appendChild(save); overview.appendChild(actions);
    }
}

function refreshStudioInterfaceTab(interaction, ui) {
    const proposal = currentStudioProposal;
    const effectiveInteraction = proposal?.manifest?.interaction || interaction;
    const proposalUi = proposal?.definition?.ui;
    const eligible = ['interactive', 'hybrid'].includes(effectiveInteraction);
    const previewing = !!proposal && !!proposalUi && studioProposalPreviewModes.ui === 'proposal';
    pluginStudioInterfaceTab.hidden = !eligible;
    if (!eligible && studioImplementationTab === 'interface') setPluginStudioImplementationTab('overview');
    const previewButton = document.querySelector('[data-studio-draft-mode="ui"]');
    if (previewButton) previewButton.hidden = !proposal || !proposalUi || !eligible;
    if (pluginStudioProposalUi) {
        pluginStudioProposalUi.textContent = proposalUi ? JSON.stringify(proposalUi, null, 2) : '';
        pluginStudioProposalUi.hidden = !previewing;
    }
    if (pluginStudioUiEditor) pluginStudioUiEditor.hidden = previewing;
    if (pluginStudioUiSave) pluginStudioUiSave.hidden = !eligible || previewing || currentStudioDraftTarget?.lifecycleState !== 'Draft';
}

async function renderPluginStudioConversation(chatId, requestedPluginId, requestedVersion) {
    const sequence = ++studioRenderSequence;
    currentStudioDraftTarget = { chatId, loading: true };
    pluginStudioImplementationContent.replaceChildren();
    pluginStudioManifestEditor.replaceChildren(); pluginStudioDefinitionEditor.replaceChildren();
    pluginWorkspaceName.textContent = chatStore.chats[chatId]?.title || 'New Plugin';
    pluginWorkspaceMetadata.textContent = 'Loading saved plugin details…';
    studioApiStatus('Loading the private plugin workspace…');
    try {
        const rows = await pluginApi('/api/plugin-studio/plugins');
        if (sequence !== studioRenderSequence || chatStore.activeChatId !== chatId) return;
        const grouped = new Map();
        for (const row of rows) {
            if (row.developmentChatId !== chatId) continue;
            if (!grouped.has(row.pluginId)) grouped.set(row.pluginId, { pluginId: row.pluginId, name: row.name,
                description: row.description, visibility: row.visibility, developmentChatId: row.developmentChatId,
            activeVersion: row.activeVersion, interaction: row.interaction || null, versions: [] });
            if (row.version) grouped.get(row.pluginId).versions.push(row);
        }
        const plugins = [...grouped.values()];
        for (const plugin of plugins) plugin.versions.sort((a, b) => String(b.versionCreatedAt || '').localeCompare(String(a.versionCreatedAt || '')));
        studioApiStatus('Design discussion and proposal generation are separate. Generation uses this conversation’s saved requirements.');
        const overview = pluginStudioImplementationContent;
        if (!plugins.length) {
            currentStudioDraftTarget = null;
            pluginStudioGenerationInteraction.value = 'hybrid';
            pluginWorkspaceName.textContent = chatStore.chats[chatId]?.title || 'New Plugin';
            pluginWorkspaceMetadata.textContent = 'No saved plugin version yet.';
            const intro = studioNode('p', 'plugin-studio-empty-draft', 'Create a private Draft here, or discuss requirements in Design first.');
            overview.appendChild(intro);
            renderPluginCreateForm(chatId, overview);
            renderedStudioWorkspaceChatId = chatId;
            syncStudioGenerationReuseButton(chatId);
            restoreStudioProposalForWorkspace(chatId, null);
            return;
        }
        const chosenId = requestedPluginId || selectedStudioPlugins.get(chatId) || plugins[0].pluginId;
        selectedStudioPlugins.set(chatId, chosenId);
        const plugin = await pluginApi(`/api/plugin-studio/plugins/${encodeURIComponent(chosenId)}`);
        if (sequence !== studioRenderSequence || chatStore.activeChatId !== chatId) return;
        pluginWorkspaceName.textContent = plugin.name;
        if (!plugin.versions.length) {
            pluginStudioGenerationInteraction.value = 'hybrid';
            currentStudioDraftTarget = { chatId, pluginId: plugin.pluginId, noDraft: true };
            pluginWorkspaceMetadata.textContent = 'Draft identity · no version saved';
            overview.appendChild(studioNode('p', 'plugin-description', plugin.description || 'No description'));
            renderPluginCreateForm(chatId, overview, plugin.pluginId, plugin);
            renderedStudioWorkspaceChatId = chatId;
            syncStudioGenerationReuseButton(chatId);
            restoreStudioProposalForWorkspace(chatId, plugin.pluginId, null);
            return;
        }
        const versionToolbar = studioNode('div', 'plugin-version-toolbar');
        versionToolbar.appendChild(studioNode('h3', '', 'Saved Draft and version history'));
        versionToolbar.appendChild(studioButton('New Draft Version', '', async event => {
            const button = event.currentTarget; button.disabled = true;
            if (activeStudioProposalGeneration?.chatId === chatId && activeStudioProposalGeneration.workspacePluginId === plugin.pluginId) {
                activeStudioProposalGeneration.controller.abort();
            }
            try {
                const latest = plugin.versions[0];
                const previous = await pluginApi(`/api/plugin-studio/plugins/${encodeURIComponent(plugin.pluginId)}/versions/${encodeURIComponent(latest.version)}`);
                const match = /^(\d+)\.(\d+)\.(\d+)(?:-.+)?$/.exec(latest.version);
                if (!match) throw new Error('VERSION_FORMAT_UNSUPPORTED');
                const next = `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
                const manifest = { ...previous.manifest, version: next };
                await pluginApi(`/api/plugin-studio/plugins/${encodeURIComponent(plugin.pluginId)}/versions`,
                    { method: 'POST', body: JSON.stringify({ manifest, definition: previous.definition }) });
                selectedStudioPlugins.set(chatId, plugin.pluginId);
                renderedStudioWorkspaceChatId = null;
                await renderPluginStudioConversation(chatId, plugin.pluginId, next);
            } catch (error) {
                if (sequence === studioRenderSequence) { studioApiStatus(`Could not create Draft (${error.code || error.message || 'request failed'}).`, true); button.disabled = false; }
            }
        }));
        const history = studioNode('div', 'plugin-version-history');
        for (const item of plugin.versions) {
            const button = studioButton(`${item.version} · ${item.lifecycleState} · ${item.runtimeKind}`, 'plugin-version-choice', () => {
                if (activeStudioProposalGeneration?.chatId === chatId && activeStudioProposalGeneration.workspaceVersion !== item.version) {
                    activeStudioProposalGeneration.controller.abort();
                }
                renderedStudioWorkspaceChatId = null;
                void renderPluginStudioConversation(chatId, plugin.pluginId, item.version);
            });
            if (item.version === (requestedVersion || plugin.versions[0].version)) button.classList.add('selected');
            history.appendChild(button);
        }
        versionToolbar.appendChild(history); overview.appendChild(studioNode('p', 'plugin-description', plugin.description || 'No description'));
        overview.appendChild(versionToolbar);
        const version = requestedVersion || plugin.versions[0].version;
        const versionInfo = await pluginApi(`/api/plugin-studio/plugins/${encodeURIComponent(plugin.pluginId)}/versions/${encodeURIComponent(version)}`);
        if (sequence !== studioRenderSequence || chatStore.activeChatId !== chatId) return;
        currentStudioDraftTarget = { chatId, pluginId: plugin.pluginId, version: versionInfo.version,
            lifecycleState: versionInfo.lifecycleState, interaction: versionInfo.manifest.interaction || null,
            definition: versionInfo.definition };
        pluginStudioGenerationInteraction.value = versionInfo.manifest.interaction || 'hybrid';
        pluginWorkspaceMetadata.textContent = `Version ${versionInfo.version} · ${versionInfo.runtimeKind} · ${versionInfo.lifecycleState}`;
        renderPluginVersionEditor(chatId, plugin, overview, pluginStudioManifestEditor, pluginStudioDefinitionEditor,
            versionInfo, version, sequence);
        updateStudioProposalViews();
        renderedStudioWorkspaceChatId = chatId;
        syncStudioGenerationReuseButton(chatId);
        restoreStudioProposalForWorkspace(chatId, plugin.pluginId, versionInfo.version);
    } catch (error) {
        if (sequence !== studioRenderSequence) return;
        renderedStudioWorkspaceChatId = null;
        currentStudioDraftTarget = { chatId, unavailable: true };
        pluginStudioImplementationContent.replaceChildren(studioNode('p', 'plugin-error', `Plugin workspace is unavailable (${error.code || 'request failed'}).`));
        pluginWorkspaceMetadata.textContent = 'Saved plugin details are unavailable.';
        studioApiStatus('The private plugin registry could not be loaded.', true);
    }
}

function groupPluginRows(rows) {
    const grouped = new Map();
    for (const row of rows) {
        if (!grouped.has(row.pluginId)) grouped.set(row.pluginId, { pluginId: row.pluginId, name: row.name,
            description: row.description, visibility: row.visibility, developmentChatId: row.developmentChatId,
            activeVersion: row.activeVersion, versions: [] });
        if (row.version) grouped.get(row.pluginId).versions.push(row);
    }
    for (const plugin of grouped.values()) plugin.versions.sort((a, b) => String(b.versionCreatedAt || '').localeCompare(String(a.versionCreatedAt || '')));
    return [...grouped.values()];
}

async function renderPluginLibrary() {
    const sequence = ++studioLibraryRenderSequence;
    pluginStudioTitle.textContent = 'Plugin Studio';
    pluginStudioContent.replaceChildren(); studioApiStatus('Loading your private plugin library…');
    try {
        const plugins = groupPluginRows(await pluginApi('/api/plugin-studio/plugins'));
        if (sequence !== studioLibraryRenderSequence || studioViewMode !== 'library') return;
        studioApiStatus('Private plugins are visible only to their owner. Test, publish, and activation are not available yet.');
        const toolbar = studioNode('div', 'plugin-studio-toolbar');
        studioNavigation('library', toolbar);
        toolbar.appendChild(studioButton('Create New Plugin', 'primary', createNewPluginConversation));
        pluginStudioContent.appendChild(toolbar);
        if (!plugins.length) { pluginStudioContent.appendChild(studioNode('p', '', 'No private plugins yet. Create a plugin to start a Draft workspace.')); return; }
        const cards = studioNode('div', 'plugin-library-grid');
        for (const plugin of plugins) {
            const card = studioNode('article', 'plugin-library-card');
            card.append(studioNode('h2', '', plugin.name), studioNode('p', '', plugin.description || 'No description'));
            const current = plugin.versions.find(version => version.version === plugin.activeVersion) || plugin.versions[0];
            card.append(studioNode('p', '', `Version: ${current?.version || 'No version'}`),
                studioNode('p', '', `Runtime: ${current?.runtimeKind || 'Not set'}`),
                studioNode('p', '', `Interaction: ${current?.interaction || 'Legacy / unspecified'}`),
                studioNode('p', '', `Status: ${current?.lifecycleState || 'Draft identity'}`));
            const conversation = Object.entries(chatStore.chats).find(([id]) => id === plugin.developmentChatId);
            const navigate = studioButton(conversation ? `Open Workspace: ${conversation[1].title}` : 'Studio conversation unavailable', '', () => {
                if (!conversation) return;
                if (activeStudioProposalGeneration?.chatId === conversation[0] &&
                    activeStudioProposalGeneration.workspacePluginId !== plugin.pluginId) {
                    activeStudioProposalGeneration.controller.abort();
                }
                selectedStudioPlugins.set(conversation[0], plugin.pluginId);
                renderedStudioWorkspaceChatId = null;
                studioViewMode = 'conversation'; chatStore.activeChatId = conversation[0];
                messages = chatStore.chats[conversation[0]].messages;
                globalThis.chatModelSelector?.selectConversation(chatStore.chats[conversation[0]].modelSelection,
                    () => chatStore.activeChatId === conversation[0]);
                renderChatList(); syncConversationView();
            });
            navigate.disabled = !conversation; card.appendChild(navigate);
            const canDelete = !plugin.activeVersion && !plugin.versions.some(version => version.lifecycleState === 'Testing');
            const remove = studioButton('Delete plugin', 'danger', async () => {
                if (!confirm(`Delete the inactive plugin “${plugin.name}”?`)) return;
                remove.disabled = true;
                try { await pluginApi(`/api/plugin-studio/plugins/${encodeURIComponent(plugin.pluginId)}`, { method: 'DELETE' }); await renderPluginLibrary(); }
                catch (error) { studioApiStatus(`Plugin could not be deleted (${error.code || 'request failed'}).`, true); remove.disabled = false; }
            });
            remove.disabled = !canDelete;
            if (!canDelete) remove.title = 'Active or currently testing plugins cannot be deleted.';
            card.appendChild(remove); cards.appendChild(card);
        }
        pluginStudioContent.appendChild(cards);
    } catch (error) {
        if (sequence !== studioLibraryRenderSequence) return;
        pluginStudioContent.replaceChildren(studioNode('p', 'plugin-error', `Plugin library is unavailable (${error.code || 'request failed'}).`));
        studioApiStatus('The private plugin registry could not be loaded.', true);
    }
}

function studioGenerationIsCurrent(generation) {
    return isStudioGenerationVisible(generation) && activeStudioGeneration === generation && !generation.controller.signal.aborted;
}

function isStudioGenerationVisible(generation) {
    return generation.epoch === sessionEpoch && chatStore.chats[generation.chatId] === generation.chat &&
        chatStore.activeChatId === generation.chatId && generation.chat.conversationKind === 'plugin-studio';
}

function appendStudioMessage(role, content, execution = null, responseStatus = null) {
    const item = document.createElement('article');
    item.className = `plugin-studio-message ${role === 'assistant' ? 'assistant' : 'user'}`;
    const label = document.createElement('strong');
    const identity = execution && [execution.provider, execution.model].filter(value => typeof value === 'string' && value).join(' / ');
    label.textContent = role === 'user' ? 'You' : identity ? `Development assistant · ${identity}` : 'Development assistant';
    const body = document.createElement('div');
    body.className = 'plugin-studio-message-content';
    body.textContent = content || '';
    item.append(label, body);
    if (responseStatus && responseStatus !== 'completed') {
        const status = document.createElement('small');
        status.className = 'plugin-studio-message-status';
        status.textContent = `Response status: ${responseStatus}.`;
        item.appendChild(status);
    }
    pluginStudioMessages.appendChild(item);
    return { item, body };
}

function renderStudioHistory(chatId, force = false) {
    const data = chatStore.chats[chatId];
    if (!data || data.conversationKind !== 'plugin-studio') return;
    if (!force && activeStudioGeneration?.chatId === chatId) return;
    if (!force && pluginStudioMessages.dataset.chatId === chatId &&
        Number(pluginStudioMessages.dataset.renderedCount) === data.messages.length) return;
    pluginStudioMessages.replaceChildren();
    pluginStudioMessages.dataset.chatId = chatId;
    pluginStudioMessages.dataset.renderedCount = String(data.messages.length);
    for (const message of data.messages) {
        if (!['user', 'assistant'].includes(message.role)) continue;
        appendStudioMessage(message.role, message.displayContent ?? message.content,
            message.role === 'assistant' ? message.telemetry : null, message.responseStatus);
    }
    pluginStudioMessages.scrollTop = pluginStudioMessages.scrollHeight;
}

function rememberStudioComposerDraft(chatId = chatStore.activeChatId) {
    if (chatId && chatStore.chats[chatId]?.conversationKind === 'plugin-studio') {
        studioComposerDrafts.set(`${sessionEpoch}:${chatId}`, pluginStudioPrompt.value);
    }
}

pluginStudioPrompt?.addEventListener('input', () => rememberStudioComposerDraft());

async function refreshStudioHistory(chatId, generation) {
    const response = await fetch(`/api/chats/${encodeURIComponent(chatId)}/messages`,
        { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) throw new Error(`History HTTP ${response.status}`);
    const snapshot = await readHistorySnapshot(response);
    const data = chatStore.chats[chatId];
    if (!data || generation.epoch !== sessionEpoch || data !== generation.chat) return;
    data.messages = snapshot.messages;
    data.serverRevision = snapshot.serverRevision;
    if (chatStore.activeChatId === chatId) renderStudioHistory(chatId, true);
}

function abortStudioGenerationIfLeaving(chatId) {
    if (activeStudioGeneration && activeStudioGeneration.chatId !== chatId) activeStudioGeneration.controller.abort();
}

async function sendStudioMessage(event) {
    event?.preventDefault();
    const chatId = chatStore.activeChatId;
    const chatData = chatStore.chats[chatId];
    const content = pluginStudioPrompt.value.trim();
    if (!chatId || chatData?.conversationKind !== 'plugin-studio' || !content || activeStudioGeneration || activeStudioProposalGeneration) return;
    if (new TextEncoder().encode(content).length > 65536) {
        pluginStudioInferenceStatus.textContent = 'Message is too large. Keep it under 64 KiB.';
        return;
    }
    const generation = { chatId, chat: chatData, epoch: sessionEpoch, controller: new AbortController() };
    activeStudioGeneration = generation;
    studioOperationChatId = chatId;
    setStudioOperation('Checking the selected local model…', 'chat');
    const userBubble = appendStudioMessage('user', content);
    const assistantBubble = appendStudioMessage('assistant', '');
    assistantBubble.body.classList.add('streaming');
    const originalPrompt = pluginStudioPrompt.value;
    pluginStudioPrompt.value = '';
    rememberStudioComposerDraft(chatId);
    pluginStudioSend.disabled = true;
    pluginStudioStop.hidden = false;
    pluginStudioInferenceStatus.textContent = 'Checking the selected local model…';
    pluginStudioMessages.scrollTop = pluginStudioMessages.scrollHeight;
    let output = '';
    try {
        const response = await fetch('/api/plugin-studio/chat', {
            method: 'POST', credentials: 'same-origin', cache: 'no-store',
            headers: { 'Content-Type': 'application/json' }, signal: generation.controller.signal,
            body: JSON.stringify({ chatId, content, requestId: crypto.randomUUID(),
                modelSelectionRevision: chatData.modelSelectionRevision })
        });
        if (!studioGenerationIsCurrent(generation)) return;
        if (!response.ok) {
            const result = await response.json().catch(() => ({}));
            throw Object.assign(new Error(result.error || 'Plugin Studio inference could not be completed.'), { code: result.code || 'STUDIO_INFERENCE_FAILED' });
        }
        generation.accepted = true;
        let provider = '', model = '';
        try { provider = decodeURIComponent(response.headers.get('X-Chat-Provider') || ''); } catch {}
        try { model = decodeURIComponent(response.headers.get('X-Chat-Model') || ''); } catch {}
        const identity = { provider, model };
        setStudioOperation(`Streaming from ${[provider, model].filter(Boolean).join(' / ') || 'the selected local model'}…`, 'chat');
        assistantBubble.item.querySelector('strong').textContent = `Development assistant · ${[provider, model].filter(Boolean).join(' / ')}`;
        pluginStudioInferenceStatus.textContent = `Streaming from ${[provider, model].filter(Boolean).join(' / ') || 'the selected local model'}…`;
        await readAssistantStream(response.body.getReader(), chunk => {
            if (!studioGenerationIsCurrent(generation)) throw new DOMException('Studio conversation changed', 'AbortError');
            const delta = chunk.choices?.[0]?.delta?.content;
            if (typeof delta === 'string') output += delta;
            assistantBubble.body.textContent = output;
            if (chunk.responseStatus && chunk.responseStatus !== 'completed') {
                assistantBubble.item.dataset.responseStatus = chunk.responseStatus;
            }
            pluginStudioMessages.scrollTop = pluginStudioMessages.scrollHeight;
        });
        if (!studioGenerationIsCurrent(generation)) return;
        assistantBubble.body.classList.remove('streaming');
        pluginStudioInferenceStatus.textContent = 'Response completed and saved in this Plugin Chat.';
        setStudioOperation('Design response completed and saved in this Plugin Chat.');
        assistantBubble.item.dataset.responseStatus = 'completed';
        assistantBubble.item.dataset.executionModel = `${identity.provider} / ${identity.model}`;
    } catch (error) {
        if (generation.epoch !== sessionEpoch || chatStore.chats[chatId] !== chatData) return;
        if (!isStudioGenerationVisible(generation)) return;
        assistantBubble.body.classList.remove('streaming');
        if (generation.controller.signal.aborted || error.name === 'AbortError') {
            assistantBubble.body.textContent = output;
            pluginStudioInferenceStatus.textContent = 'Generation stopped. Any partial response is retained in the conversation.';
            setStudioOperation('Design response stopped. Any partial response is retained in the conversation.');
        } else {
            assistantBubble.item.remove();
            pluginStudioInferenceStatus.textContent = error.message || 'Plugin Studio inference failed.';
            setStudioOperation(error.message || 'Plugin Studio inference failed.');
            if (!generation.accepted && chatStore.activeChatId === chatId && !pluginStudioPrompt.value) {
                pluginStudioPrompt.value = originalPrompt;
                rememberStudioComposerDraft(chatId);
            }
        }
    } finally {
        if (activeStudioGeneration === generation) activeStudioGeneration = null;
        pluginStudioSend.disabled = false;
        if (studioOperationChatId === chatId) {
            if (chatStore.activeChatId !== chatId) { setStudioOperation(''); studioOperationChatId = null; }
            else setStudioOperation(pluginStudioOperationStatus.textContent);
        }
        if (generation.epoch === sessionEpoch && chatStore.chats[chatId] === chatData) {
            try { await refreshStudioHistory(chatId, generation); }
            catch { renderStudioHistory(chatId, true); }
        }
    }
}

function clearStudioProposal({ forget = true } = {}) {
    if (forget && currentStudioProposal?.workspaceKey) studioProposalsByWorkspace.delete(currentStudioProposal.workspaceKey);
    currentStudioProposal = null;
    pluginStudioProposalReview.hidden = true;
    pluginStudioProposalProvenance.textContent = '';
    pluginStudioProposalManifest.textContent = '';
    pluginStudioProposalDefinition.textContent = '';
    pluginStudioProposalStatus.textContent = 'No unapplied proposal. The saved Draft remains available below.';
    for (const kind of ['manifest', 'definition', 'ui']) studioProposalPreviewModes[kind] = 'draft';
    updateStudioProposalViews();
}

function updateStudioProposalViews() {
    const proposal = currentStudioProposal;
    pluginStudioProposalReview.hidden = !proposal;
    for (const kind of ['manifest', 'definition']) {
        const preview = document.getElementById(`pluginStudioProposal${kind[0].toUpperCase()}${kind.slice(1)}`);
        const editor = document.getElementById(kind === 'manifest' ? 'pluginStudioManifestEditor' : 'pluginStudioDefinitionEditor');
        const toggle = document.querySelector(`[data-studio-draft-mode="${kind}"]`);
        const hasDraft = !!editor?.childElementCount;
        const showingProposal = !!proposal && studioProposalPreviewModes[kind] === 'proposal';
        if (preview) preview.hidden = !showingProposal;
        if (editor) editor.hidden = showingProposal;
        if (toggle) {
            toggle.hidden = !proposal || !hasDraft;
            toggle.textContent = showingProposal ? `Edit saved Draft ${kind}` : `Preview generated ${kind}`;
        }
    }
    refreshStudioInterfaceTab(currentStudioDraftTarget?.interaction, currentStudioDraftTarget?.definition?.ui);
}

document.querySelectorAll('[data-studio-draft-mode]').forEach(button => button.addEventListener('click', () => {
    const kind = button.dataset.studioDraftMode;
    if (!['manifest', 'definition', 'ui'].includes(kind) || !currentStudioProposal) return;
    if (kind === 'ui') {
        studioProposalPreviewModes.ui = studioProposalPreviewModes.ui === 'proposal' ? 'draft' : 'proposal';
        refreshStudioInterfaceTab(currentStudioDraftTarget?.interaction, currentStudioDraftTarget?.definition?.ui);
        return;
    }
    studioProposalPreviewModes[kind] = studioProposalPreviewModes[kind] === 'proposal' ? 'draft' : 'proposal';
    updateStudioProposalViews();
}));

function showStudioProposal(proposal) {
    proposal.workspaceKey ||= studioProposalWorkspaceKey(proposal.chatId, proposal.workspacePluginId, proposal.workspaceVersion);
    currentStudioProposal = proposal;
    studioProposalsByWorkspace.set(proposal.workspaceKey, proposal);
    studioProposalPreviewModes.manifest = 'proposal';
    studioProposalPreviewModes.definition = 'proposal';
    studioProposalPreviewModes.ui = 'proposal';
    pluginStudioProposalTitle.textContent = proposal.manifest.name;
    pluginStudioProposalDescription.textContent = proposal.manifest.description;
    pluginStudioProposalInteraction.textContent = `Interaction classification: ${proposal.manifest.interaction}. This does not grant permissions or enable execution.`;
    const provenance = proposal.provenance;
    pluginStudioProposalProvenance.textContent = provenance
        ? `Generated by ${provenance.providerId} / ${provenance.modelIdentity} · ${provenance.structuredOutputMode === 'json_schema' ? 'JSON Schema constrained' : 'JSON object mode'}`
        : 'Generation provenance is unavailable; do not apply this proposal.';
    pluginStudioProposalApply.disabled = !provenance;
    pluginStudioProposalValidation.textContent = proposal.structuralValidation.message;
    pluginStudioProposalManifest.textContent = JSON.stringify(proposal.manifest, null, 2);
    pluginStudioProposalDefinition.textContent = JSON.stringify(proposal.definition, null, 2);
    if (pluginStudioProposalUi) pluginStudioProposalUi.textContent = proposal.definition.ui ? JSON.stringify(proposal.definition.ui, null, 2) : '';
    refreshStudioInterfaceTab(proposal.manifest.interaction, proposal.definition.ui);
    pluginStudioProposalStatus.textContent = 'Unapplied proposal. The saved Draft has not changed.';
    updateStudioProposalViews();
}

async function generateStudioProposal() {
    const chatId = chatStore.activeChatId;
    const chatData = chatStore.chats[chatId];
    const submittedInstruction = pluginStudioGenerationInstruction.value.trim();
    const baseInstruction = submittedInstruction ||
        'Generate a structured plugin proposal from the requirements and decisions recorded in this Plugin Studio conversation. Preserve the intent of the current Draft when updating it. Return only a proposal supported by the available declarative runtime.';
    const interaction = ['interactive', 'tool', 'hybrid'].includes(pluginStudioGenerationInteraction?.value)
        ? pluginStudioGenerationInteraction.value : 'hybrid';
    const instruction = `${baseInstruction}\n\nRequested interaction classification: ${interaction}. Treat this only as intended interaction metadata; it grants no permissions, execution rights, or activation.`;
    if (!chatId || chatData?.conversationKind !== 'plugin-studio' || activeStudioGeneration || activeStudioProposalGeneration) return;
    const target = currentStudioDraftTarget?.chatId === chatId ? currentStudioDraftTarget : null;
    if (target?.loading || target?.unavailable || target?.noDraft || target?.lifecycleState && target.lifecycleState !== 'Draft') {
        pluginStudioProposalStatus.textContent = target?.loading ? 'Wait for the current plugin workspace to finish loading.' :
            target?.noDraft ? 'Create a Draft version in this plugin before generating a proposal for it.' :
                target?.lifecycleState ? 'This version is immutable. Select or create a Draft version first.' : 'The current workspace must load before generating a proposal.';
        return;
    }
    const generation = { chatId, chat: chatData, workspacePluginId: target?.pluginId || null,
        workspaceVersion: target?.version || null,
        selectionRevision: chatData.modelSelectionRevision,
        epoch: sessionEpoch, controller: new AbortController() };
    activeStudioProposalGeneration = generation;
    studioOperationChatId = chatId;
    setStudioOperation('Generating and structurally validating a proposal…', 'proposal');
    pluginStudioGenerate.disabled = true;
    pluginStudioGenerateCancel.hidden = false;
    pluginStudioProposalStatus.textContent = 'Generating and structurally validating a proposal…';
    try {
        const response = await pluginApi('/api/plugin-studio/generate', { method: 'POST', signal: generation.controller.signal,
        body: JSON.stringify({ chatId, instruction, requestId: crypto.randomUUID(), modelSelectionRevision: chatData.modelSelectionRevision,
                interaction,
                ...(target?.pluginId ? { targetPluginId: target.pluginId, targetVersion: target.version } : {}) }) });
        if (activeStudioProposalGeneration !== generation || !isStudioGenerationVisible(generation)) return;
        const currentWorkspace = currentStudioDraftTarget?.chatId === chatId ? currentStudioDraftTarget : null;
        if ((selectedStudioPlugins.get(chatId) || null) !== generation.workspacePluginId ||
            (generation.workspacePluginId && currentWorkspace?.version !== generation.workspaceVersion)) {
            void pluginApi(`/api/plugin-studio/proposals/${encodeURIComponent(response.proposalId)}/discard`, { method: 'POST' }).catch(() => {});
            pluginStudioProposalStatus.textContent = 'The selected plugin workspace changed during generation. The proposal was discarded.';
            setStudioOperation(pluginStudioProposalStatus.textContent);
            return;
        }
        if (chatData.modelSelectionRevision !== generation.selectionRevision ||
            response.provenance?.modelSelectionRevision !== generation.selectionRevision) {
            void pluginApi(`/api/plugin-studio/proposals/${encodeURIComponent(response.proposalId)}/discard`, { method: 'POST' }).catch(() => {});
            pluginStudioProposalStatus.textContent = 'The selected model changed during generation. The proposal was discarded.';
            setStudioOperation(pluginStudioProposalStatus.textContent);
            return;
        }
        showStudioProposal({ ...response, chatId, workspacePluginId: generation.workspacePluginId,
            workspaceVersion: generation.workspaceVersion,
            baseModelSelectionRevision: generation.selectionRevision });
        pluginStudioProposalStatus.textContent = 'Proposal ready for review. It has not been executed or tested.';
        setStudioOperation('Proposal ready in Implementation. It is not applied, executed, or tested.');
        previousStudioGenerationInstructions.set(studioProposalWorkspaceKey(chatId,
            generation.workspacePluginId, generation.workspaceVersion), instruction);
        syncStudioGenerationReuseButton(chatId);
        if (submittedInstruction && pluginStudioGenerationInstruction.value.trim() === submittedInstruction) {
            pluginStudioGenerationInstruction.value = '';
        }
    } catch (error) {
        if (!isStudioGenerationVisible(generation)) return;
        pluginStudioProposalStatus.textContent = generation.controller.signal.aborted
            ? 'Generation cancelled. The saved Draft was not changed.'
            : `Proposal was not created (${error.code || 'request failed'}). The saved Draft was not changed.`;
        setStudioOperation(pluginStudioProposalStatus.textContent);
    } finally {
        if (activeStudioProposalGeneration === generation) activeStudioProposalGeneration = null;
        pluginStudioGenerate.disabled = false;
        if (studioOperationChatId === chatId) {
            if (chatStore.activeChatId !== chatId) { setStudioOperation(''); studioOperationChatId = null; }
            else setStudioOperation(pluginStudioOperationStatus.textContent);
        }
        if (generation.epoch === sessionEpoch && chatStore.chats[chatId] === chatData) {
            try { await refreshStudioHistory(chatId, generation); } catch { /* A failed generation leaves the prior history available. */ }
        }
    }
}

async function applyStudioProposal() {
    const proposal = currentStudioProposal;
    if (!proposal || proposal.chatId !== chatStore.activeChatId ||
        chatStore.chats[proposal.chatId]?.modelSelectionRevision !== proposal.baseModelSelectionRevision ||
        !window.confirm('Apply this structurally validated proposal to the Draft? This will save the manifest and definition, but will not execute or test them.')) return;
    pluginStudioProposalApply.disabled = true;
    pluginStudioProposalDiscard.disabled = true;
    pluginStudioProposalValidation.textContent = 'Rechecking ownership, selection, and Draft version before atomic save…';
    try {
        const result = await pluginApi(`/api/plugin-studio/proposals/${encodeURIComponent(proposal.proposalId)}/apply`, { method: 'POST' });
        clearStudioProposal();
        selectedStudioPlugins.set(proposal.chatId, result.pluginId);
        pluginStudioProposalStatus.textContent = result.created
            ? 'Private plugin and Draft created from the reviewed proposal. No execution or testing occurred.'
            : 'Draft updated from the reviewed proposal. No execution or testing occurred.';
        await renderPluginStudioConversation(proposal.chatId, result.pluginId, result.version);
    } catch (error) {
        pluginStudioProposalValidation.textContent = `Proposal was not applied (${error.code || 'request failed'}). The saved Draft was preserved.`;
    } finally {
        pluginStudioProposalApply.disabled = false;
        pluginStudioProposalDiscard.disabled = false;
    }
}

async function discardStudioProposal() {
    const proposal = currentStudioProposal;
    if (!proposal) return;
    pluginStudioProposalApply.disabled = true;
    pluginStudioProposalDiscard.disabled = true;
    try {
        await pluginApi(`/api/plugin-studio/proposals/${encodeURIComponent(proposal.proposalId)}/discard`, { method: 'POST' });
        clearStudioProposal();
        pluginStudioProposalStatus.textContent = 'Proposal discarded. The saved Draft was not changed.';
    } catch (error) {
        pluginStudioProposalValidation.textContent = `Proposal could not be discarded (${error.code || 'request failed'}).`;
    } finally {
        pluginStudioProposalApply.disabled = false;
        pluginStudioProposalDiscard.disabled = false;
    }
}

pluginStudioComposer?.addEventListener('submit', event => { void sendStudioMessage(event); });
pluginStudioGenerate?.addEventListener('click', () => { void generateStudioProposal(); });
pluginStudioReuseGenerationInstruction?.addEventListener('click', () => {
    const chatId = chatStore.activeChatId;
    const target = currentStudioDraftTarget?.chatId === chatId && !currentStudioDraftTarget.loading ? currentStudioDraftTarget : null;
    const key = studioProposalWorkspaceKey(chatId, target?.pluginId || null, target?.version || null);
    const previous = previousStudioGenerationInstructions.get(key);
    if (typeof previous !== 'string') return;
    pluginStudioGenerationInstruction.value = previous;
    pluginStudioGenerationInstruction.focus();
});
pluginStudioGenerateCancel?.addEventListener('click', () => {
    setStudioOperation('Cancelling proposal generation…', 'proposal');
    activeStudioProposalGeneration?.controller.abort();
});
pluginStudioProposalApply?.addEventListener('click', () => { void applyStudioProposal(); });
pluginStudioProposalDiscard?.addEventListener('click', () => { void discardStudioProposal(); });
pluginStudioStop?.addEventListener('click', () => {
    if (activeStudioGeneration) {
        pluginStudioInferenceStatus.textContent = 'Stopping generation…';
        setStudioOperation('Stopping Design response…', 'chat');
        activeStudioGeneration.controller.abort();
    }
});

function syncConversationView() {
    const active = chatStore.chats[chatStore.activeChatId];
    if (studioOperationChatId && studioOperationChatId !== chatStore.activeChatId) {
        setStudioOperation('');
        studioOperationChatId = null;
    }
    abortStudioGenerationIfLeaving(active?.conversationKind === 'plugin-studio' ? chatStore.activeChatId : null);
    if (activeStudioProposalGeneration && activeStudioProposalGeneration.chatId !== chatStore.activeChatId) activeStudioProposalGeneration.controller.abort();
    if (currentStudioProposal && currentStudioProposal.chatId !== chatStore.activeChatId) clearStudioProposal({ forget: false });
    if (active?.conversationKind === 'plugin-studio' && studioViewMode !== 'library') studioViewMode = 'conversation';
    if (studioViewMode === 'library' || studioViewMode === 'workspace' || active?.conversationKind === 'plugin-studio') {
        chat.hidden = true; pluginStudioView.hidden = false; chatFooter.hidden = true;
        if (studioViewMode === 'library') {
            pluginStudioContent.hidden = false;
            pluginStudioConversation.hidden = true;
            pluginStudioTitle.textContent = 'Plugin Studio';
            if (chatModelPickerHome && chatModelPicker && chatModelPicker.parentElement !== chatModelPickerHome) chatModelPickerHome.appendChild(chatModelPicker);
            void renderPluginLibrary();
        } else if (studioViewMode === 'workspace' && active?.conversationKind !== 'plugin-studio') {
            pluginStudioContent.hidden = false;
            pluginStudioConversation.hidden = true;
            pluginStudioTitle.textContent = 'Workspace';
            if (chatModelPickerHome && chatModelPicker && chatModelPicker.parentElement !== chatModelPickerHome) chatModelPickerHome.appendChild(chatModelPicker);
            renderStudioWorkspaceLanding();
        } else {
            if (studioPromptChatId !== chatStore.activeChatId) {
                rememberStudioComposerDraft(studioPromptChatId);
                studioPromptChatId = chatStore.activeChatId;
                pluginStudioPrompt.value = studioComposerDrafts.get(`${sessionEpoch}:${studioPromptChatId}`) || '';
            }
            pluginStudioContent.hidden = true;
            pluginStudioTitle.textContent = 'Plugin Studio';
            if (studioModelSlot && chatModelPicker && chatModelPicker.parentElement !== studioModelSlot) studioModelSlot.appendChild(chatModelPicker);
            pluginStudioConversation.hidden = false;
            renderStudioHistory(chatStore.activeChatId);
            if (renderedStudioWorkspaceChatId !== chatStore.activeChatId && renderingStudioWorkspaceChatId !== chatStore.activeChatId) {
                setPluginStudioStage('design');
                setPluginStudioImplementationTab('overview');
                clearStudioProposal();
                pluginStudioGenerationInstruction.value = '';
                syncStudioGenerationReuseButton(chatStore.activeChatId);
                const chatId = chatStore.activeChatId;
                renderingStudioWorkspaceChatId = chatId;
                void renderPluginStudioConversation(chatId).finally(() => {
                    if (renderingStudioWorkspaceChatId === chatId) renderingStudioWorkspaceChatId = null;
                });
            }
            const selectedPluginId = selectedStudioPlugins.get(chatStore.activeChatId) || null;
            const activeWorkspace = currentStudioDraftTarget?.chatId === chatStore.activeChatId &&
                currentStudioDraftTarget.pluginId === selectedPluginId ? currentStudioDraftTarget : null;
            restoreStudioProposalForWorkspace(chatStore.activeChatId, selectedPluginId, activeWorkspace?.version || null);
        }
    } else {
        studioViewMode = null; studioRenderSequence++;
        pluginStudioContent.hidden = false;
        pluginStudioConversation.hidden = true;
        chat.hidden = false; pluginStudioView.hidden = true; chatFooter.hidden = false;
        if (chatModelPickerHome && chatModelPicker && chatModelPicker.parentElement !== chatModelPickerHome) chatModelPickerHome.appendChild(chatModelPicker);
    }
}

function renderStudioWorkspaceLanding() {
    const toolbar = studioNode('div', 'plugin-studio-toolbar');
    studioNavigation('workspace', toolbar);
    toolbar.appendChild(studioButton('Create New Plugin', 'primary', createNewPluginConversation));
    pluginStudioContent.replaceChildren(toolbar,
        studioNode('p', '', 'Create a Plugin Chat to open a full-width development workspace, or return to My Plugins to manage saved plugins.'));
    studioApiStatus('Plugin workspaces are private and use their conversation’s selected local development model.');
}

function openPluginLibrary() { studioViewMode = 'library'; syncConversationView(); }

pluginStudioBackToLibrary?.addEventListener('click', openPluginLibrary);

function openStudioWorkspace() {
    const active = chatStore.chats[chatStore.activeChatId];
    const studioChats = Object.entries(chatStore.chats).filter(([, item]) => item.conversationKind === 'plugin-studio');
    const target = active?.conversationKind === 'plugin-studio'
        ? [chatStore.activeChatId, active] : studioChats.at(-1);
    if (!target) { studioViewMode = 'workspace'; syncConversationView(); return; }
    studioViewMode = 'conversation';
    chatStore.activeChatId = target[0];
    messages = target[1].messages;
    globalThis.chatModelSelector?.selectConversation(target[1].modelSelection, () => chatStore.activeChatId === target[0]);
    renderChatList();
    syncConversationView();
}

function updateActiveChatTitle() {
    const activeChat = chatStore.chats[chatStore.activeChatId];

    activeChatTitle.textContent = activeChat?.conversationKind === 'plugin-studio' ? `Plugin Studio - ${activeChat.title}` : activeChat?.title || "";
    activeChatTitle.title = activeChat?.title || "";
}

function closeChatContextMenu() {
    chatContextMenu.hidden = true;
    contextMenuChatId = null;
}

async function renameChat(chatId) {
    const chatData = chatStore.chats[chatId];

    if (!chatData) return;

    const requestedTitle = typeof terminalPrompt === "function"
        ? await terminalPrompt("RENAME MEMORY FILE", chatData.title)
        : prompt("Enter a chat name (maximum 100 characters):", chatData.title);

    if (requestedTitle === null) return;

    const trimmedTitle = requestedTitle.trim();

    if (!trimmedTitle) {
        if (typeof terminalAlert === "function") {
            await terminalAlert("Chat name cannot be empty.", "INVALID INPUT");
        } else {
            alert("Chat name cannot be empty.");
        }
        return;
    }

    if (trimmedTitle.length > 100) {
        if (typeof terminalAlert === "function") {
            await terminalAlert("Chat name must be 100 characters or fewer.", "INVALID INPUT");
        } else {
            alert("Chat name must be 100 characters or fewer.");
        }
        return;
    }

    try {
    const response = await fetch(
        `/api/chats/${encodeURIComponent(chatId)}`,
        {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({ title: trimmedTitle })
        }
    );

    if (!response.ok) {
        throw new Error(`Rename failed: HTTP ${response.status}`);
    }
} catch (error) {
    console.error("Could not rename chat:", error);
    await notifyChatOperation("error", "Chat rename failed", "Could not rename the chat. Please try again.");
    return;
}

    chatData.title = trimmedTitle;
    updateActiveChatTitle();
    renderChatList();
    await notifyChatOperation("success", "Chat renamed", "Chat renamed successfully.");
}

function renderChatList() {
    chatList.replaceChildren();
    updateDeleteChatButtonState();
    updateActiveChatTitle();
    const entries = Object.entries(chatStore.chats);
    for (const group of [
        { kind: 'standard', label: 'Chats' },
        { kind: 'plugin-studio', label: 'Plugin Chats' }
    ]) {
        const section = document.createElement('section');
        section.className = 'conversation-group';
        const heading = document.createElement('h2');
        heading.className = 'conversation-group-heading';
        heading.textContent = group.label;
        section.appendChild(heading);
        const items = document.createElement('div');
        items.className = 'conversation-group-items';
        for (const [chatId, chatData] of entries.filter(([, item]) =>
            (item.conversationKind === 'plugin-studio' ? 'plugin-studio' : 'standard') === group.kind)) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'conversation-item';
            if (chatId === chatStore.activeChatId) button.classList.add('active');
            if (group.kind === 'plugin-studio') {
                const icon = document.createElement('span');
                icon.className = 'conversation-code-icon';
                icon.textContent = '</>';
                icon.setAttribute('aria-hidden', 'true');
                button.appendChild(icon);
            }
            const title = document.createElement('span');
            title.className = 'conversation-item-title';
            title.textContent = chatData.title;
            button.appendChild(title);
            button.title = chatData.title;
            button.dataset.chatId = chatId;
            button.addEventListener('click', () => {
                const currentChat = chatStore.chats[chatStore.activeChatId];
                if (currentChat) currentChat.scrollTop = chat.scrollTop;
                chatStore.activeChatId = chatId;
                studioViewMode = chatData.conversationKind === 'plugin-studio' ? 'conversation' : null;
                messages = chatData.messages;
                globalThis.chatModelSelector?.selectConversation(chatData.modelSelection,
                    () => chatStore.activeChatId === chatId && !!chatStore.chats[chatId]);
                renderChatList();
                syncConversationView();
                restoreChat();
            });
            items.appendChild(button);
        }
        section.appendChild(items);
        chatList.appendChild(section);
    }
}

renameChatAction.addEventListener("click", () => {
    const chatId = contextMenuChatId;
    closeChatContextMenu();
    renameChat(chatId);
});

const clearChatAction = document.getElementById("clearChatAction");

clearChatAction.addEventListener("click", () => {
    const chatId = contextMenuChatId;
    closeChatContextMenu();
    clearConversation(chatId);
});

const deleteChatAction = document.getElementById("deleteChatAction");

deleteChatAction.addEventListener("click", async () => {
    const epoch = sessionEpoch;
    const chatId = contextMenuChatId ?? chatStore.activeChatId;
    const activeChat = chatStore.chats[chatId];

    closeChatContextMenu();

    if (!loginScreen.hidden || !activeChat || activeChat.lifecyclePending) return;

    const confirmedDelete = typeof terminalConfirm === "function"
        ? await terminalConfirm(`Delete "${activeChat.title}" and all its messages?`, "DELETE MEMORY FILE")
        : confirm(`Delete "${activeChat.title}" and all its messages?`);

    if (!confirmedDelete) {
        return;
    }

    activeChat.lifecyclePending = true;
    activeChat.historyRevision = (activeChat.historyRevision || 0) + 1;
    invalidateGeneration(chatId);
    delete activeChat.transientResponse;
    try {
        const response = await fetch(
            `/api/chats/${encodeURIComponent(chatId)}`,
            { method: "DELETE", credentials: "same-origin" }
        );

        if (!response.ok) {
            throw new Error(`Delete chat failed: HTTP ${response.status}`);
        }

        if (epoch !== sessionEpoch || chatStore.chats[chatId] !== activeChat) return;
        delete chatStore.chats[chatId];

        if (chatStore.activeChatId === chatId) chatStore.activeChatId =
            Object.keys(chatStore.chats)[0] ?? null;

        messages = chatStore.activeChatId
            ? chatStore.chats[chatStore.activeChatId].messages
            : [];

        renderChatList();
        syncConversationView();

        if (chatStore.activeChatId) {
            const selectedChatId = chatStore.activeChatId;
            globalThis.chatModelSelector?.selectConversation(chatStore.chats[selectedChatId].modelSelection,
                () => chatStore.activeChatId === selectedChatId);
            restoreChat();
        } else {
            chat.innerHTML = "";
        }
        await notifyChatOperation("success", "Chat deleted", "Chat deleted successfully.");
    } catch (error) {
        if (epoch !== sessionEpoch) return;
        console.error("Could not delete chat:", error);
        activeChat.lifecyclePending = false;
        await notifyChatOperation("error", "Chat deletion failed", "Could not delete the chat. Please try again.");
    }
});

document.addEventListener("click", (event) => {
    if (!chatContextMenu.hidden && !chatContextMenu.contains(event.target)) {
        closeChatContextMenu();
    }
});

window.addEventListener("resize", closeChatContextMenu);


async function readAssistantStream(reader, onChunk) {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let buffer = "";
    let dataLines = [];
    let completed = false;
    function dispatch() {
        if (!dataLines.length || completed) return;
        const data = dataLines.join("\n");
        dataLines = [];
        if (data.trim() === "[DONE]") {
            completed = true;
            return;
        }
        const chunk = JSON.parse(data);
        if (typeof chunk?.error === 'string') {const error=new Error(chunk.error);error.responseStatus=chunk.responseStatus;throw error;}
        onChunk(chunk);
    }
    function line(value) {
        if (value.endsWith("\r")) value = value.slice(0, -1);
        if (value === "") dispatch();
        else if (value === "data" || value.startsWith("data:")) {
            dataLines.push(value === "data" ? "" : value.slice(5).replace(/^ /, ""));
        }
    }
    try {
        while (!completed) {
            const { done, value } = await reader.read();
            buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
            let end;
            while (!completed && (end = buffer.indexOf("\n")) !== -1) {
                const next = buffer.slice(0, end);
                buffer = buffer.slice(end + 1);
                line(next);
            }
            if (done) {
                if (!completed && buffer) line(buffer);
                if (!completed) dispatch();
                break;
            }
        }
        if (!completed) throw new Error("Stream ended before completion.");
    } finally {
        if (completed) {
            try { await reader.cancel(); } catch (_) { /* Completion already received. */ }
        }
        reader.releaseLock();
    }
}

async function sendMessage() {
    if (!loginScreen.hidden || !chatStore.activeChatId) {
    return;
}
    const prompt = promptBox.value.trim();

    if (!prompt || generating) return;

    const responseChatId = chatStore.activeChatId;
    const originChat = chatStore.chats[responseChatId];
    if (originChat?.conversationKind === 'plugin-studio') {
        studioApiStatus('Use the Plugin Studio development composer for Studio messages.', true);
        return;
    }
    if (!originChat || originChat.lifecyclePending) return;
    await chatModelSelectionSaveQueue;
    if (chatStore.activeChatId !== responseChatId || chatStore.chats[responseChatId] !== originChat) return;
    if (chatModelSelectionSaveError) {
        await notifyChatOperation('error', 'Model selection unavailable', 'The conversation model was not saved. Reload or select the model again before sending.');
        return;
    }
    if (!Number.isSafeInteger(originChat.serverRevision) || originChat.serverRevision < 0) {
        await reconcileConversation(responseChatId);
        return;
    }
    const originMessages = originChat.messages;
    const requestHistory = originMessages.map(({ role, content }) => ({ role, content }));
    const thinkingEnabled = thinkingToggle.checked;
    const selectedModel = globalThis.chatModelSelector?.capture();
    const extensionSelection = typeof globalThis.readExtensionSelection === "function" ? globalThis.readExtensionSelection() : {skillIds:[],useTools:false};
    const generationSettings = {
        systemPrompt: systemPromptBox.value.trim(),
        temperature: Number(temperatureInput.value),
        maxTokens: Number(maxTokensInput.value)
    };
    const isOriginVisible = () => chatStore.activeChatId === responseChatId && chatStore.chats[responseChatId] === originChat;
    const generation = {
        id: ++nextGenerationId, chatId: responseChatId, chat: originChat,
        messages: originMessages, revision: originChat.historyRevision || 0,
        epoch: sessionEpoch, controller: new AbortController(),
        invalid: false, view: null, saved: false
    };
    Object.defineProperty(generation, "expectedRevision", { value: originChat.serverRevision, enumerable: true });
    activeGeneration = generation;
    generating = true;
    sendButton.disabled = true;
    controller = generation.controller;
    stopButton.disabled = false;
    let attachment;
    try {
        attachment = await readSelectedAttachment(responseChatId,selectedModel);
        if (!generationIsValid(generation)) return;
    } catch (error) {
        if (!generationIsValid(generation)) return;
        activeGeneration = null;
        generating = false;
        sendButton.disabled = false;
        stopButton.disabled = true;
        controller = null;
        if (isOriginVisible()) statusText.textContent = "Could not read attachment.";
        globalThis.ChatbotNotifications?.show({
            severity: "error",
            title: "Attachment unavailable",
            message: error.message || "The selected attachment could not be read. Choose it again or continue without it."
        });
        return;
    }


const messageContent = attachment
    ? `${prompt}\n\nAttached file: ${attachment.name}\n\n${attachment.content}`
    : prompt;

    stopButton.disabled = false;
    controller = generation.controller;
    if (isOriginVisible()) {
        document.querySelectorAll(".telemetry.active").forEach((element) => {
            element.classList.remove("active");
        });
        promptBox.value = "";
        attachmentInput.value = "";
        clearImagePreview();
        attachmentName.textContent = "";
        attachmentName.hidden = true;
        removeAttachmentButton.hidden = true;
    }

    const userMessage = {
        role: "user",
        content: messageContent,
        displayContent: attachment ? prompt + "\n\nAttached file: " + attachment.name : null
    };
    delete originChat.transientResponse;
    originMessages.push(userMessage);
    requestHistory.push({ role: "user", content: messageContent });
    if (isOriginVisible()) restoreChat();

try {
    const response = await fetch(
        `/api/chats/${encodeURIComponent(responseChatId)}/messages`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
    role: "user",
    content: messageContent,
    expectedRevision: generation.expectedRevision,
    displayContent: attachment
        ? `${prompt}\n\nAttached file: ${attachment.name}`
        : null
})
        }
    );

    if (!generationIsValid(generation)) return;
    if (response.status === 409) {
        await reconcileConversation(responseChatId);
        return;
    }
    if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
    }
} catch (error) {
    console.error("Could not save user message to SQLite:", error);
}

    if (!generationIsValid(generation)) return;
    renderChatList();
    syncConversationView();

    await loadAiRuntime();
    if (!generationIsValid(generation)) return;

    const assistantMessage =
        addMessage("assistant", "", isOriginVisible());
    generation.view = assistantMessage;

    const assistantElement =
        assistantMessage.text;

    const telemetryElement = 
        assistantMessage.telemetry;
    let responseTelemetry = null;
    let responseIdentity = {};
    let serverPersistence=false,responseStatus='interrupted',excludedHistoricalImageCount=0;
    let generationContextLimit = contextLimit;

    let assistantText = "";
    let reasoningText = "";
    let finishReason = null;

    try {
        if (isOriginVisible()) statusText.textContent = "Generating...";

        const requestPayload = {
            messages: [
                { role: "system", content: generationSettings.systemPrompt },
                ...requestHistory
            ],
            chatId: responseChatId, expectedRevision: generation.expectedRevision,
            modelSelectionRevision: originChat.modelSelectionRevision,
            selection: selectedModel ?? null,
            enable_thinking: thinkingEnabled,
            temperature: generationSettings.temperature,
            max_tokens: generationSettings.maxTokens,
            skillIds: extensionSelection.skillIds,
            useTools: extensionSelection.useTools,
            ...(selectedModel ? { selection: selectedModel } : {})
        };
        let response = await fetch("/api/chat", {
            method: "POST",

            headers: {
                "Content-Type": "application/json"
            },

            body: JSON.stringify(requestPayload),
            signal: generation.controller.signal,
        });

        if (!generationIsValid(generation)) return;
        if (response.status === 409) {
            let fallbackBody = null;
            try { fallbackBody = await response.clone().json(); } catch {}
            if (fallbackBody?.code === 'TEXT_FALLBACK_CONFIRMATION_REQUIRED' && fallbackBody.approval) {
                const approval = await waitForFallbackApproval(fallbackBody.approval, assistantMessage, generation);
                if (!generationIsValid(generation)) return;
                if (!approval.approved) {
                    assistantMessage.notice.textContent = 'Request cancelled before inference.';
                    return;
                }
                try {
                    response = await fetch('/api/chat', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'X-Chatbot-Action': 'fallback-approval' },
                        body: JSON.stringify({ ...requestPayload, fallbackApprovalId: fallbackBody.approval.id }),
                        signal: generation.controller.signal
                    });
                } catch (error) {
                    approval.clearPanel();
                    throw error;
                }
                approval.clearPanel();
                if (!generationIsValid(generation)) return;
                if (response.status === 409) {
                    const result = await response.json().catch(() => ({}));
                    throw new Error(result.error || 'The approved alternative is no longer available. Retry the request.');
                }
            }
        }
        if (!response.ok) {
            let failure = null;
            try { failure = await response.clone().json(); } catch {}
            const imageMessages = {
                IMAGE_COUNT_LIMIT_EXCEEDED: 'A request can include at most four images.',
                IMAGE_PAYLOAD_LIMIT_EXCEEDED: 'Combined image data exceeds the 20 MiB request limit.',
                IMAGE_ATTACHMENT_UNAVAILABLE: 'One or more images are unavailable for this conversation. Reattach them and retry.'
            };
            if (imageMessages[failure?.code]) {
                const error = new Error(imageMessages[failure.code]);
                error.code = failure.code;
                throw error;
            }
            throw new Error(await response.text());
        }

        if (!generationIsValid(generation)) return;
        const requestModel = response.headers?.get?.("X-Chat-Model");
        serverPersistence=response.headers?.get?.('X-Chat-Persistence')==='server';
        const excludedImages=response.headers?.get?.('X-Chat-Historical-Images-Excluded');
        if(excludedImages&&/^[1-9]\d{0,3}$/.test(excludedImages))excludedHistoricalImageCount=Number(excludedImages);
        if (requestModel) { try { assistantMessage.roleLabel.textContent = decodeURIComponent(requestModel); } catch {} }
        const requestProvider = response.headers?.get?.("X-Chat-Provider");
        if(requestModel){try{responseIdentity={model:decodeURIComponent(requestModel),provider:requestProvider?decodeURIComponent(requestProvider):''};assistantMessage.roleLabel.textContent=[responseIdentity.provider,responseIdentity.model].filter(Boolean).join(' / ');}catch{}}
        const requestContext = response.headers?.get?.("X-Chat-Context");
        if (requestContext && requestContext !== "local") generationContextLimit = /^\d+$/.test(requestContext) ? Number(requestContext) : null;
        await readAssistantStream(response.body.getReader(), (chunk) => {
            if (!generationIsValid(generation)) throw new DOMException("Obsolete generation", "AbortError");
            if(['completed','cancelled','failed','incomplete','interrupted'].includes(chunk.responseStatus))responseStatus=chunk.responseStatus;
            if (chunk.toolActivity && isOriginVisible()) statusText.textContent = 'Tool '+String(chunk.toolActivity.name).slice(0,80)+': '+String(chunk.toolActivity.state).slice(0,30);
            if (chunk.choices?.[0]?.finish_reason != null) {
                finishReason = chunk.choices[0].finish_reason;
            }
            if (chunk.telemetry && typeof chunk.telemetry === "object") {
                responseTelemetry = {...responseIdentity};
                for (const key of ["generatedTokens", "generationSpeed", "generationSeconds", "promptTokens", "cachedTokens", "promptSeconds", "totalSeconds", "loadSeconds"]) {
                    const value = chunk.telemetry[key];
                    responseTelemetry[key] = typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
                }
                for(const key of ['contextUsedTokens','contextCapacityTokens']){
                    const value=chunk.telemetry[key];responseTelemetry[key]=Number.isSafeInteger(value)&&value>=(key==='contextCapacityTokens'?1:0)?value:null;
                }
                responseTelemetry.contextTokens = null;
                responseTelemetry.contextLimit = null;
                responseTelemetry.timestamp = new Date().toISOString();
                telemetryElement.textContent = formatPartialTelemetry(responseTelemetry);
                telemetryElement.classList.add("active");
            }
                    const delta =
                        chunk.choices?.[0]?.delta;

                    if (thinkingEnabled && typeof delta?.reasoning_content === "string") {
                        reasoningText += delta.reasoning_content;
                        assistantMessage.reasoning.textContent = reasoningText;
                        assistantMessage.thinking.hidden =
                            !thinkingToggle.checked || !reasoningText;
                    }

                    if (delta?.content) {
                        assistantText +=
                            delta.content;

                        assistantElement.innerHTML =
                            DOMPurify.sanitize(
                                marked.parse(assistantText)
                            );
                        addCodeCopyButtons(assistantElement);

                        if (isOriginVisible()) chat.scrollTop = chat.scrollHeight;
                    }

        });
        if (!generationIsValid(generation)) return;
        if (finishReason === "length") {
            assistantMessage.notice.textContent = assistantText.trim()
                ? "Token limit reached. The answer may be incomplete."
                : "Token limit reached before a final answer was produced.";
        } else if (finishReason && finishReason !== "stop") {
            assistantMessage.notice.textContent = "Response ended without normal completion.";
        } else if (!assistantText.trim()) {
            assistantMessage.notice.textContent = "No final answer was returned.";
        }
        if(excludedHistoricalImageCount){
            const note=`${excludedHistoricalImageCount} historical image${excludedHistoricalImageCount===1?' was':'s were'} omitted from this request. Earlier message text remains in context; the model did not receive those images.`;
            assistantMessage.notice.textContent=[assistantMessage.notice.textContent,note].filter(Boolean).join(' ');
        }
        if (isOriginVisible()) statusText.textContent = "Connected";
    } catch (error) {
        if (!generationIsValid(generation)) return;
        const cancelled = error.name === "AbortError";
        const imageFailure = ['IMAGE_COUNT_LIMIT_EXCEEDED','IMAGE_PAYLOAD_LIMIT_EXCEEDED','IMAGE_ATTACHMENT_UNAVAILABLE'].includes(error.code);
        responseStatus=cancelled?'cancelled':['failed','incomplete','interrupted','cancelled'].includes(error.responseStatus)?error.responseStatus:'interrupted';
        assistantMessage.notice.textContent = cancelled
            ? "Generation stopped. The response may be incomplete."
            : imageFailure ? error.message : "Response interrupted: " + error.message;
        if (!cancelled) {
            globalThis.ChatbotNotifications?.show({
                severity: "error",
                title: imageFailure ? "Image request unavailable" : "Response interrupted",
                message: imageFailure ? error.message : "The response could not be completed. Check the conversation for any partial response.",
                details: {
                    status: ['failed', 'incomplete', 'interrupted'].includes(error.responseStatus)
                        ? error.responseStatus
                        : ''
                }
            });
        }
        if (isOriginVisible()) statusText.textContent = cancelled ? "Stopped" : "Error";
    } finally {
        if (!generationIsValid(generation)) return;
        assistantMessage.notice.hidden = !assistantMessage.notice.textContent;
        try {
            if (assistantText.trim()) {
                const savedMessage = { role: "assistant", content: assistantText, telemetry: {...responseIdentity,...responseTelemetry},...(serverPersistence?{responseStatus}:{}) };
                originMessages.push(savedMessage);
                assistantViews.set(savedMessage, assistantMessage);
                generation.saved = true;
                const saved = serverPersistence?{ok:true}:await fetch(
                    "/api/chats/" + encodeURIComponent(responseChatId) + "/messages",
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ ...savedMessage, expectedRevision: generation.expectedRevision })
                    }
                );
                if (!generationIsValid(generation)) return;
                if (saved.status === 409) {
                    await reconcileConversation(responseChatId);
                    return;
                }
                if (!saved.ok) throw new Error("HTTP " + saved.status);
            }
        } catch (saveError) {
            if (!generationIsValid(generation)) return;
            console.error("Could not save assistant message to SQLite:", saveError);
        }
        if (!generationIsValid(generation)) return;
        if (!generation.saved && (reasoningText || assistantMessage.notice.textContent)) {
            originChat.transientResponse = assistantMessage;
        }
        activeGeneration = null;
        generating = false;
        sendButton.disabled = false;
        stopButton.disabled = true;
        promptBox.focus();
    }
}

sendButton.addEventListener(
    "click",
    sendMessage
);

promptBox.addEventListener(
    "keydown",
    event => {
        if (
            event.key === "Enter" &&
            !event.shiftKey
        ) {
            event.preventDefault();
            sendMessage();
        }
    }
);

let userSettingsSaveQueue = Promise.resolve();

async function saveUserSettings() {
    const settings = {
        systemPrompt: systemPromptBox.value,
        theme: themeSelect.value,
        temperature: Number(temperatureInput.value),
        maxTokens: Number(maxTokensInput.value),
        thinking: thinkingToggle.checked,
        modelSelection: globalThis.chatModelSelector?.captureDefault() ?? null
    };

    const save = userSettingsSaveQueue.then(async () => {
        userSettingsStatus.hidden = false;
        userSettingsStatus.textContent = "Saving settings...";
        const response = await fetch("/api/settings", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            credentials: "same-origin",
            body: JSON.stringify(settings)
        });

        const result = await response.json();
        if (!response.ok) {
            throw new Error(
                result.error || `HTTP ${response.status}`
            );
        }

        userSettingsStatus.textContent = "Settings saved.";
    }).catch(error => {
        console.error("Failed to save user settings:", error);
        userSettingsStatus.hidden = false;
        userSettingsStatus.textContent = `Settings could not be saved: ${error.message}`;
    });

    userSettingsSaveQueue = save;
    return save;
}

globalThis.saveUserSettings = saveUserSettings;

let chatModelSelectionSaveQueue = Promise.resolve();
let chatModelSelectionSaveError = null;
async function saveActiveConversationModelSelection(selection) {
    const chatId = chatStore.activeChatId, target = chatStore.chats[chatId];
    if (!chatId || !target || target.lifecyclePending) return;
    if (activeStudioProposalGeneration?.chatId === chatId) activeStudioProposalGeneration.controller.abort();
    if (currentStudioProposal?.chatId === chatId) clearStudioProposal();
    for (const [key, proposal] of studioProposalsByWorkspace) if (proposal.chatId === chatId) studioProposalsByWorkspace.delete(key);
    const normalized = selection ? { providerId: selection.providerId, model: selection.model } : null;
    const save = chatModelSelectionSaveQueue.then(async () => {
        const response = await fetch(`/api/chats/${encodeURIComponent(chatId)}/model-selection`, {
            method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Chatbot-Action': 'chat-model-selection' },
            body: JSON.stringify({ modelSelection: normalized, expectedSelectionRevision: target.modelSelectionRevision })
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
            if (response.status === 409 && Number.isSafeInteger(result.modelSelectionRevision)) {
                target.modelSelection = result.modelSelection;
                target.modelSelectionRevision = result.modelSelectionRevision;
                if (chatStore.activeChatId === chatId) globalThis.chatModelSelector?.selectConversation(target.modelSelection, () => chatStore.activeChatId === chatId);
            }
            throw new Error(result.error || 'Conversation model selection could not be saved.');
        }
        target.modelSelection = result.modelSelection;
        target.modelSelectionRevision = result.modelSelectionRevision;
        chatModelSelectionSaveError = null;
    });
    chatModelSelectionSaveQueue = save.catch(error => {
        chatModelSelectionSaveError = error;
        if (chatStore.activeChatId === chatId) void notifyChatOperation('warning', 'Model selection not saved', error.message);
    });
    return chatModelSelectionSaveQueue;
}
globalThis.saveActiveConversationModelSelection = saveActiveConversationModelSelection;

systemPromptBox.addEventListener("change", saveUserSettings);
themeSelect.addEventListener("change", () => {
    applyTheme(themeSelect.value);
    saveUserSettings();
});
temperatureInput.addEventListener("change", saveUserSettings);
maxTokensInput.addEventListener("change", saveUserSettings);
thinkingToggle.addEventListener("change", () => {
    chat.querySelectorAll(".message-thinking").forEach((thinking) => {
        const reasoning = thinking.querySelector(".message-reasoning");
        thinking.hidden = !thinkingToggle.checked || !reasoning.textContent;
        if (!thinkingToggle.checked) thinking.open = false;
    });
    saveUserSettings();
});

settingsToggle.addEventListener("click", () => {
    const isHidden = settingsPanel.hidden;
    settingsPanel.hidden = !isHidden;
    settingsToggle.setAttribute("aria-expanded", String(!isHidden));
    settingsToggle.textContent = isHidden ? "Close settings" : "Settings";
});

async function createConversation(conversationKind = 'standard') {
    const epoch = sessionEpoch;
    if (!loginScreen.hidden) return;
    try {
        const response = await fetch('/api/chats', {
            method: 'POST', credentials: 'same-origin',
            headers: conversationKind === 'plugin-studio' ? { 'Content-Type': 'application/json' } : undefined,
            body: conversationKind === 'plugin-studio' ? JSON.stringify({ conversationKind }) : undefined
        });
        if (epoch !== sessionEpoch) return;
        if (!response.ok) throw new Error(`HTTP_${response.status}`);
        const created = await response.json();
        if (epoch !== sessionEpoch) return;
        const id = created.id;
        let conversationTitle = created.title;
        let studioTitleUpdateFailed = false;
        if (conversationKind === 'plugin-studio' && conversationTitle !== 'New Plugin') {
            try {
                const titleResponse = await fetch(`/api/chats/${encodeURIComponent(id)}`, {
                    method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ title: 'New Plugin' })
                });
                if (epoch !== sessionEpoch) return;
                if (titleResponse.ok) conversationTitle = 'New Plugin'; else studioTitleUpdateFailed = true;
            } catch { studioTitleUpdateFailed = true; }
        }
        chatStore.chats[id] = {
            title: conversationTitle,
            serverRevision: requireServerRevision(created.revision),
            modelSelection: created.modelSelection ?? null,
            modelSelectionRevision: requireServerRevision(created.modelSelectionRevision),
            conversationKind: created.conversationKind === 'plugin-studio' ? 'plugin-studio' : 'standard',
            messages: []
        };
        chatStore.activeChatId = id;
        studioViewMode = chatStore.chats[id].conversationKind === 'plugin-studio' ? 'conversation' : null;
        globalThis.chatModelSelector?.selectConversation(chatStore.chats[id].modelSelection, () => chatStore.activeChatId === id);
        messages = chatStore.chats[id].messages;
        renderChatList();
        syncConversationView();
        restoreChat();
        if (conversationKind === 'standard') promptBox.focus();
        await notifyChatOperation(studioTitleUpdateFailed ? 'warning' : 'success', 'Conversation created', studioTitleUpdateFailed
            ? 'Plugin Chat was created, but its default title could not be saved.'
            : conversationKind === 'plugin-studio' ? 'Plugin workspace conversation created.' : 'New chat created.');
    } catch (error) {
        if (epoch !== sessionEpoch) return;
        console.error('Could not create conversation:', error);
        await notifyChatOperation('error', 'Conversation creation failed', 'Could not create the conversation. Please try again.');
    }
}

newChatButton.addEventListener('click', () => void createConversation('standard'));
newPluginStudioButton?.addEventListener('click', openPluginLibrary);

async function clearConversation(chatId) {
    const epoch = sessionEpoch;
    const target = chatStore.chats[chatId];
    if (!loginScreen.hidden || !target || target.lifecyclePending) return;

    const confirmedClear = typeof terminalConfirm === "function"
        ? await terminalConfirm('Clear the history for "' + target.title + '"?', "CLEAR MEMORY FILE")
        : confirm('Clear the history for "' + target.title + '"?');

    if (!confirmedClear) return;
    target.lifecyclePending = true;
    target.historyRevision = (target.historyRevision || 0) + 1;
    invalidateGeneration(chatId);
    delete target.transientResponse;
    try {
        const response = await fetch('/api/chats/' + encodeURIComponent(chatId) + '/messages',
            { method: "DELETE", credentials: "same-origin" });
        if (epoch !== sessionEpoch || chatStore.chats[chatId] !== target) return;
        if (!response.ok) throw new Error("HTTP " + response.status);
        const result = await response.json();
        if (epoch !== sessionEpoch || chatStore.chats[chatId] !== target) return;
        target.serverRevision = requireServerRevision(result.revision);
        target.lifecyclePending = false;
        target.messages = [];
        if (chatStore.activeChatId === chatId) {
            messages = target.messages;
            restoreChat();
        }
        renderChatList();
        await notifyChatOperation("success", "Chat cleared", "Chat history cleared.");
    } catch (error) {
        if (epoch !== sessionEpoch || chatStore.chats[chatId] !== target) return;
        console.error("Could not clear chat:", error);
        await reconcileConversation(chatId);
        await notifyChatOperation("warning", "Chat clear unverified", "The chat history could not be confirmed as cleared. Check the conversation before retrying.");
    }
}
deleteChatButton.addEventListener("click", () => clearConversation(chatStore.activeChatId));

stopButton.addEventListener(
    "click",
    () => {
        if (controller) {
            controller.abort();
        }
    }
);

let scrollSaveTimer;

chat.addEventListener("scroll", () => {
    const activeChatId = chatStore.activeChatId;

    const activeChat =
        chatStore.chats[
            activeChatId
    ];

    if (!activeChat) return;

    activeChat.scrollTop =
        chat.scrollTop;

    clearTimeout(scrollSaveTimer);

    scrollSaveTimer = setTimeout(() => {
        fetch(
    `/api/chats/${encodeURIComponent(activeChatId)}/scroll`,
    {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            scrollTop: Math.round(activeChat.scrollTop)
        })
    }
).then((response) => {
    if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
    }
}).catch((error) => {
    console.error("Could not save chat scroll position:", error);
});
    }, 300);
});

checkHealth();
promptBox.focus();

async function fetchServerChats() {
    const response = await fetch("/api/chats", {
        credentials: "same-origin",
        cache: "no-store"
    });

    if (!response.ok) {
        throw new Error(`Could not load chats: HTTP ${response.status}`);
    }

    return response.json();
}

async function prepareServerChatStore() {
    const epoch = sessionEpoch;
    const sequence = ++historyLoadSequence;
    const store = chatStore;
    const initialState = Object.entries(store.chats).map(([id, c]) => ({
        id, chat: c, historyRevision: c.historyRevision, serverRevision: c.serverRevision,
        messages: c.messages, length: c.messages.length, pending: c.lifecyclePending,
        title: c.title, scrollTop: c.scrollTop
    }));
    const isCurrent = () => epoch === sessionEpoch && sequence === historyLoadSequence &&
        chatStore === store && Object.keys(store.chats).length === initialState.length &&
        initialState.every(s => store.chats[s.id] === s.chat && s.chat.historyRevision === s.historyRevision &&
            s.chat.serverRevision === s.serverRevision && s.chat.messages === s.messages &&
            s.messages.length === s.length && s.chat.lifecyclePending === s.pending &&
            s.chat.title === s.title && s.chat.scrollTop === s.scrollTop);
    const serverChats = await fetchServerChats();
    if (epoch !== sessionEpoch) throw new Error("Session changed");
    const chats = {};

    for (const serverChat of serverChats) {
        requireServerRevision(serverChat.revision);
        if (epoch !== sessionEpoch) throw new Error("Session changed");
        const response = await fetch(
            `/api/chats/${encodeURIComponent(serverChat.id)}/messages`,
            {
                credentials: "same-origin",
                cache: "no-store"
            }
        );

        if (!response.ok) {
            throw new Error(
                `Could not load messages: HTTP ${response.status}`
            );
        }

        const snapshot = await readHistorySnapshot(response);
        chats[serverChat.id] = {
            title: serverChat.title,
            messages: snapshot.messages,
            serverRevision: snapshot.serverRevision,
            scrollTop: serverChat.scroll_top ?? 0,
            modelSelection: serverChat.modelSelection ?? null,
            modelSelectionRevision: requireServerRevision(serverChat.modelSelectionRevision),
            conversationKind: serverChat.conversationKind === 'plugin-studio' ? 'plugin-studio' : 'standard'
        };
    }

    if (!isCurrent()) throw new Error("Chat state changed while loading");
    return { chats, isCurrent };
}

async function inspectServerChats() {
    const chats = await fetchServerChats();

    console.log(
        "Server chats:",
        chats.map(chat => ({
            id: chat.id,
            title: chat.title
        }))
    );
}

async function checkLogin() {
    const epoch = sessionEpoch;
    try {
        const response = await fetch("/api/me", {
            credentials: "same-origin",
            cache: "no-store"
        });
        if (epoch !== sessionEpoch) return;

        loginScreen.hidden = false;
        if (response.ok) {
    const user = await response.json();
        if (epoch !== sessionEpoch) return;
    adminConsoleButton.hidden = user.isAdmin !== true;

    try {
        await loadUserSettings();
        if (epoch !== sessionEpoch) return;
        await loadAiRuntime();
        if (epoch !== sessionEpoch) return;

    const prepared = await prepareServerChatStore();
        if (epoch !== sessionEpoch) return;
    if (!prepared.isCurrent()) return;
    const chatIds = Object.keys(prepared.chats);

    chatStore = {
        activeChatId: chatIds[0] ?? null,
        chats: prepared.chats
    };

    if (chatStore.activeChatId) globalThis.chatModelSelector?.selectConversation(chatStore.chats[chatStore.activeChatId].modelSelection,
        () => epoch === sessionEpoch && chatStore.activeChatId !== null);

    messages = chatStore.activeChatId
        ? chatStore.chats[chatStore.activeChatId].messages
        : [];

    renderChatList();
    syncConversationView();

    if (chatStore.activeChatId) {
        restoreChat();
    } else {
        chat.innerHTML = "";
    }

    loginScreen.hidden = true;
} catch (error) {
        if (epoch !== sessionEpoch) return;
    console.error("Could not load server chats:", error);
    loginScreen.hidden = false;
}
} else {
    adminConsoleButton.hidden = true;
}
    } catch (error) {
        if (epoch !== sessionEpoch) return;
        console.error("Authentication check failed:", error);
        loginScreen.hidden = false;
    }
}

checkLogin();

const loginScreen = document.getElementById("loginScreen");
const loginForm = document.getElementById("loginForm");
const loginError = document.getElementById("loginError");
const adminConsoleButton = document.getElementById("adminConsoleButton");

adminConsoleButton.addEventListener("click", () => {
    if (navigator.userAgent && navigator.userAgent.includes("Electron")) {
        window.location.assign("/admin");
    } else {
        window.open("/admin", "_blank", "noopener");
    }
});

loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    replaceSession();
    const epoch = sessionEpoch;

    loginError.hidden = true;

    const username = document.getElementById("loginUsername").value;
    const passwordInput = document.getElementById("loginPassword");

    try {
        const response = await fetch("/api/login", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            credentials: "same-origin",
            body: JSON.stringify({
                username,
                password: passwordInput.value
            })
        });
        if (epoch !== sessionEpoch) return;

        if (!response.ok) {
            throw new Error("Invalid username or password");
        }

        const user = await response.json();
        if (epoch !== sessionEpoch) return;

        await loadUserSettings();
        if (epoch !== sessionEpoch) return;
        await loadAiRuntime();
        if (epoch !== sessionEpoch) return;

        chatStore = { activeChatId: null, chats: {} };  
        messages = [];
        chat.innerHTML = "";
        chatList.innerHTML = "";
        updateActiveChatTitle();
        updateDeleteChatButtonState();
        studioViewMode = null;
        syncConversationView();

        passwordInput.value = "";
        await checkLogin();
        if (epoch !== sessionEpoch) return;

        console.log("Login successful:", user.username);
    } catch (error) {
        if (epoch !== sessionEpoch) return;
        loginError.textContent = error.message;
        loginError.hidden = false;
        passwordInput.value = "";
    }
});

const logoutButton = document.getElementById("logoutButton");

logoutButton.addEventListener("click", async () => {
    replaceSession();
    loginScreen.hidden = false;
    const epoch = sessionEpoch;
    try {
        const response = await fetch("/api/logout", {
            method: "POST",
            credentials: "same-origin"
        });
        if (epoch !== sessionEpoch) return;

        if (!response.ok) {
            throw new Error("Logout failed");
        }

        chatStore = { activeChatId: null, chats: {} };
        messages = [];
        chat.innerHTML = "";
        chatList.innerHTML = "";
        updateActiveChatTitle();
        updateDeleteChatButtonState();
        document.getElementById("loginPassword").value = "";
        loginScreen.hidden = false;
        adminConsoleButton.hidden = true;
    } catch (error) {
        if (epoch !== sessionEpoch) return;
        console.error("Logout failed:", error);
        await notifyChatOperation("error", "Sign out failed", "Could not log out. Please try again.");
    }
});
