'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackgroundTelemetryCollector } = require('../core/background-telemetry-collector');

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

test('collector stop cancels its timer and waits for the active database write', async () => {
    const telemetry = deferred();
    const write = deferred();
    let stored = 0;
    const collector = createBackgroundTelemetryCollector({
        async pollAndStore(load) { await load(); stored++; await write.promise; }
    }, () => telemetry.promise, null);
    collector.setIntervalMs(60000);
    const originalLog = console.log;
    console.log = () => {};
    try {
        collector.start();
        await new Promise(setImmediate);
        let stopped = false;
        const stopping = collector.stop().then(() => { stopped = true; });
        await new Promise(setImmediate);
        assert.equal(stopped, false);
        telemetry.resolve({ state: 'available' });
        await new Promise(setImmediate);
        assert.equal(stored, 1);
        write.resolve();
        await stopping;
        assert.equal(stopped, true);
        assert.equal(collector.isActive(), false);
    } finally {
        console.log = originalLog;
        write.resolve();
        await collector.stop();
    }
});
