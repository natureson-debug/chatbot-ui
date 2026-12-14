'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

function loadTimeout(value) {
    const env = { PATH: process.env.PATH || '', CHATBOT_PORT: '3000' };
    if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
    if (value !== undefined) env.CHATBOT_SHUTDOWN_TIMEOUT_MS = String(value);
    return spawnSync(process.execPath, ['-e', "process.stdout.write(String(require('./core/config').SHUTDOWN_TIMEOUT_MS))"], {
        cwd: root, env, encoding: 'utf8', windowsHide: true
    });
}

test('shutdown timeout defaults to 30 seconds and accepts bounded values', () => {
    assert.equal(loadTimeout(undefined).stdout, '30000');
    assert.equal(loadTimeout(5000).stdout, '5000');
    assert.equal(loadTimeout(300000).stdout, '300000');
});

test('shutdown timeout rejects malformed and out-of-range process values', () => {
    for (const value of ['0', '4999', '300001', '30s', '-1', '01']) {
        const result = loadTimeout(value);
        assert.notEqual(result.status, 0, `accepted invalid value ${value}`);
        assert.match(result.stderr, /CHATBOT_SHUTDOWN_TIMEOUT_MS/);
    }
});
