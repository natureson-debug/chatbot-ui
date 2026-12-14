'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApprovalStore } = require('../core/text-fallback-approvals');

function fixture(options = {}) {
    let time = 1000;
    let counter = 0;
    const store = createApprovalStore({ now: () => time, random: () => Buffer.alloc(32, ++counter),
        ttlMs: options.ttlMs ?? 300000, maxPending: options.maxPending ?? 3 });
    const binding = { userId: 'u1', sessionToken: 'session-one', chatId: 'chat-one',
        request: { chatId: 'chat-one', expectedRevision: 4, messages: [{ role: 'user', content: 'synthetic' }] } };
    const challenge = store.create({ ...binding, preferred: { providerId: 'p1', model: 'm1' },
        alternative: { providerId: 'p2', model: 'm2' }, localNonBillable: true });
    return { store, binding, challenge, now: () => time, advance: ms => { time += ms; } };
}

test('approval is bound to user, session, conversation and immutable request', () => {
    const f = fixture();
    for (const changed of [
        { ...f.binding, userId: 'u2' },
        { ...f.binding, sessionToken: 'another-session' },
        { ...f.binding, chatId: 'another-chat' },
        { ...f.binding, request: { ...f.binding.request, expectedRevision: 5 } }
    ]) assert.equal(f.store.reserve(f.challenge.id, changed), null);
    const reserved = f.store.reserve(f.challenge.id, { ...f.binding,
        request: { ...f.binding.request, fallbackApprovalId: f.challenge.id } });
    assert.deepEqual(reserved.alternative, { providerId: 'p2', model: 'm2' });
    assert.equal(f.store.consume(f.challenge.id), true);
    assert.equal(f.store.reserve(f.challenge.id, f.binding), null);
});

test('approval is single-use under concurrent submissions and cancellation invalidates it', () => {
    const f = fixture();
    assert.ok(f.store.reserve(f.challenge.id, f.binding));
    assert.equal(f.store.reserve(f.challenge.id, f.binding), null);
    assert.equal(f.store.cancel(f.challenge.id, f.binding), false);
    assert.equal(f.store.consume(f.challenge.id), true);
    const other = fixture();
    assert.equal(other.store.cancel(other.challenge.id, other.binding), true);
    assert.equal(other.store.reserve(other.challenge.id, other.binding), null);
});

test('approval expires, malformed identities and paid challenges are refused', () => {
    const f = fixture({ ttlMs: 10 });
    f.advance(10);
    assert.equal(f.store.reserve(f.challenge.id, f.binding), null);
    assert.equal(f.store.create({ ...f.binding, preferred: { providerId: 'p', model: 'x' },
        alternative: { providerId: 'p', model: 'y' }, localNonBillable: false }), null);
    assert.equal(f.store.create({ ...f.binding, preferred: { providerId: 'p', model: 'x' },
        alternative: { providerId: 'p', model: 'y' }, localNonBillable: true }).id.length, 43);
});

test('pending approval storage is bounded', () => {
    const f = fixture({ maxPending: 1 });
    const second = f.store.create({ ...f.binding, preferred: { providerId: 'p1', model: 'm1' },
        alternative: { providerId: 'p2', model: 'm2' }, localNonBillable: true });
    assert.equal(second, null);
    assert.equal(f.store.size(), 1);
});

test('shutdown clear invalidates all pending approval challenges', () => {
    let counter=0;const store=createApprovalStore({random:size=>Buffer.alloc(size,++counter)});
    const first=store.create({userId:'u',sessionToken:'session',chatId:'chat',request:{messages:[]},preferred:{providerId:'p1',model:'m1'},alternative:{providerId:'p2',model:'m2'},localNonBillable:true});
    const second=store.create({userId:'u',sessionToken:'session',chatId:'chat2',request:{messages:[]},preferred:{providerId:'p1',model:'m1'},alternative:{providerId:'p2',model:'m2'},localNonBillable:true});
    assert(first);assert(second);assert.equal(store.size(),2);store.clear();assert.equal(store.size(),0);
    assert.equal(store.reserve(first.id,{userId:'u',sessionToken:'session',chatId:'chat',request:{messages:[]}}),null);
});
