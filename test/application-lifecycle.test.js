'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {EventEmitter}=require('node:events');
const {DatabaseSync}=require('node:sqlite');
const {createRequestTracker}=require('../core/request-tracker');
const {withHttpErrorBoundary}=require('../core/http-error-boundary');
const {installApplicationLifecycle}=require('../core/application-lifecycle');
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
async function setup(t, handler, broken=false,beforeDatabaseClose=async()=>{},lifecycleOverrides={}){
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE example(value TEXT)');const tracker=createRequestTracker();
 const server=http.createServer(withHttpErrorBoundary(tracker.track((q,r)=>handler(q,r,db))));
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const signals=new EventEmitter();let closes=0;const order=[];
 const options={server,requestTracker:tracker,signals,platform:'win32',report(){},timeoutMs:70,gracePeriodMs:20,cleanupTimeoutMs:20,resourceCleanupTimeoutMs:50,
 beforeDatabaseClose:async()=>{order.push('flush');await beforeDatabaseClose();},
 db:{close(){closes++;order.push('database');assert.equal(tracker.getActiveCount(),0);assert.equal(server.listening,false);if(broken)throw Error('synthetic');db.close();}},...lifecycleOverrides};
 const life=installApplicationLifecycle(options);
 t.after(async()=>{server.closeAllConnections();if(server.listening)await new Promise(r=>server.close(r));try{db.close()}catch{}});
 return {db,server,tracker,signals,life,options,closes:()=>closes,order};
}
function request(s){return new Promise((resolve,reject)=>{http.get({host:'127.0.0.1',port:s.address().port,agent:false},r=>{r.resume();r.on('end',resolve)}).on('error',reject)});}
test('real HTTP and SQLite: request finishes before close; signal registration and shutdown are idempotent',async t=>{
 const entered=deferred(),release=deferred();const f=await setup(t,async(q,r,db)=>{entered.resolve();await release.promise;db.prepare('INSERT INTO example VALUES (?)').run('synthetic');r.end('ok');});
 const pending=request(f.server);await entered.promise;
 assert.equal(f.life.getState(),'Running');assert.equal(installApplicationLifecycle(f.options),f.life);assert.equal(f.signals.listenerCount('SIGINT'),1);assert.equal(f.signals.listenerCount('SIGBREAK'),1);
 f.signals.emit('SIGINT');assert.equal(f.life.getState(),'Draining');f.signals.emit('SIGBREAK');f.signals.emit('SIGTERM');assert.equal(f.closes(),0);release.resolve();await pending;
 const result=await f.life.shutdown();assert.equal(result.databaseClosed,true);assert.equal(f.life.getState(),'Stopped');assert.equal(f.closes(),1);assert.throws(()=>f.db.prepare('SELECT 1'));
});

test('new handler admission is rejected with 503 once draining begins',async()=>{
 const tracker=createRequestTracker();let handled=0,status=0,body='';const tracked=tracker.track(()=>{handled++;});tracker.beginDrain();
 await tracked({}, {headersSent:false,destroyed:false,writeHead(code){status=code;},end(value){body=value;}});
 assert.equal(status,503);assert.match(body,/shutting down/i);assert.equal(handled,0);assert.equal(tracker.getActiveCount(),0);
});

test('deadline cancels a streaming request, waits for handler cleanup, closes SQLite and releases the port',async t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'chatbot-shutdown-active-'));
 const file=path.join(directory,'fixture.sqlite');const db=new DatabaseSync(file);db.exec('CREATE TABLE events(value TEXT)');
 const tracker=createRequestTracker();const aborts=new AbortController();let started;
 const handler=(req,res)=>new Promise(resolve=>{
  db.prepare('INSERT INTO events VALUES (?)').run('started');
  res.once('close',()=>{aborts.abort();db.prepare('INSERT INTO events VALUES (?)').run('cancelled-after-deadline');resolve();});
  res.writeHead(200,{'Content-Type':'text/event-stream'});res.write('data: active\n\n');
 });
 const server=http.createServer(tracker.track(handler));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const signals=new EventEmitter();let closeCount=0;
 const life=installApplicationLifecycle({server,requestTracker:tracker,db,signals,platform:'win32',report(){},timeoutMs:250,gracePeriodMs:25,cleanupTimeoutMs:50,resourceCleanupTimeoutMs:100,
  db:{close(){closeCount++;db.close();}}});
 t.after(()=>{try{server.closeAllConnections();}catch{}try{if(server.listening)server.close();}catch{}try{db.close();}catch{}fs.rmSync(directory,{recursive:true,force:true});});
 const port=server.address().port;const client=http.get({host:'127.0.0.1',port,agent:false});client.on('error',()=>{});
 await new Promise(resolve=>client.once('response',response=>response.once('data',resolve)));
 const result=await life.shutdown();assert.equal(result.completed,true);assert.equal(result.databaseClosed,true);assert.equal(aborts.signal.aborted,true);assert.equal(closeCount,1);assert.equal(server.listening,false);
 const reopened=new DatabaseSync(file);try{assert.equal(reopened.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.equal(reopened.prepare('SELECT COUNT(*) AS n FROM events').get().n,2);}finally{reopened.close();}
 const probe=http.createServer();await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(port,'127.0.0.1',resolve);});await new Promise(resolve=>probe.close(resolve));
});

test('background cleanup timeout fails closed and leaves SQLite open',async t=>{
 const f=await setup(t,(q,r)=>r.end('ok'),false,()=>new Promise(()=>{}),{resourceCleanupTimeoutMs:15});await request(f.server);
 const result=await f.life.shutdown();assert.equal(result.completed,false);assert.equal(result.databaseClosed,false);assert.equal(f.closes(),0);assert.equal(f.life.getState(),'Draining');
 assert.equal(f.db.prepare('SELECT 1 AS n').get().n,1);
});
test('disconnected stalled handler prevents SQLite closure even after deadline',async t=>{
 const entered=deferred(),release=deferred();const f=await setup(t,async(q,r)=>{entered.resolve();await release.promise;if(!r.destroyed)r.end();});
 const req=http.get({host:'127.0.0.1',port:f.server.address().port},r=>r.resume());req.on('error',()=>{});await entered.promise;req.destroy();
 const result=await f.life.shutdown();assert.equal(result.completed,false);assert.equal(f.closes(),0);assert.equal(f.signals.exitCode,1);
 assert.equal(f.db.prepare('SELECT 1 AS n').get().n,1);release.resolve();await new Promise(setImmediate);
 assert.equal((await f.life.shutdown()).completed,false);assert.equal(f.closes(),0);
});
test('database closure failure reported once without unhandled rejection',async t=>{
 const f=await setup(t,(q,r)=>r.end('ok'),true);await request(f.server);
 assert.equal((await f.life.shutdown()).completed,false);await f.life.shutdown();assert.equal(f.closes(),1);assert.equal(f.signals.exitCode,1);
});
test('system log flush hook completes before the database is closed',async t=>{
 const f=await setup(t,(q,r)=>r.end('ok'));await request(f.server);
 const result=await f.life.shutdown();
 assert.equal(result.databaseClosed,true);assert.deepEqual(f.order,['flush','database']);
});
