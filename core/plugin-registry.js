'use strict';

const { createHash, randomUUID } = require('node:crypto');

const RUNTIMES = new Set(['declarative', 'isolated-executable']);
const STATES = new Set(['Draft', 'Testing', 'Approved', 'Active', 'Disabled', 'Failed']);
const NEXT = {
    Draft: new Set(['Testing']),
    Testing: new Set(['Approved', 'Failed']),
    Approved: new Set(['Active', 'Disabled']),
    Active: new Set(['Disabled']),
    Disabled: new Set(['Active']),
    Failed: new Set()
};

function canonical(value, depth = 0) {
    if (depth > 32) throw codeError('PLUGIN_INVALID_MANIFEST');
    if (Array.isArray(value)) {
        if (value.length > 2048) throw codeError('PLUGIN_INVALID_MANIFEST');
        return `[${value.map(item => canonical(item, depth + 1)).join(',')}]`;
    }
    if (value && typeof value === 'object') {
        const keys = Object.keys(value);
        if (keys.length > 512) throw codeError('PLUGIN_INVALID_MANIFEST');
        return `{${keys.sort().map(key => `${JSON.stringify(key)}:${canonical(value[key], depth + 1)}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

function hash(value) { return createHash('sha256').update(value).digest('hex'); }
function record(value) { return value && typeof value === 'object' && !Array.isArray(value); }
function boundedJson(value, maxBytes) {
    if (!record(value)) throw codeError('PLUGIN_INVALID_MANIFEST');
    const text = canonical(value);
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw codeError('PLUGIN_DEFINITION_TOO_LARGE');
    return text;
}
function codeError(code) { const error = new Error(code); error.code = code; return error; }
function safeText(value, max, required = false) {
    if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw codeError('PLUGIN_INVALID_METADATA');
    return value.trim();
}
function validObjectSchema(value) {
    return record(value) && value.type === 'object' && value.additionalProperties === false &&
        record(value.properties) && Object.keys(value.properties).length <= 64 &&
        Array.isArray(value.required) && value.required.length <= 64 &&
        value.required.every(key => typeof key === 'string' && Object.hasOwn(value.properties, key));
}
function pluginId(value) {
    if (typeof value !== 'string' || !/^[a-f0-9-]{36}$/i.test(value)) throw codeError('PLUGIN_NOT_FOUND');
    return value.toLowerCase();
}
function versionInput(manifest, definition, expectedPluginId) {
    const keys = ['manifestVersion','pluginId','version','apiVersion','name','description','entryPoint','runtime',
        'inputSchema','outputSchema','permissions','interaction'];
    const requiredKeys = keys.filter(key => key !== 'interaction');
    if (!record(manifest) || Object.keys(manifest).some(key => !keys.includes(key)) || requiredKeys.some(key => !Object.hasOwn(manifest, key)) ||
        manifest.interaction !== undefined && !['interactive', 'tool', 'hybrid'].includes(manifest.interaction) ||
        manifest.manifestVersion !== 1 || manifest.apiVersion !== '1' ||
        manifest.pluginId !== expectedPluginId || typeof manifest.version !== 'string' ||
        !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version) ||
        !safeText(manifest.name, 80, true) || typeof manifest.description !== 'string' || manifest.description.length > 500 ||
        typeof manifest.entryPoint !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/.test(manifest.entryPoint) || manifest.entryPoint.includes('..') ||
        !record(manifest.runtime) || Object.keys(manifest.runtime).length !== 1 || !RUNTIMES.has(manifest.runtime.kind) ||
        !validObjectSchema(manifest.inputSchema) || !validObjectSchema(manifest.outputSchema) ||
        !record(manifest.permissions) || Object.keys(manifest.permissions).some(key => !['network','filesystem','database'].includes(key)) ||
        Object.keys(manifest.permissions).length !== 3 || !Array.isArray(manifest.permissions.network) ||
        !Array.isArray(manifest.permissions.filesystem) || !Array.isArray(manifest.permissions.database) ||
        manifest.permissions.network.length || manifest.permissions.filesystem.length || manifest.permissions.database.length) {
        throw codeError('PLUGIN_INVALID_MANIFEST');
    }
    if (Object.hasOwn(definition || {}, 'ui')) {
        try {
            if (manifest.runtime.kind !== 'declarative') throw new Error();
            require('./declarative-plugin-runtime').validateUiContract(definition.ui, manifest.interaction, manifest.inputSchema, manifest.outputSchema);
        } catch (error) {
            if (error.code === 'PLUGIN_INVALID_UI_CONTRACT') throw error;
            throw codeError('PLUGIN_INVALID_UI_CONTRACT');
        }
    }
    const manifestJson = boundedJson(manifest, 65536);
    const definitionJson = boundedJson(definition, 262144);
    return {
        version: manifest.version,
        manifestVersion: 1,
        runtimeKind: manifest.runtime.kind,
        manifestJson,
        definitionJson,
        manifestHash: hash(manifestJson),
        definitionHash: hash(definitionJson)
    };
}

function validateVersionProposal({ manifest, definition, expectedPluginId }) {
    const validated = versionInput(manifest, definition, expectedPluginId);
    if (validated.runtimeKind !== 'declarative') throw codeError('PLUGIN_RUNTIME_NOT_SUPPORTED');
    const parsedManifest = JSON.parse(validated.manifestJson);
    const parsedDefinition = JSON.parse(validated.definitionJson);
    const validation = require('./declarative-plugin-runtime').validateDefinition({ definition: parsedDefinition,
        inputSchema: parsedManifest.inputSchema, outputSchema: parsedManifest.outputSchema, interaction: parsedManifest.interaction });
    return { manifest: parsedManifest, definition: parsedDefinition, manifestHash: validated.manifestHash,
        definitionHash: validated.definitionHash, validation };
}

function transaction(db, callback) {
    const nested = db.isTransaction;
    db.exec(nested ? 'SAVEPOINT plugin_registry' : 'BEGIN IMMEDIATE');
    try {
        const result = callback();
        db.exec(nested ? 'RELEASE plugin_registry' : 'COMMIT');
        return result;
    } catch (error) {
        db.exec(nested ? 'ROLLBACK TO plugin_registry; RELEASE plugin_registry' : 'ROLLBACK');
        throw error;
    }
}

function createPlugin({ db, ownerId, name, description = '', developmentChatId, now = new Date().toISOString(), id = randomUUID() }) {
    if (typeof ownerId !== 'string' || !ownerId.trim()) throw codeError('PLUGIN_OWNER_REQUIRED');
    const safeName = safeText(name, 80, true), safeDescription = safeText(description, 500);
    if (typeof developmentChatId !== 'string' || !developmentChatId) throw codeError('PLUGIN_STUDIO_CONVERSATION_REQUIRED');
    const idValue = pluginId(id);
    return transaction(db, () => {
        const chat = db.prepare('SELECT id FROM chats WHERE id=? AND user_id=? AND conversation_kind=?')
            .get(developmentChatId, ownerId, 'plugin-studio');
        if (!chat) throw codeError('PLUGIN_STUDIO_CONVERSATION_REQUIRED');
        db.prepare(`INSERT INTO chatbot_plugins
            (plugin_id,owner_id,name,description,development_chat_id,created_at,modified_at)
            VALUES(?,?,?,?,?,?,?)`).run(idValue, ownerId, safeName, safeDescription, developmentChatId, now, now);
        return { pluginId: idValue, ownerId, name: safeName, description: safeDescription,
            developmentChatId, activeVersion: null, createdAt: now, modifiedAt: now };
    });
}

function createVersion({ db, ownerId, pluginId: rawId, manifest, definition, now = new Date().toISOString() }) {
    const id = pluginId(rawId);
    return transaction(db, () => {
        const plugin = db.prepare('SELECT plugin_id FROM chatbot_plugins WHERE plugin_id=? AND owner_id=? AND deleted_at IS NULL')
            .get(id, ownerId);
        if (!plugin) throw codeError('PLUGIN_NOT_FOUND');
        const version = versionInput(manifest, definition, id);
        db.prepare(`INSERT INTO chatbot_plugin_versions
            (plugin_id,version,manifest_version,runtime_kind,manifest_json,definition_json,manifest_hash,definition_hash,lifecycle_state,created_at,modified_at)
            VALUES(?,?,?,?,?,?,?,?,'Draft',?,?)`).run(id, version.version, version.manifestVersion,
            version.runtimeKind, version.manifestJson, version.definitionJson, version.manifestHash,
            version.definitionHash, now, now);
        db.prepare('UPDATE chatbot_plugins SET modified_at=? WHERE plugin_id=? AND owner_id=?').run(now, id, ownerId);
        return { pluginId: id, version: version.version, runtimeKind: version.runtimeKind,
            manifestHash: version.manifestHash, definitionHash: version.definitionHash,
            lifecycleState: 'Draft', createdAt: now };
    });
}

function updateDraftVersion({ db, ownerId, pluginId: rawId, manifest, definition, now = new Date().toISOString() }) {
    const id = pluginId(rawId);
    return transaction(db, () => {
        const version = versionInput(manifest, definition, id);
        const row = db.prepare(`SELECT v.lifecycle_state FROM chatbot_plugin_versions v
            JOIN chatbot_plugins p ON p.plugin_id=v.plugin_id
            WHERE v.plugin_id=? AND v.version=? AND p.owner_id=? AND p.deleted_at IS NULL`)
            .get(id, version.version, ownerId);
        if (!row) throw codeError('PLUGIN_VERSION_NOT_FOUND');
        if (row.lifecycle_state !== 'Draft') throw codeError('PLUGIN_VERSION_IMMUTABLE');
        db.prepare(`UPDATE chatbot_plugin_versions SET manifest_version=?,runtime_kind=?,manifest_json=?,definition_json=?,
            manifest_hash=?,definition_hash=?,modified_at=? WHERE plugin_id=? AND version=? AND lifecycle_state='Draft'`)
            .run(version.manifestVersion, version.runtimeKind, version.manifestJson, version.definitionJson,
                version.manifestHash, version.definitionHash, now, id, version.version);
        db.prepare('UPDATE chatbot_plugins SET modified_at=? WHERE plugin_id=? AND owner_id=?').run(now, id, ownerId);
        return { pluginId: id, version: version.version, runtimeKind: version.runtimeKind,
            manifestHash: version.manifestHash, definitionHash: version.definitionHash, lifecycleState: 'Draft', modifiedAt: now };
    });
}

function applyGeneratedProposal({ db, ownerId, developmentChatId, pluginId: rawId, allocatedPluginId, version, expectedHashes, manifest, definition }) {
    return transaction(db, () => {
        const chat = db.prepare('SELECT id FROM chats WHERE id=? AND user_id=? AND conversation_kind=?')
            .get(developmentChatId, ownerId, 'plugin-studio');
        if (!chat) throw codeError('PLUGIN_STUDIO_CONVERSATION_REQUIRED');
        if (!rawId) {
            const id = pluginId(allocatedPluginId);
            if (manifest.pluginId !== id || manifest.version !== version) throw codeError('PLUGIN_INVALID_MANIFEST');
            const validated = validateVersionProposal({ manifest, definition, expectedPluginId: id });
            const plugin = createPlugin({ db, ownerId, name: validated.manifest.name,
                description: validated.manifest.description, developmentChatId, id });
            const created = createVersion({ db, ownerId, pluginId: id,
                manifest: validated.manifest, definition: validated.definition });
            return { ...created, pluginId: plugin.pluginId, created: true };
        }
        const id = pluginId(rawId);
        if (!expectedHashes || typeof expectedHashes.manifestHash !== 'string' || typeof expectedHashes.definitionHash !== 'string') {
            throw codeError('PLUGIN_PROPOSAL_STALE');
        }
        const row = db.prepare(`SELECT v.lifecycle_state,v.manifest_hash,v.definition_hash,p.development_chat_id
            FROM chatbot_plugin_versions v JOIN chatbot_plugins p ON p.plugin_id=v.plugin_id
            WHERE v.plugin_id=? AND v.version=? AND p.owner_id=? AND p.deleted_at IS NULL`)
            .get(id, version, ownerId);
        if (!row || row.development_chat_id !== developmentChatId || row.lifecycle_state !== 'Draft' ||
            row.manifest_hash !== expectedHashes.manifestHash || row.definition_hash !== expectedHashes.definitionHash) {
            throw codeError('PLUGIN_PROPOSAL_STALE');
        }
        const validated = validateVersionProposal({ manifest, definition, expectedPluginId: id });
        if (validated.manifest.version !== version) throw codeError('PLUGIN_INVALID_MANIFEST');
        const updated = updateDraftVersion({ db, ownerId, pluginId: id,
            manifest: validated.manifest, definition: validated.definition });
        db.prepare('UPDATE chatbot_plugins SET name=?,description=?,modified_at=? WHERE plugin_id=? AND owner_id=?')
            .run(validated.manifest.name, validated.manifest.description, new Date().toISOString(), id, ownerId);
        return { ...updated, created: false };
    });
}

function transitionVersion({ db, ownerId, pluginId: rawId, version, nextState, testEvidence, now = new Date().toISOString() }) {
    const id = pluginId(rawId);
    if (!STATES.has(nextState)) throw codeError('PLUGIN_INVALID_TRANSITION');
    return transaction(db, () => {
        const row = db.prepare(`SELECT v.lifecycle_state,v.definition_hash,v.manifest_hash,v.manifest_json,
            v.definition_json,v.runtime_kind,p.active_version
            FROM chatbot_plugin_versions v JOIN chatbot_plugins p ON p.plugin_id=v.plugin_id
            WHERE v.plugin_id=? AND v.version=? AND p.owner_id=? AND p.deleted_at IS NULL`).get(id, version, ownerId);
        if (!row) throw codeError('PLUGIN_VERSION_NOT_FOUND');
        if (!NEXT[row.lifecycle_state]?.has(nextState)) throw codeError('PLUGIN_INVALID_TRANSITION');
        if (nextState === 'Testing') {
            if (row.runtime_kind !== 'declarative') throw codeError('PLUGIN_RUNTIME_NOT_SUPPORTED');
            let manifest, definition;
            try { manifest = JSON.parse(row.manifest_json); definition = JSON.parse(row.definition_json); }
            catch { throw codeError('PLUGIN_INVALID_DEFINITION'); }
            if (hash(canonical(manifest)) !== row.manifest_hash || hash(canonical(definition)) !== row.definition_hash) {
                throw codeError('PLUGIN_DEFINITION_HASH_MISMATCH');
            }
            require('./declarative-plugin-runtime').validateDefinition({ definition,
                inputSchema: manifest.inputSchema, outputSchema: manifest.outputSchema, interaction: manifest.interaction });
        }
        if (nextState === 'Approved' && (!testEvidence || Object.keys(testEvidence).some(key =>
            !['passed','definitionHash','manifestHash','testRunId'].includes(key)) || testEvidence.passed !== true ||
            testEvidence.definitionHash !== row.definition_hash || testEvidence.manifestHash !== row.manifest_hash ||
            typeof testEvidence.testRunId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(testEvidence.testRunId))) {
            throw codeError('PLUGIN_TEST_EVIDENCE_REQUIRED');
        }
        const approvalEvidenceHash = nextState === 'Approved' ? hash(canonical(testEvidence)) : null;
        if (nextState === 'Active') {
            if (row.active_version && row.active_version !== version) {
                db.prepare(`UPDATE chatbot_plugins SET active_version=NULL WHERE plugin_id=? AND owner_id=?`).run(id, ownerId);
                db.prepare(`UPDATE chatbot_plugin_versions SET lifecycle_state='Disabled',modified_at=?
                    WHERE plugin_id=? AND version=? AND lifecycle_state='Active'`).run(now, id, row.active_version);
            }
            db.prepare(`UPDATE chatbot_plugin_versions SET lifecycle_state='Active',modified_at=? WHERE plugin_id=? AND version=?`).run(now, id, version);
            db.prepare('UPDATE chatbot_plugins SET active_version=?,modified_at=? WHERE plugin_id=? AND owner_id=?').run(version, now, id, ownerId);
        } else {
            if (nextState === 'Disabled' && row.active_version === version) {
                db.prepare('UPDATE chatbot_plugins SET active_version=NULL,modified_at=? WHERE plugin_id=? AND owner_id=?').run(now, id, ownerId);
            }
            db.prepare(`UPDATE chatbot_plugin_versions SET lifecycle_state=?,modified_at=?,
                approved_by=CASE WHEN ?='Approved' THEN ? ELSE approved_by END,
                approved_at=CASE WHEN ?='Approved' THEN ? ELSE approved_at END,
                approval_test_run_id=CASE WHEN ?='Approved' THEN ? ELSE approval_test_run_id END,
                approval_evidence_hash=CASE WHEN ?='Approved' THEN ? ELSE approval_evidence_hash END
                WHERE plugin_id=? AND version=?`).run(nextState, now, nextState, ownerId, nextState, now,
                nextState, nextState === 'Approved' ? testEvidence.testRunId : null,
                nextState, approvalEvidenceHash, id, version);
        }
        db.prepare('UPDATE chatbot_plugins SET modified_at=? WHERE plugin_id=? AND owner_id=?').run(now, id, ownerId);
        return { pluginId: id, version, lifecycleState: nextState };
    });
}

// Internal runner entry point for a trusted test harness or a later isolated
// invocation broker. It is intentionally not wired to an HTTP route.
function executeRegisteredVersion({ db, ownerId, pluginId: rawId, version, input, purpose = 'invoke' }) {
    const id = pluginId(rawId);
    if (!['test', 'invoke'].includes(purpose)) throw codeError('PLUGIN_EXECUTION_FORBIDDEN');
    const row = db.prepare(`SELECT v.manifest_json,v.definition_json,v.manifest_hash,v.definition_hash,
        v.runtime_kind,v.lifecycle_state FROM chatbot_plugin_versions v
        JOIN chatbot_plugins p ON p.plugin_id=v.plugin_id
        WHERE v.plugin_id=? AND v.version=? AND p.owner_id=? AND p.deleted_at IS NULL`).get(id, version, ownerId);
    if (!row) throw codeError('PLUGIN_VERSION_NOT_FOUND');
    if (row.runtime_kind !== 'declarative') throw codeError('PLUGIN_RUNTIME_NOT_SUPPORTED');
    if (purpose === 'test' ? row.lifecycle_state !== 'Testing' : row.lifecycle_state !== 'Active') {
        throw codeError('PLUGIN_VERSION_NOT_EXECUTABLE');
    }
    let manifest, definition;
    try { manifest = JSON.parse(row.manifest_json); definition = JSON.parse(row.definition_json); }
    catch { throw codeError('PLUGIN_INVALID_DEFINITION'); }
    if (hash(canonical(manifest)) !== row.manifest_hash || hash(canonical(definition)) !== row.definition_hash) {
        throw codeError('PLUGIN_DEFINITION_HASH_MISMATCH');
    }
    return require('./declarative-plugin-runtime').executeDefinition({ definition,
        expectedDefinitionHash: row.definition_hash, input,
        inputSchema: manifest.inputSchema, outputSchema: manifest.outputSchema, interaction: manifest.interaction });
}

function listPlugins({ db, ownerId }) {
    if (typeof ownerId !== 'string' || !ownerId.trim()) throw codeError('PLUGIN_OWNER_REQUIRED');
    return db.prepare(`SELECT p.plugin_id AS pluginId,p.name,p.description,p.visibility,p.development_chat_id AS developmentChatId,
        p.active_version AS activeVersion,p.created_at AS createdAt,p.modified_at AS modifiedAt,
        v.version,v.runtime_kind AS runtimeKind,json_extract(v.manifest_json,'$.interaction') AS interaction,
        v.manifest_hash AS manifestHash,v.definition_hash AS definitionHash,
        v.lifecycle_state AS lifecycleState,v.approved_at AS approvedAt,v.created_at AS versionCreatedAt
        FROM chatbot_plugins p LEFT JOIN chatbot_plugin_versions v ON v.plugin_id=p.plugin_id
        WHERE p.owner_id=? AND p.deleted_at IS NULL ORDER BY p.modified_at DESC,v.created_at`).all(ownerId);
}

function getPlugin({ db, ownerId, pluginId: rawId }) {
    const id = pluginId(rawId);
    const plugin = db.prepare(`SELECT plugin_id AS pluginId,name,description,visibility,
        development_chat_id AS developmentChatId,active_version AS activeVersion,created_at AS createdAt,
        modified_at AS modifiedAt FROM chatbot_plugins WHERE plugin_id=? AND owner_id=? AND deleted_at IS NULL`).get(id, ownerId);
    if (!plugin) throw codeError('PLUGIN_NOT_FOUND');
    const versions = db.prepare(`SELECT version,runtime_kind AS runtimeKind,manifest_hash AS manifestHash,
        definition_hash AS definitionHash,lifecycle_state AS lifecycleState,approved_by AS approvedBy,
        approved_at AS approvedAt,approval_test_run_id AS approvalTestRunId,
        approval_evidence_hash AS approvalEvidenceHash,created_at AS createdAt,modified_at AS modifiedAt
        FROM chatbot_plugin_versions WHERE plugin_id=? ORDER BY created_at DESC,version DESC`).all(id);
    return { ...plugin, versions };
}

function getPluginVersion({ db, ownerId, pluginId: rawId, version }) {
    const id = pluginId(rawId);
    const row = db.prepare(`SELECT v.version,v.runtime_kind AS runtimeKind,v.manifest_json AS manifestJson,
        v.definition_json AS definitionJson,v.manifest_hash AS manifestHash,v.definition_hash AS definitionHash,
        v.lifecycle_state AS lifecycleState,v.approved_by AS approvedBy,v.approved_at AS approvedAt
        FROM chatbot_plugin_versions v JOIN chatbot_plugins p ON p.plugin_id=v.plugin_id
        WHERE v.plugin_id=? AND v.version=? AND p.owner_id=? AND p.deleted_at IS NULL`).get(id, version, ownerId);
    if (!row) throw codeError('PLUGIN_VERSION_NOT_FOUND');
    try {
        const { manifestJson, definitionJson, ...metadata } = row;
        return { ...metadata, manifest: JSON.parse(manifestJson), definition: JSON.parse(definitionJson) };
    }
    catch { throw codeError('PLUGIN_INVALID_MANIFEST'); }
}

function deletePlugin({ db, ownerId, pluginId: rawId, now = new Date().toISOString() }) {
    const id = pluginId(rawId);
    return transaction(db, () => {
        const plugin = db.prepare('SELECT active_version FROM chatbot_plugins WHERE plugin_id=? AND owner_id=? AND deleted_at IS NULL').get(id, ownerId);
        if (!plugin) throw codeError('PLUGIN_NOT_FOUND');
        const running = db.prepare("SELECT 1 FROM chatbot_plugin_versions WHERE plugin_id=? AND lifecycle_state='Testing' LIMIT 1").get(id);
        if (plugin.active_version || running) throw codeError('PLUGIN_DELETE_BLOCKED');
        db.prepare('UPDATE chatbot_plugins SET deleted_at=?,modified_at=? WHERE plugin_id=? AND owner_id=?').run(now, now, id, ownerId);
        return true;
    });
}

module.exports = { RUNTIMES, STATES, canonical, createPlugin, createVersion, updateDraftVersion, validateVersionProposal, applyGeneratedProposal,
    transitionVersion, executeRegisteredVersion, listPlugins, getPlugin, getPluginVersion, deletePlugin };
