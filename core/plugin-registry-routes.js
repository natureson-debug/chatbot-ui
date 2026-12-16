'use strict';

const registry = require('./plugin-registry');

function sameOrigin(req) {
    const headers = req.headers || {};
    if (headers['sec-fetch-site'] && headers['sec-fetch-site'] !== 'same-origin') return false;
    try {
        const origin = new URL(headers.origin);
        return origin.origin === headers.origin && origin.host === headers.host &&
            (origin.protocol === 'https:' || (origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname)));
    } catch { return false; }
}

async function readJson(req) {
    let body = '';
    for await (const chunk of req) {
        body += chunk;
        if (Buffer.byteLength(body, 'utf8') > 300 * 1024) throw Object.assign(new Error(), { code: 'PLUGIN_REQUEST_TOO_LARGE' });
    }
    try { return JSON.parse(body); } catch { throw Object.assign(new Error(), { code: 'PLUGIN_INVALID_REQUEST' }); }
}

function exactKeys(value, keys) {
    return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));
}

function createRoute({ db, authenticate, revalidate = () => true } = {}) {
    return async function handle(req, res) {
        const send = (status, body) => {
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(body));
        };
        const user = authenticate?.(req);
        if (!user?.id) { send(401, { error: 'Authentication required', code: 'SESSION_EXPIRED' }); return true; }
        const url = new URL(req.url, 'http://localhost');
        if (url.search || !url.pathname.startsWith('/api/plugin-studio/plugins')) return false;
        if (req.method === 'GET' && url.pathname === '/api/plugin-studio/plugins') {
            send(200, registry.listPlugins({ db, ownerId: user.id })); return true;
        }
        const detailVersionPath = /^\/api\/plugin-studio\/plugins\/([a-f0-9-]{36})\/versions\/([^/]+)$/.exec(url.pathname);
        const detailPluginPath = /^\/api\/plugin-studio\/plugins\/([a-f0-9-]{36})$/.exec(url.pathname);
        if (req.method === 'GET' && detailVersionPath) {
            try { send(200, registry.getPluginVersion({ db, ownerId: user.id, pluginId: detailVersionPath[1], version: decodeURIComponent(detailVersionPath[2]) })); }
            catch (error) { send(404, { error: 'Plugin version not found', code: 'PLUGIN_VERSION_NOT_FOUND' }); }
            return true;
        }
        if (req.method === 'GET' && detailPluginPath) {
            try { send(200, registry.getPlugin({ db, ownerId: user.id, pluginId: detailPluginPath[1] })); }
            catch { send(404, { error: 'Plugin not found', code: 'PLUGIN_NOT_FOUND' }); }
            return true;
        }
        if (!['POST', 'PATCH', 'DELETE'].includes(req.method) || !sameOrigin(req)) {
            send(403, { error: 'Same-origin request required', code: 'PLUGIN_REQUEST_FORBIDDEN' }); return true;
        }
        const pluginPath = /^\/api\/plugin-studio\/plugins\/([a-f0-9-]{36})$/.exec(url.pathname);
        const versionsPath = /^\/api\/plugin-studio\/plugins\/([a-f0-9-]{36})\/versions$/.exec(url.pathname);
        const versionPath = /^\/api\/plugin-studio\/plugins\/([a-f0-9-]{36})\/versions\/([^/]+)$/.exec(url.pathname);
        try {
            let result;
            if (req.method === 'POST' && url.pathname === '/api/plugin-studio/plugins') {
                const input = await readJson(req);
                if (!exactKeys(input, ['name', 'description', 'developmentChatId']) || typeof input.name !== 'string' ||
                    input.description !== undefined && typeof input.description !== 'string' || typeof input.developmentChatId !== 'string') {
                    send(400, { error: 'Invalid plugin metadata', code: 'PLUGIN_INVALID_METADATA' }); return true;
                }
                if (!(await revalidate(req, user))) { send(401, { error: 'Session expired', code: 'SESSION_EXPIRED' }); return true; }
                result = registry.createPlugin({ db, ownerId: user.id, name: input.name,
                    description: input.description || '', developmentChatId: input.developmentChatId });
                send(201, result); return true;
            }
            if (req.method === 'POST' && versionsPath) {
                const input = await readJson(req);
                if (!exactKeys(input, ['manifest', 'definition']) || !input.manifest || !input.definition) {
                    send(400, { error: 'Invalid plugin version', code: 'PLUGIN_INVALID_MANIFEST' }); return true;
                }
                if (!(await revalidate(req, user))) { send(401, { error: 'Session expired', code: 'SESSION_EXPIRED' }); return true; }
                result = registry.createVersion({ db, ownerId: user.id, pluginId: versionsPath[1],
                    manifest: input.manifest, definition: input.definition });
                send(201, result); return true;
            }
            if (req.method === 'PATCH' && versionPath) {
                const input = await readJson(req);
                if (!exactKeys(input, ['manifest', 'definition']) || !input.manifest || !input.definition) {
                    send(400, { error: 'Invalid plugin version', code: 'PLUGIN_INVALID_MANIFEST' }); return true;
                }
                if (!(await revalidate(req, user))) { send(401, { error: 'Session expired', code: 'SESSION_EXPIRED' }); return true; }
                result = registry.updateDraftVersion({ db, ownerId: user.id, pluginId: versionPath[1],
                    manifest: input.manifest, definition: input.definition });
                send(200, result); return true;
            }
            if (req.method === 'DELETE' && pluginPath) {
                if (!(await revalidate(req, user))) { send(401, { error: 'Session expired', code: 'SESSION_EXPIRED' }); return true; }
                result = registry.deletePlugin({ db, ownerId: user.id, pluginId: pluginPath[1] });
                send(200, { deleted: result }); return true;
            }
            send(404, { error: 'Plugin not found', code: 'PLUGIN_NOT_FOUND' });
        } catch (error) {
            const status = error.code === 'PLUGIN_NOT_FOUND' ? 404 :
                ['PLUGIN_DELETE_BLOCKED','PLUGIN_VERSION_IMMUTABLE'].includes(error.code) ? 409 : error.code === 'PLUGIN_REQUEST_TOO_LARGE' ? 413 : 400;
            const allowed = new Set(['PLUGIN_OWNER_REQUIRED','PLUGIN_INVALID_METADATA','PLUGIN_STUDIO_CONVERSATION_REQUIRED',
                'PLUGIN_INVALID_MANIFEST','PLUGIN_DEFINITION_TOO_LARGE','PLUGIN_VERSION_NOT_FOUND','PLUGIN_VERSION_IMMUTABLE','PLUGIN_NOT_FOUND',
                'PLUGIN_INVALID_UI_CONTRACT',
                'PLUGIN_INVALID_TRANSITION','PLUGIN_TEST_EVIDENCE_REQUIRED','PLUGIN_DELETE_BLOCKED','PLUGIN_REQUEST_TOO_LARGE','PLUGIN_INVALID_REQUEST']);
            const code = allowed.has(error.code) ? error.code : 'PLUGIN_INVALID_REQUEST';
            send(status, { error: code === 'PLUGIN_NOT_FOUND' ? 'Plugin not found' : 'Plugin operation could not be completed', code });
        }
        return true;
    };
}

module.exports = { createRoute, sameOrigin };
