'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(
    path.join(root, 'server.js'),
    'utf8'
);

function deferred() {
    let resolve;
    let reject;

    const promise = new Promise((yes, no) => {
        resolve = yes;
        reject = no;
    });

    return { promise, resolve, reject };
}

function setup(createChatCompletion, options = {}) {
    let handler;

    const modelsDir = path.join(root, 'synthetic-models');
    const configFile = path.join(root, 'synthetic-ai-config.json');

    const mockFs = {
        readFileSync(file) {
            if (String(file) === configFile) {
                return JSON.stringify({ model: 'test.gguf' });
            }
            throw new Error('Unexpected filesystem read: ' + file);
        },

        readdirSync(dir) {
            assert.equal(String(dir), modelsDir);
            return ['test.gguf'];
        }
    };

    const config = options.config || { version: 1, revision: 1, defaultId: 'legacy-local', connections: [] };
    const db = options.db || { prepare(sql) { return { get: () => sql.includes('routing_preferences') ? { routing_preferences: options.routingPreferences || null }
        : sql.includes('FROM chats WHERE id=') ? (options.chatRevision === undefined ? null : { revision: options.chatRevision }) : null }; } };
    const dependencies = {
        './db': { db },

        './auth': {
            getSessionToken: () => 'synthetic-session',
            getSessionUser: () => ({
                id: 'synthetic-user',
                is_admin: 0
            })
        },

        './core/config': {
            HOST: '127.0.0.1',
            PORT: 0,
            LLAMA_URL: 'http://127.0.0.1:18080/v1/chat/completions',
            LLAMA_BIND_HOST: '127.0.0.1',
            LLAMA_PORT: 18080,
            AI_CONFIG_FILE: configFile,
            MODELS_DIR: modelsDir
        },

        './core/session-cookie': { createSessionCookiePolicy: () => () => 'chatbot_session=synthetic-session' },

        './core/llama-client': {
            createChatCompletion,
            getHealth: async () => ({ status: 'ok' }),
            getReportedModel: async () => null
        },

        './core/llama-runtime': {
            getLlamaServerPid: () => null
        },

        './core/admin-telemetry': {},
        './core/benchmark-runner': {
            createBenchmarkRunner: () => ({ beginChatRequest: async () => () => {}, stop: async () => {} })
        },
        './core/benchmark-routes': { createBenchmarkRoutes: () => () => false },
        './core/system-logs': { createSystemLogService: () => ({ log() {}, startRetention() {}, flush: async () => {}, stop() {} }), validateFilters() {} },
        './core/system-log-routes': { createSystemLogRoute: () => () => false },
        './core/connections': {
            selected: async () => options.selected || null,
            read: async () => config
        },
        './core/provider-adapter': {
            chat: options.chat || ((_provider, input, requestOptions) => createChatCompletion(input, requestOptions)),
            models: options.models || (async () => []),
            capabilities: options.capabilities || (async () => ({ capabilities: { vision: { state: 'verified' } } })),
            usable: () => ({vision:false, tools:false, thinking:true})
        },
        './core/vision-routing': {
            preferences: () => ({ enabled: options.routingEnabled === true }),
            currentImage: input => !!input?.messages?.at(-1)?.content?.includes?.('[Chatbot image:'),
            freeProviders: () => new Set(options.freeProviders || []),
            ...(options.visionSelect ? { select: options.visionSelect } : {})
        },
        './core/image-attachments': { getImages: () => options.imageStore || {}, references: text => [...String(text).matchAll(/\[Chatbot image: ([a-f0-9-]{36})\]/g)].map(m => m[1]), publicError: require('../core/image-attachments').publicError },
        ...(options.visionResponse ? { './core/vision-response': options.visionResponse } : {}),
        './core/inference-diagnostics': { logInferenceFailure() {} },
        './core/ai-activation': {
            blockedActivation: async () => ({
                state: 'blocked'
            })
        },

        './core/request-tracker': require('../core/request-tracker'),
        './core/http-error-boundary': require('../core/http-error-boundary')
    };

    vm.runInNewContext(source, {
        __dirname: root,
        module: { exports: {} },
        Buffer,
        AbortController,
        console: {
            log() {},
            error(...args) { options.captureErrors?.push(args); }
        },

        require(name) {
            if (name === 'http') {
                return {
                    createServer(fn) {
                        handler = fn;
                        return { listen() {} };
                    }
                };
            }

            if (name === 'fs') return mockFs;

            if (Object.hasOwn(dependencies, name)) {
                return dependencies[name];
            }

            if (name.startsWith('./core/')) return require(path.join(root, name.slice(2)));

            return require(name);
        }
    }, {
        filename: 'server.js'
    });

    assert.equal(typeof handler, 'function');

    function request(payload = { messages: [{ role: 'user', content: 'test' }] }, extraHeaders = {}, url = '/api/chat') {
        const req = {
            method: 'POST',
            url,
            headers: {
                cookie: 'chatbot_session=synthetic-session',
                ...extraHeaders
            },

            async *[Symbol.asyncIterator]() {
                yield JSON.stringify(payload);
            }
        };

        const res = new EventEmitter();

        res.statusCode = null;
        res.headers = {};
        res.headersSent = false;
        res.destroyed = false;
        res.writableFinished = false;
        res.chunks = [];

        res.writeHead = function (status, headers) {
            this.statusCode = status;
            this.headers = headers;
            this.headersSent = true;
            return this;
        };

        res.write = function (chunk) {
            assert.equal(this.destroyed, false);
            this.chunks.push(Buffer.from(chunk));
            return true;
        };

        res.end = function (chunk) {
            if (chunk !== undefined) {
                this.chunks.push(Buffer.from(chunk));
            }

            this.headersSent = true;
            this.writableFinished = true;
            this.emit('close');
            return this;
        };

        res.disconnect = function () {
            this.destroyed = true;
            this.emit('close');
        };

        const finished = handler(req, res);

        return { req, res, finished };
    }

    return { request };
}

function streamingResponse(reader) {
    return {
        ok: true,
        status: 200,
        body: {
            getReader() {
                return reader;
            }
        }
    };
}

test('normal SSE completion does not abort upstream', async () => {
    let signal;

    const s = setup(async (_request, options) => {
        signal = options.signal;

        return streamingResponse({
            async read() {
                if (!this.sent) {
                    this.sent = true;
                    return {
                        done: false,
                        value: Buffer.from('data: hello\n\n')
                    };
                }

                return { done: true };
            }
        });
    });

    const { res, finished } = s.request();

    await finished;

    assert.equal(res.statusCode, 200);
    assert.equal(
        res.headers['Content-Type'],
        'text/event-stream'
    );
    assert.equal(
        Buffer.concat(res.chunks).toString(),
        'data: hello\n\n'
    );

    assert.equal(res.writableFinished, true);
    assert.equal(signal.aborted, false);
    assert.equal(res.listenerCount('close'), 0);
});

test('browser disconnect aborts active SSE stream', async () => {
    const reading = deferred();
    const enteredRead = deferred();

    let signal;

    const s = setup(async (_request, options) => {
        signal = options.signal;

        signal.addEventListener('abort', () => {
            reading.reject(
                Object.assign(new Error('Aborted'), {
                    name: 'AbortError'
                })
            );
        }, { once: true });

        return streamingResponse({
            read() {
                enteredRead.resolve();
                return reading.promise;
            }
        });
    });

    const { res, finished } = s.request();

    await enteredRead.promise;

    assert.equal(signal.aborted, false);

    res.disconnect();

    await finished;

    assert.equal(signal.aborted, true);
    assert.equal(res.writableFinished, false);
    assert.equal(res.listenerCount('close'), 0);
});

test('browser disconnect aborts pending upstream request', async () => {
    const started = deferred();

    let signal;

    const s = setup((_request, options) => {
        signal = options.signal;
        started.resolve();

        return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
                reject(
                    Object.assign(new Error('Aborted'), {
                        name: 'AbortError'
                    })
                );
            }, { once: true });
        });
    });

    const { res, finished } = s.request();

    await started.promise;

    assert.equal(signal.aborted, false);

    res.disconnect();

    await finished;

    assert.equal(signal.aborted, true);
    assert.equal(res.writableFinished, false);
    assert.equal(res.listenerCount('close'), 0);
});

test('upstream exception details are not exposed', async () => {
    const s = setup(async () => { throw new Error('SECRET_SYNTHETIC_DETAIL'); });
    const {res, finished} = s.request(); await finished;
    const text=Buffer.concat(res.chunks).toString();
    assert.ok(!text.includes('SECRET_SYNTHETIC_DETAIL'));
    assert.ok(text.includes('Inference service unavailable'));
});

function routedSetup(fallback, { ollamaAvailable = false, ollamaEnabled = false, failAfterStart = false,
    backendModelIdentity = null, routingEnabled = true, imageStore, visionSelect, visionResponse, selectedProvider = 'llama', chat } = {}) {
    const preferences = require('../core/routing-preferences').defaults();
    Object.assign(preferences, { enabled: routingEnabled, fallback });
    preferences.priorities.text = [
        { providerId: 'ollama', model: 'mistral:latest' },
        { providerId: 'llama', model: 'qwen:latest' }
    ];
    const config = { version: 1, revision: 3, defaultId: 'llama', connections: [
        { id: 'ollama', name: 'Ollama fixture', adapter: 'ollama', endpoint: 'http://127.0.0.1:11434',
            model: 'mistral:latest', credentialRef: null, enabled: ollamaEnabled, parameters: [],
            capabilities: { streaming: true, models: true },
            models: [{ id: 'mistral:latest', name: 'Mistral', enabled: true, chat: true, parameters: [], defaults: {} }] },
        { id: 'llama', name: 'llama.cpp fixture', adapter: 'llama.cpp', endpoint: 'http://127.0.0.1:8080/v1',
            model: 'qwen:latest', ...(backendModelIdentity ? { backendModelIdentity } : {}), credentialRef: 'local-api-key', enabled: true, parameters: [],
            capabilities: { streaming: true, models: true },
            models: [{ id: 'qwen:latest', name: 'Qwen', enabled: true, chat: true, parameters: [], defaults: {} }] }
    ] };
    let stored = JSON.stringify(preferences), chatSelection = JSON.stringify({ providerId: 'llama', model: 'qwen:latest' }), chatSelectionRevision = 0;
    const db = { prepare(sql) { return { get: () => sql.includes('routing_preferences') ? { routing_preferences: stored }
        : sql.includes('model_selection,model_selection_revision') ? { model_selection: chatSelection, model_selection_revision: chatSelectionRevision }
        : sql.includes('FROM chats WHERE id=') ? { revision: 1 } : null }; } };
    const calls = [], discoveryCalls = [], discoveredIdentities = [];
    let onDiscovery = null;
    let llamaAvailable = true, ollamaCurrent = ollamaAvailable;
    const oldAllowlist = process.env.CHATBOT_ROUTING_FREE_PROVIDERS;
    process.env.CHATBOT_ROUTING_FREE_PROVIDERS = 'ollama';
    const harness = setup(async () => streamingResponse({ async read() { return { done: true }; } }), {
        config, db, routingEnabled, freeProviders: ['ollama'], selected: config.connections.find(c => c.id === selectedProvider),
        routingPreferences: stored,
        imageStore, visionSelect, visionResponse,
        models: async connection => {
            discoveryCalls.push(connection.id);
            if (onDiscovery) await onDiscovery(connection.id);
            if (connection.id === 'llama') discoveredIdentities.push(backendModelIdentity || 'qwen:latest');
            return connection.id === 'ollama'
                ? (ollamaCurrent ? [{ id: 'mistral:latest' }] : [])
                : (llamaAvailable ? [{ id: backendModelIdentity || 'qwen:latest' }] : []);
        },
        chat: async (provider, input, options) => {
            calls.push({ providerId: provider.id, model: provider.model, backendModelIdentity: provider.backendModelIdentity || null,
                input, signal: options.signal });
            if (failAfterStart) throw new Error('synthetic generation failure');
            if (chat) return chat(provider,input,options);
            return streamingResponse({ async read() { return { done: true }; } });
        }
    });
    return { ...harness, calls, discoveryCalls, discoveredIdentities, config, stored, getStored: () => stored,
        setOnDiscovery(callback) { onDiscovery = callback; },
        setChatSelection(selection, revision) { chatSelection = selection === null ? null : JSON.stringify(selection); chatSelectionRevision = revision; },
        setLlamaAvailable(value) { llamaAvailable = value; }, setOllamaAvailable(value) { ollamaCurrent = value; }, restoreEnvironment() {
        if (oldAllowlist === undefined) delete process.env.CHATBOT_ROUTING_FREE_PROVIDERS;
        else process.env.CHATBOT_ROUTING_FREE_PROVIDERS = oldAllowlist;
    } };
}

test('ordinary chat HTTP handler applies fallback policy before one inference call', async t => {
    for (const [policy, status, code, expectedProvider, callCount] of [
        ['next-eligible', 200, null, 'llama', 1],
        ['ask', 409, 'TEXT_FALLBACK_CONFIRMATION_REQUIRED', null, 0],
        ['never', 409, 'TEXT_FALLBACK_DISABLED', null, 0]
    ]) await t.test(policy, async () => {
        const f = routedSetup(policy, { backendModelIdentity: String.raw`C:\AI\models\Qwen3-Coder-30B-A3B-Instruct-Q4_K_M.gguf` });
        try {
            const { res, finished } = f.request({
                messages: [{ role: 'user', content: 'synthetic request' }] });
            await finished;
            assert.equal(res.statusCode, status);
            assert.equal(f.calls.length, callCount);
            if (code) assert.equal(JSON.parse(Buffer.concat(res.chunks).toString()).code, code);
            if (expectedProvider) {
                assert.equal(f.calls[0].providerId, expectedProvider);
                assert.equal(f.calls[0].model, 'qwen:latest');
                assert.equal(f.calls[0].backendModelIdentity, String.raw`C:\AI\models\Qwen3-Coder-30B-A3B-Instruct-Q4_K_M.gguf`);
                assert.deepEqual(f.discoveredIdentities, [String.raw`C:\AI\models\Qwen3-Coder-30B-A3B-Instruct-Q4_K_M.gguf`]);
                assert.equal(decodeURIComponent(res.headers['X-Chat-Model']), 'qwen:latest');
            }
            assert.deepEqual(f.discoveryCalls, ['llama']);
            assert.equal(f.getStored(), f.stored);
            assert.equal(f.config.defaultId, 'llama');
            assert.equal(f.config.connections[1].model, 'qwen:latest');
        } finally { f.restoreEnvironment(); }
    });
});

test('vision HTTP handler classifies attachment limits before routing or inference', async () => {
    const imageId = n => `${String(n).padStart(8, '0')}-1111-4111-8111-${String(n).padStart(12, '0')}`;
    const messages = count => Array.from({ length: count }, (_, i) => ({ role: 'user', content: `image\n[Chatbot image: ${imageId(i + 1)}]` }));
    for (const [code, status, count] of [
        ['IMAGE_COUNT_LIMIT_EXCEEDED', 413, 5],
        ['IMAGE_PAYLOAD_LIMIT_EXCEEDED', 413, 3],
        ['IMAGE_ATTACHMENT_UNAVAILABLE', 400, 1]
    ]) {
        let routeCalls = 0, inferenceCalls = 0;
        const store = { async expand() { throw Object.assign(new Error('synthetic private storage detail'), { code }); } };
        const captured=[];const f = routedSetup('next-eligible', { captureErrors:captured,imageStore: store,
            visionSelect: async () => { routeCalls++; throw Error('routing must not run'); } });
        try {
            const { res, finished } = f.request({ messages: messages(count) }); await finished;
            const body = JSON.parse(Buffer.concat(res.chunks).toString());
            assert.equal(res.statusCode, status, `${Buffer.concat(res.chunks).toString()} ${JSON.stringify(captured)}`);assert.equal(body.code, code);assert(!JSON.stringify(body).includes('private storage'));
            assert.equal(routeCalls, 0);assert.equal(inferenceCalls, 0);assert.equal(f.calls.length, 0);
        } finally { f.restoreEnvironment(); }
    }
    let routeCalls = 0, inferenceCalls = 0;
    const f = routedSetup('next-eligible', { imageStore: { async expand(_user, _chat, input) { assert.equal(input.length, 4);return input; } },
        visionSelect: async () => { routeCalls++;return { provider: { id: 'ollama', name: 'Ollama', model: 'vision' }, decision: {}, revalidate: async () => true }; },
        visionResponse: { async serve({ res }) { inferenceCalls++;res.writeHead(200, {'Content-Type':'text/event-stream'});res.end('data: [DONE]\n\n'); } } });
    try {
        const { res, finished } = f.request({ messages: messages(4) });await finished;
        assert.equal(res.statusCode, 200);assert.equal(routeCalls, 1);assert.equal(inferenceCalls, 1);assert.equal(f.calls.length, 0);
    } finally { f.restoreEnvironment(); }
});

test('genuine vision provider unavailability keeps its code and manual image validation matches automatic errors', async () => {
    const id = '00000001-1111-4111-8111-000000000001';
    const body = { chatId:'chat-fixture',expectedRevision:1,modelSelectionRevision:0,selection:{providerId:'llama',model:'qwen:latest'},
        messages:[{role:'user',content:`image\n[Chatbot image: ${id}]`}] };
    const auto = routedSetup('next-eligible', { imageStore:{async expand(){return body.messages;}},
        visionSelect:async()=>{throw Object.assign(Error('provider detail'),{code:'VISION_PROVIDER_UNAVAILABLE'});} });
    try {const {res,finished}=auto.request(body);await finished;const result=JSON.parse(Buffer.concat(res.chunks).toString());assert.equal(result.code,'VISION_PROVIDER_UNAVAILABLE');assert.equal(auto.calls.length,0);} finally {auto.restoreEnvironment();}

    for(const [code,status] of [['IMAGE_COUNT_LIMIT_EXCEEDED',413],['IMAGE_PAYLOAD_LIMIT_EXCEEDED',413],['IMAGE_ATTACHMENT_UNAVAILABLE',400]]){
        const manual = routedSetup('next-eligible', { routingEnabled:false,ollamaEnabled:true,selectedProvider:'ollama',
            imageStore:{async expand(){throw Object.assign(Error('private storage detail'),{code});} } });
        try {
            manual.setChatSelection({providerId:'ollama',model:'mistral:latest'},0);
            const request={...body,selection:{providerId:'ollama',model:'mistral:latest'}};
            const {res,finished}=manual.request(request);await finished;const result=JSON.parse(Buffer.concat(res.chunks).toString());
            assert.equal(res.statusCode,status);assert.equal(result.code,code);assert(!JSON.stringify(result).includes('private storage'));assert.equal(manual.calls.length,0);
        } finally {manual.restoreEnvironment();}
    }
});

test('vision HTTP routes expand only the current image and expose the historical-context notice', async () => {
    const messages = Array.from({length:31},(_,i)=>({role:'user',content:`historical ${i}\n[Chatbot image: ${String(i+1).padStart(8,'0')}-1111-4111-8111-${String(i+1).padStart(12,'0')}]`}));
    let preparationCalls=0,storageReads=0,providerCalls=0;
    const imageStore={async prepareInferenceContext(_user,_chat,input){preparationCalls++;storageReads++;assert.equal(input.length,31);return {
        messages:input.map((m,i)=>i===30?{...m,content:[{type:'text',text:'current prompt'},{type:'image_url',image_url:{url:'data:image/png;base64,AA=='}}]}:
            {...m,content:m.content.replace(/\[Chatbot image: [a-f0-9-]{36}\]/,'[Historical image omitted from this request context]')}),
        excludedHistoricalImages:30,imageCount:1,totalBytes:1};}};
    const routedSetupOptions={imageStore,visionSelect:async()=>({provider:{id:'ollama',name:'Ollama fixture',model:'qwen-vl'},decision:{},revalidate:async()=>true}),
        visionResponse:{async serve({res,preparedMessages,excludedHistoricalImages}){providerCalls++;assert.equal(excludedHistoricalImages,30);assert.match(preparedMessages[0].content,/historical 0/);assert.match(preparedMessages[0].content,/omitted from this request context/);assert.equal(preparedMessages.at(-1).content[1].image_url.url,'data:image/png;base64,AA==');res.writeHead(200,{'Content-Type':'text/event-stream','X-Chat-Historical-Images-Excluded':String(excludedHistoricalImages)});res.end('data: [DONE]\n\n');}}};
    const automatic=routedSetup('next-eligible',routedSetupOptions);
    try{const {res,finished}=automatic.request({messages});await finished;assert.equal(res.statusCode,200);assert.equal(preparationCalls,1);assert.equal(storageReads,1);assert.equal(providerCalls,1);}finally{automatic.restoreEnvironment();}

    preparationCalls=0;storageReads=0;providerCalls=0;
    const manual=routedSetup('next-eligible',{...routedSetupOptions,routingEnabled:false,ollamaEnabled:true,selectedProvider:'ollama',
        chat:async(_provider,input)=>{providerCalls++;assert.match(input.messages[0].content,/historical 0/);assert.match(input.messages[0].content,/omitted from this request context/);assert.equal(input.messages.at(-1).content[1].image_url.url,'data:image/png;base64,AA==');return streamingResponse({async read(){return{done:true};}});}});
    try{manual.setChatSelection({providerId:'ollama',model:'mistral:latest'},0);const request={chatId:'chat-fixture',expectedRevision:1,modelSelectionRevision:0,selection:{providerId:'ollama',model:'mistral:latest'},messages};const {res,finished}=manual.request(request);await finished;assert.equal(res.statusCode,200,Buffer.concat(res.chunks).toString());assert.equal(res.headers['X-Chat-Historical-Images-Excluded'],'30');assert.equal(preparationCalls,1);assert.equal(storageReads,1);assert.equal(providerCalls,1,Buffer.concat(res.chunks).toString());}finally{manual.restoreEnvironment();}
});

test('chat selection changed during provider discovery is rejected before inference', async () => {
    const f = routedSetup('next-eligible', { backendModelIdentity: String.raw`C:\AI\models\Qwen.gguf` });
    try {
        f.setOnDiscovery(() => { f.setChatSelection({ providerId: 'llama', model: 'newer' }, 1); });
        const { res, finished } = f.request({ chatId: 'chat-fixture', expectedRevision: 1, modelSelectionRevision: 0,
            selection: { providerId: 'llama', model: 'qwen:latest' }, messages: [{ role: 'user', content: 'synthetic request' }] });
        await finished;
        assert.equal(res.statusCode, 409);
        assert.equal(JSON.parse(Buffer.concat(res.chunks).toString()).code, 'CHAT_MODEL_SELECTION_STALE');
        assert.equal(f.calls.length, 0);
    } finally { f.restoreEnvironment(); }
});

test('null conversation selection preserves the configured application default', async () => {
    const f = routedSetup('next-eligible');
    try {
        f.setChatSelection(null, 0);
        const { res, finished } = f.request({ chatId: 'chat-fixture', expectedRevision: 1, modelSelectionRevision: 0,
            selection: null, messages: [{ role: 'user', content: 'synthetic request' }] });
        await finished;
        assert.equal(res.statusCode, 200);
        assert.equal(f.calls.length, 1);
        assert.equal(f.calls[0].providerId, 'llama');
        assert.equal(f.calls[0].model, 'qwen:latest');
    } finally { f.restoreEnvironment(); }
});

test('text fallback approval issues no inference before approval and consumes one bound approval', async () => {
    const f = routedSetup('ask', { backendModelIdentity: String.raw`C:\AI\models\Qwen.gguf` });
    try {
        const original = { chatId: 'chat-fixture', expectedRevision: 1, modelSelectionRevision: 0, selection: { providerId: 'llama', model: 'qwen:latest' },
            messages: [{ role: 'system', content: '' }, { role: 'user', content: 'synthetic prompt' }] };
        const first = f.request(original);
        await first.finished;
        assert.equal(first.res.statusCode, 409);
        const challenge = JSON.parse(Buffer.concat(first.res.chunks).toString());
        assert.deepEqual(Object.keys(challenge).sort(), ['approval', 'code', 'error']);
        assert.equal(challenge.code, 'TEXT_FALLBACK_CONFIRMATION_REQUIRED');
        assert.match(challenge.approval.id, /^[A-Za-z0-9_-]{43}$/);
        assert.equal(typeof challenge.approval.expiresAt, 'number');
        assert.deepEqual(Object.keys(challenge.approval).sort(), ['alternative', 'executionCost', 'expiresAt', 'id', 'preferred']);
        assert.deepEqual(challenge.approval.preferred, { providerId: 'ollama', providerName: 'ollama',
            model: 'mistral:latest', status: 'unavailable' });
        assert.deepEqual(challenge.approval.alternative, { providerId: 'llama', providerName: 'llama.cpp fixture',
            model: 'qwen:latest', status: 'available' });
        assert.equal(challenge.approval.executionCost, 'local / non-billable');
        assert.equal(f.calls.length, 0);

        const approved = f.request({ ...original, fallbackApprovalId: challenge.approval.id }, {
            'x-chatbot-action': 'fallback-approval', 'sec-fetch-site': 'same-origin',
            origin: 'http://127.0.0.1', host: '127.0.0.1'
        });
        await approved.finished;
        assert.equal(approved.res.statusCode, 200);
        assert.equal(f.calls.length, 1);
        assert.equal(f.calls[0].providerId, 'llama');
        assert.equal(f.config.defaultId, 'llama');
        assert.equal(f.getStored(), f.stored);

        const replay = f.request({ ...original, fallbackApprovalId: challenge.approval.id }, {
            'x-chatbot-action': 'fallback-approval', 'sec-fetch-site': 'same-origin',
            origin: 'http://127.0.0.1', host: '127.0.0.1'
        });
        await replay.finished;
        assert.equal(replay.res.statusCode, 409);
        assert.equal(f.calls.length, 1);
    } finally { f.restoreEnvironment(); }
});

test('Chat renders the serialized fallback challenge before generic error handling and resumes without resaving the user message', () => {
    const source = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
    const send = source.slice(source.indexOf('async function sendMessage()'), source.indexOf('sendButton.addEventListener'));
    const approvalBranch = send.indexOf('let fallbackBody = null');
    const responseHandling = send.slice(send.lastIndexOf('if (response.status === 409)', approvalBranch), send.indexOf('if (!response.ok)', approvalBranch));
    assert.match(responseHandling, /fallbackBody\?\.code === 'TEXT_FALLBACK_CONFIRMATION_REQUIRED'/);
    assert.match(responseHandling, /waitForFallbackApproval\(fallbackBody\.approval, assistantMessage, generation\)/);
    assert.match(responseHandling, /fallbackApprovalId: fallbackBody\.approval\.id/);
    const approvalUi = source.slice(source.indexOf('function waitForFallbackApproval'), source.indexOf('function addCodeCopyButtons'));
    for (const text of ['Preferred model unavailable', 'Proposed alternative:', 'Switch & Continue', 'Cancel Request']) assert(approvalUi.includes(text));
    assert(send.indexOf('waitForFallbackApproval') < send.indexOf('if (!response.ok)', send.indexOf('let fallbackBody = null')));
    assert.equal((send.match(/fetch\(\s*`\/api\/chats\/\$\{encodeURIComponent\(responseChatId\)\}\/messages`/g) || []).length, 1);
});

test('fallback approval cancellation endpoint invalidates challenge without inference', async () => {
    const f = routedSetup('ask', { backendModelIdentity: String.raw`C:\AI\models\Qwen.gguf` });
    try {
        const original = { chatId: 'chat-fixture', expectedRevision: 1, modelSelectionRevision: 0, selection: { providerId: 'llama', model: 'qwen:latest' },
            messages: [{ role: 'system', content: '' }, { role: 'user', content: 'synthetic prompt' }] };
        const first = f.request(original);
        await first.finished;
        const challenge = JSON.parse(Buffer.concat(first.res.chunks).toString()).approval;
        const headers = { 'x-chatbot-action': 'fallback-approval', 'sec-fetch-site': 'same-origin',
            origin: 'http://127.0.0.1', host: '127.0.0.1' };
        const cancelled = f.request({ id: challenge.id, chatId: original.chatId }, headers,
            '/api/chat/fallback-approval/cancel');
        await cancelled.finished;
        assert.equal(cancelled.res.statusCode, 200);
        assert.deepEqual(JSON.parse(Buffer.concat(cancelled.res.chunks).toString()), { cancelled: true });
        const replay = f.request({ ...original, fallbackApprovalId: challenge.id }, headers);
        await replay.finished;
        assert.equal(replay.res.statusCode, 409);
        assert.equal(f.calls.length, 0);
    } finally { f.restoreEnvironment(); }
});

test('text fallback approval is refused when the alternative becomes unavailable', async () => {
    const f = routedSetup('ask', { backendModelIdentity: String.raw`C:\AI\models\Qwen.gguf` });
    try {
        const original = { chatId: 'chat-fixture', expectedRevision: 1, modelSelectionRevision: 0, selection: { providerId: 'llama', model: 'qwen:latest' },
            messages: [{ role: 'system', content: '' }, { role: 'user', content: 'synthetic prompt' }] };
        const first = f.request(original);
        await first.finished;
        const challenge = JSON.parse(Buffer.concat(first.res.chunks).toString()).approval;
        f.setLlamaAvailable(false);
        const approved = f.request({ ...original, fallbackApprovalId: challenge.id }, {
            'x-chatbot-action': 'fallback-approval', 'sec-fetch-site': 'same-origin',
            origin: 'http://127.0.0.1', host: '127.0.0.1'
        });
        await approved.finished;
        assert.equal(approved.res.statusCode, 409);
        assert.equal(JSON.parse(Buffer.concat(approved.res.chunks).toString()).code, 'TEXT_PROVIDER_UNAVAILABLE');
        assert.equal(f.calls.length, 0);
    } finally { f.restoreEnvironment(); }
});

test('text fallback approval does not substitute when the preferred provider recovers', async () => {
    const f = routedSetup('ask', { ollamaEnabled: true, backendModelIdentity: String.raw`C:\AI\models\Qwen.gguf` });
    try {
        const original = { chatId: 'chat-fixture', expectedRevision: 1, modelSelectionRevision: 0, selection: { providerId: 'llama', model: 'qwen:latest' },
            messages: [{ role: 'system', content: '' }, { role: 'user', content: 'synthetic prompt' }] };
        const first = f.request(original);
        await first.finished;
        const challenge = JSON.parse(Buffer.concat(first.res.chunks).toString()).approval;
        f.setOllamaAvailable(true);
        const approved = f.request({ ...original, fallbackApprovalId: challenge.id }, {
            'x-chatbot-action': 'fallback-approval', 'sec-fetch-site': 'same-origin',
            origin: 'http://127.0.0.1', host: '127.0.0.1'
        });
        await approved.finished;
        assert.equal(approved.res.statusCode, 409);
        assert.equal(JSON.parse(Buffer.concat(approved.res.chunks).toString()).code, 'FALLBACK_APPROVAL_STALE');
        assert.equal(f.calls.length, 0);
    } finally { f.restoreEnvironment(); }
});

test('ordinary chat resumes preferred Ollama model after provider recovery', async () => {
    const f = routedSetup('next-eligible', { ollamaAvailable: true, ollamaEnabled: true });
    try {
        const { res, finished } = f.request({
            messages: [{ role: 'user', content: 'synthetic request' }] });
        await finished;
        assert.equal(res.statusCode, 200);
        assert.equal(f.calls.length, 1);
        assert.deepEqual({ providerId: f.calls[0].providerId, model: f.calls[0].model },
            { providerId: 'ollama', model: 'mistral:latest' });
        assert.equal(f.config.defaultId, 'llama');
    } finally { f.restoreEnvironment(); }
});

test('ordinary chat does not retry another provider after generation starts', async () => {
    const f = routedSetup('next-eligible', { ollamaAvailable: true, ollamaEnabled: true, failAfterStart: true });
    try {
        const { res, finished } = f.request({
            messages: [{ role: 'user', content: 'synthetic request' }] });
        await finished;
        assert.equal(f.calls.length, 1);
        assert.equal(f.calls[0].providerId, 'ollama');
        assert.equal(res.statusCode, 500);
    } finally { f.restoreEnvironment(); }
});
