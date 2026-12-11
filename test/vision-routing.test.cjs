'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite'),{EventEmitter}=require('node:events');
const routing=require('../core/vision-routing'),prefs=require('../core/routing-preferences'),response=require('../core/vision-response');
function fixture(t){const db=new DatabaseSync(':memory:');require('../core/database-schema').initializeSchema(db);db.exec("INSERT INTO users VALUES('u','U','unused',0),('other','Other','unused',0);INSERT INTO chats(id,title,user_id) VALUES('chat','Test','u')");t.after(()=>db.close());
 const config={version:1,revision:1,defaultId:'p1',connections:[1,2].map(n=>({id:'p'+n,name:'Provider '+n,model:'m'+n,adapter:'ollama',enabled:true,parameters:[],capabilities:{streaming:true,models:true}}))};
 const pairs=config.connections.map(c=>({providerId:c.id,model:c.model}));db.prepare("UPDATE chats SET model_selection=? WHERE id='chat'").run(JSON.stringify(pairs[0]));const value=prefs.defaults();value.enabled=true;value.priorities.vision=[pairs[1],pairs[0]];value.fallback='next-eligible';prefs.save(db,'u',value,pairs);
 const providers={models:async c=>[{id:c.model}],capabilities:async(c,m)=>require('../core/model-capabilities').classify(c,m,{capabilities:['completion','vision']},new Date().toISOString())};
 return {db,user:'u',chatId:'chat',connections:{read:async()=>config},providers,selection:pairs[0],authorize:()=>true,free:new Set(['p1','p2']),config,pairs,value};}
test('enabled image chooses priority; disabled and text-only triggers unchanged',async t=>{const f=fixture(t),before=JSON.stringify(f.selection);const r=await routing.select(f);assert.equal(r.provider.id,'p2');assert.equal(JSON.stringify(f.selection),before);assert.equal(f.config.defaultId,'p1');assert.equal(routing.currentImage({messages:[{role:'user',content:'text'}]}),false);prefs.save(f.db,'u',{...f.value,enabled:false},f.pairs);f.providers.models=()=>{throw Error('must not discover');};assert.equal(await routing.select(f),null);});
test('availability fallback obeys next, ask and never without inference',async t=>{const f=fixture(t);f.providers.models=async c=>c.id==='p2'?[]:[{id:c.model}];assert.equal((await routing.select(f)).provider.id,'p1');for(const [policy,code] of [['ask','VISION_FALLBACK_CONFIRMATION_REQUIRED'],['never','VISION_FALLBACK_DISABLED']]){prefs.save(f.db,'u',{...f.value,fallback:policy},f.pairs);await assert.rejects(routing.select(f),{code});}});
test('unknown/unsupported metadata, unavailable models and unapproved cost fail closed',async t=>{const f=fixture(t);await assert.rejects(routing.select({...f,free:new Set()}),{code:'VISION_PROVIDER_NOT_AUTHORIZED'});for(const capabilities of [[],['completion']]){f.providers.capabilities=async(c,m)=>require('../core/model-capabilities').classify(c,m,{capabilities},new Date().toISOString());await assert.rejects(routing.select(f),{code:'VISION_CAPABILITY_NOT_VERIFIED'});}await assert.rejects(routing.select({...f,authorize:()=>false}),{code:'SESSION_EXPIRED'});});
test('routing reports sanitized reasons for unauthorized, unavailable and unverified candidates',async t=>{
 const f=fixture(t);await assert.rejects(routing.select({...f,free:new Set()}),{code:'VISION_PROVIDER_NOT_AUTHORIZED'});
 f.providers.models=async()=>{throw Error('sensitive endpoint detail');};await assert.rejects(routing.select(f),{code:'VISION_PROVIDER_UNAVAILABLE'});
 f.providers.models=async c=>[{id:c.model}];f.providers.capabilities=async(c,m)=>({providerId:c.id,model:m,checkedAt:new Date().toISOString(),capabilities:{vision:{state:'unknown'}}});
 await assert.rejects(routing.select(f),{code:'VISION_CAPABILITY_NOT_VERIFIED'});
 const disabled=prefs.defaults();prefs.save(f.db,'u',disabled,f.pairs);assert.equal(await routing.select(f),null);
});
test('failed route evaluation leaves the already bound image available in conversation history',async t=>{
 const f=fixture(t),input=bind(f);await assert.rejects(routing.select({...f,free:new Set()}),{code:'VISION_PROVIDER_NOT_AUTHORIZED'});
 const row=f.db.prepare('SELECT state,message_id FROM image_attachments').get();assert.equal(row.state,'bound');assert(row.message_id);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM image_attachments').get().n,1);
});
test('legacy post-task preference is ignored while fallback and route revalidation remain active',async t=>{const f=fixture(t),prior={...f.value,fallback:'ask',postTask:'keep-specialized'};f.db.prepare('UPDATE user_settings SET routing_preferences=? WHERE user_id=?').run(JSON.stringify(prior),'u');f.config.connections.pop();await assert.rejects(routing.select(f),{code:'VISION_FALLBACK_CONFIRMATION_REQUIRED'});prefs.save(f.db,'u',{...f.value,priorities:{...f.value.priorities,vision:[f.pairs[0]]},postTask:'ask'},f.pairs);const r=await routing.select(f);assert.equal(r.notice,'automatic-vision-routing');assert.equal('postTask' in r,false);f.config.revision++;assert.equal(await r.revalidate(),false);});
function bind(f){const id='11111111-1111-4111-8111-111111111111',content='Describe\n[Chatbot image: '+id+']';const m=f.db.prepare("INSERT INTO messages(chat_id,role,content) VALUES('chat','user',?)").run(content).lastInsertRowid;f.db.prepare("INSERT INTO image_attachments VALUES(?,'u','chat',?,?, 'test.png','image/png',1,1,1,0,9999999999999,'bound')").run(id,m,id);return {chatId:'chat',expectedRevision:0,messages:[{role:'user',content}]};}
class Reply extends EventEmitter{constructor(){super();this.destroyed=false;this.headersSent=false;this.output='';}writeHead(status,headers){this.status=status;this.headers=headers;this.headersSent=true;}write(s){this.output+=s;}end(s=''){this.output+=s;this.writableFinished=true;}}
test('streaming persists actual execution once; duplicate request blocked across new coordinator',async t=>{const f=fixture(t),input=bind(f),routed=await routing.select(f);let calls=0;f.providers.chat=async(c,i)=>{calls++;assert.equal(c.id,'p2');assert(Array.isArray(i.messages[0].content));return new Response('data: '+JSON.stringify({choices:[{delta:{content:'red'}}],telemetry:{generatedTokens:1}})+'\n\ndata: [DONE]\n\n');};const images={expand:async()=>[{role:'user',content:[{type:'text',text:'Describe'},{type:'image_url',image_url:{url:'data:image/png;base64,AA=='}}]}]};
 for(let i=0;i<2;i++){const res=new Reply();await response.serve({...f,req:{},res,input,routed,images});assert.equal(res.status,i?409:200);}
 assert.equal(calls,1);assert.equal(f.config.defaultId,'p1');const rows=f.db.prepare("SELECT * FROM messages WHERE role='assistant'").all();assert.equal(rows.length,1);assert.equal(rows[0].content,'red');assert.equal(rows[0].response_status,'completed');assert.equal(JSON.parse(rows[0].telemetry_json).model,'m2');assert.equal(prefs.load(f.db,'u',f.pairs).enabled,true);
});
test('legacy Keep and Ask preferences never mutate vision conversation selection; telemetry keeps execution identity',async t=>{
 for(const postTask of ['keep-specialized','ask']){
  const f=fixture(t),before=f.db.prepare("SELECT model_selection,model_selection_revision FROM chats WHERE id='chat'").get(),input=bind(f);
  prefs.save(f.db,'u',{...f.value,postTask},f.pairs);const routed=await routing.select(f);let calls=0;
  f.providers.chat=async()=>{calls++;return new Response('data: '+JSON.stringify({choices:[{delta:{content:'answer'}}],telemetry:{generatedTokens:2}})+'\n\ndata: [DONE]\n\n');};
  const res=new Reply();await response.serve({...f,req:{},res,input,routed,images:{expand:async()=>input.messages}});
  assert.equal(calls,1);assert.equal(res.status,200);
  const after=f.db.prepare("SELECT model_selection,model_selection_revision FROM chats WHERE id='chat'").get();assert.deepEqual(after,before);
  const assistant=f.db.prepare("SELECT telemetry_json FROM messages WHERE role='assistant'").get();assert.deepEqual(((j)=>({provider:j.provider,providerId:j.providerId,model:j.model}))(JSON.parse(assistant.telemetry_json)),{provider:'Provider 2',providerId:'p2',model:'m2'});
  assert.match(res.output,/"responseStatus":"completed"/);assert.doesNotMatch(res.output,/postTaskSelection/);
 }
});
test('reservation rejects foreign image and stale revision before upstream',async t=>{const f=fixture(t),input=bind(f),r=await routing.select(f);assert.throws(()=>response.reserve(f.db,'other',input,r.provider,()=>true));assert.throws(()=>response.reserve(f.db,'u',{...input,expectedRevision:1},r.provider,()=>true));assert.equal(f.db.prepare("SELECT COUNT(*) n FROM messages WHERE role='assistant'").get().n,0);});
test('failed inference keeps one failed record and never retries automatically',async t=>{const f=fixture(t),input=bind(f),routed=await routing.select(f);f.providers.chat=async()=>{throw Error('private upstream detail');};const res=new Reply();await response.serve({...f,req:{},res,input,routed,images:{expand:async()=>input.messages}});assert.equal(f.db.prepare("SELECT response_status FROM messages WHERE role='assistant'").get().response_status,'failed');assert(!res.output.includes('private'));});
test('client disconnect aborts upstream and preserves partial cancelled response',async t=>{
 const f=fixture(t),input=bind(f),routed=await routing.select(f);let aborted=false;
 f.providers.chat=async(c,i,{signal})=>new Response(new ReadableStream({start(controller){signal.addEventListener('abort',()=>{aborted=true;controller.error(Error('cancelled'));},{once:true});controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify({choices:[{delta:{content:'partial'}}]})+'\n\n'));}}));
 const res=new Reply();res.write=function(s){this.output+=s;this.destroyed=true;this.emit('close');};
 await response.serve({...f,req:{},res,input,routed,images:{expand:async()=>input.messages}});
 assert.equal(aborted,true);const saved=f.db.prepare("SELECT content,response_status FROM messages WHERE role='assistant'").get();assert.equal(saved.content,'partial');assert.equal(saved.response_status,'cancelled');
});
