'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite'),{Readable}=require('node:stream');
const schema=require('../core/database-schema'),prefs=require('../core/routing-preferences');
const catalog=[{providerId:'p',model:'one'},{providerId:'p',model:'two'}];
function fixture(t){const db=new DatabaseSync(':memory:');schema.initializeSchema(db);db.exec("INSERT INTO users VALUES('a','A','synthetic',0),('b','B','synthetic',0)");t.after(()=>db.close());return db;}
test('defaults disabled; own preferences roundtrip with order and policies; other settings preserved',t=>{
 const db=fixture(t);assert.equal(prefs.load(db,'a',catalog).enabled,false);const v=prefs.defaults();v.enabled=true;v.priorities.vision=[catalog[1],catalog[0]];v.fallback='never';
 db.prepare("INSERT INTO user_settings(user_id,system_prompt) VALUES('a','keep')").run();prefs.save(db,'a',v,catalog);assert.deepEqual(prefs.load(db,'a',catalog),v);assert.equal(prefs.load(db,'b',catalog).enabled,false);assert.equal(db.prepare("SELECT system_prompt FROM user_settings WHERE user_id='a'").get().system_prompt,'keep');
 schema.initializeSchema(db);assert.deepEqual(prefs.load(db,'a',catalog),v);assert.deepEqual(prefs.load(db,'a',[catalog[0]]).priorities.vision,[catalog[1],catalog[0]]);
});
test('unavailable saved identities survive reads and unrelated saves, but new identities are rejected',t=>{
 const db=fixture(t),v=prefs.defaults();v.enabled=true;v.priorities.text=[catalog[1],catalog[0]];prefs.save(db,'a',v,catalog);
 const reduced=[catalog[0]],shown=prefs.load(db,'a',reduced);assert.deepEqual(shown.priorities.text,[catalog[1],catalog[0]]);
 shown.fallback='next-eligible';prefs.save(db,'a',shown,reduced);assert.deepEqual(prefs.load(db,'a',reduced).priorities.text,[catalog[1],catalog[0]]);
 assert.throws(()=>prefs.save(db,'a',{...shown,priorities:{...shown.priorities,text:[...shown.priorities.text,{providerId:'forged',model:'unregistered'}]}},reduced));
 const withoutUnavailable={...shown,priorities:{...shown.priorities,text:[catalog[0]]}};prefs.save(db,'a',withoutUnavailable,reduced);assert.deepEqual(prefs.load(db,'a',catalog).priorities.text,[catalog[0]]);
});
test('post-task policies persist while preserving existing settings',t=>{
 const db=fixture(t),v=prefs.defaults();v.postTask='keep-specialized';db.prepare('INSERT INTO user_settings(user_id,routing_preferences) VALUES(?,?)').run('a',JSON.stringify(v));
 const loaded=prefs.load(db,'a',catalog);loaded.fallback='next-eligible';assert.equal(prefs.save(db,'a',loaded,catalog).postTask,'keep-specialized');
 assert.equal(prefs.save(db,'a',{...loaded,postTask:'ask'},catalog).postTask,'ask');
 assert.equal(prefs.load(db,'a',catalog).postTask,'ask');
});
test('invalid policies, forged models, duplicate identities and permission fields rejected',()=>{
 for(const patch of [{fallback:'force'},{postTask:'other'},{paidApproved:true},{enabled:'true'},{priorities:{...prefs.defaults().priorities,text:[{providerId:'private',model:'x'}]}},{priorities:{...prefs.defaults().priorities,text:[catalog[0],catalog[0]]}}])assert.throws(()=>prefs.validate({...prefs.defaults(),...patch},catalog));
});
test('actual authenticated endpoint ownership, missing and revoked sessions and CSRF',async t=>{
 const db=fixture(t);async function call(user,method,body,authenticate=()=>user,origin='http://localhost',available=catalog){
  const req=Readable.from(body?[JSON.stringify(body)]:[]);Object.assign(req,{method,headers:{host:'localhost',origin,'x-chatbot-action':'routing-preferences'}});const res={writeHead(n){this.status=n;},end(s){this.body=JSON.parse(s);}};
  await prefs.handle(req,res,{db,user,authenticate,catalog:async()=>available});return res;
 }
 const v=prefs.defaults();v.enabled=true;assert.equal((await call({id:'a'},'POST',v)).status,200);assert.equal((await call({id:'b'},'GET')).body.preferences.enabled,false);assert.deepEqual((await call({id:'a'},'GET')).body.implementedTasks,['text','vision']);assert.equal((await call(null,'GET')).status,401);assert.equal((await call({id:'a'},'POST',v,()=>null)).status,401);assert.equal((await call({id:'a'},'POST',v,()=>({id:'a'}),'https://evil.invalid')).status,403);
 assert.equal((await call({id:'a'},'POST',{...v,userId:'b'})).status,400);assert.equal((await call({id:'a'},'GET')).body.active,false);
});
test('HTTP preferences preserve unavailable priority on GET and unrelated POST',async t=>{
 const db=fixture(t),user={id:'a'},v=prefs.defaults();v.enabled=true;v.priorities.text=[catalog[1],catalog[0]];
 const call=async(method,value,available)=>{const req=Readable.from(value?[JSON.stringify(value)]:[]);Object.assign(req,{method,headers:{host:'localhost',origin:'http://localhost','x-chatbot-action':'routing-preferences'}});const res={writeHead(n){this.status=n;},end(s){this.body=JSON.parse(s);}};await prefs.handle(req,res,{db,user,authenticate:()=>user,catalog:async()=>available});return res;};
 assert.equal((await call('POST',v,catalog)).status,200);const reduced=[catalog[0]],read=await call('GET',null,reduced);assert.deepEqual(read.body.preferences.priorities.text,[catalog[1],catalog[0]]);
 const changed={...read.body.preferences,fallback:'next-eligible'};assert.equal((await call('POST',changed,reduced)).status,200);const raw=JSON.parse(db.prepare('SELECT routing_preferences FROM user_settings WHERE user_id=?').get('a').routing_preferences);assert.deepEqual(raw.priorities.text,[catalog[1],catalog[0]]);
 const forged={...changed,priorities:{...changed.priorities,text:[...changed.priorities.text,{providerId:'not-registered',model:'forged'}]}};assert.equal((await call('POST',forged,reduced)).status,400);
});
test('additive migration rolls back atomically and legacy writes preserve new column',t=>{
 const db=fixture(t);db.exec('ALTER TABLE user_settings DROP COLUMN routing_preferences');db.exec("INSERT INTO user_settings(user_id,system_prompt) VALUES('a','preserve')");const proxy={exec(sql){if(sql.includes('CREATE TABLE IF NOT EXISTS image_attachments'))throw Error('injected migration failure');return db.exec(sql);},prepare:sql=>db.prepare(sql),get isTransaction(){return db.isTransaction;}};
 assert.throws(()=>schema.initializeSchema(proxy));assert(!db.prepare('PRAGMA table_info(user_settings)').all().some(c=>c.name==='routing_preferences'));assert.equal(db.prepare('SELECT system_prompt FROM user_settings').get().system_prompt,'preserve');schema.initializeSchema(db);prefs.save(db,'a',prefs.defaults(),catalog);db.exec("UPDATE user_settings SET temperature=0.2 WHERE user_id='a'");assert.equal(prefs.load(db,'a',catalog).enabled,false);assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
});
test('legacy post-task preferences roundtrip but are absent from settings controls',t=>{
 const fs=require('fs'),ui=fs.readFileSync('public/routing-preferences.js','utf8');assert(ui.includes('Text and image requests can use eligible models'));assert(ui.includes('unavailable (saved priority; remove to clear)'));assert(!ui.includes('After a specialized task'));assert(!ui.includes('Keep specialized model selected'));assert(!ui.includes('Ask before changing selection'));assert(ui.includes('Ask before switching pauses text inference and shows an in-chat approval panel'));assert(ui.includes("['Up',-1]"));assert(ui.includes("['Down',1]"));assert(ui.includes('chatRoutingPreferences={reset'));assert(!ui.includes('localStorage'));assert(ui.includes('ChatbotNotifications'));
 const db=fixture(t);const legacy={...prefs.defaults(),postTask:'keep-specialized'};prefs.save(db,'a',legacy,catalog);assert.equal(prefs.load(db,'a',catalog).postTask,'keep-specialized');assert.equal(prefs.save(db,'a',{...legacy,fallback:'never'},catalog).postTask,'keep-specialized');
});
