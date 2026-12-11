'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const {createImages}=require('../core/image-attachments');
const {prepareInferenceImages}=require('../core/image-routes');
const {createAdapter}=require('../core/provider-adapter');

function fixture(t){
 const db=new DatabaseSync(':memory:');require('../core/database-schema').initializeSchema(db);
 db.exec("INSERT INTO users VALUES('u','user','synthetic',0),('other','other','synthetic',0); INSERT INTO chats(id,title,user_id) VALUES('c','fixture','u'),('foreign-chat','fixture','other');");
 t.after(()=>db.close());
 let storageReads=0;const storage={get:async()=>{storageReads++;return {base64:'AA==',mime:'image/png'};},save:async()=>{},purge:async()=>{}};
 const images=createImages(db,{storage});
 const id='11111111-1111-4111-8111-111111111111',content='Describe this\n[Chatbot image: '+id+']';
 const messageId=db.prepare("INSERT INTO messages(chat_id,role,content) VALUES('c','user',?)").run(content).lastInsertRowid;
 db.prepare("INSERT INTO image_attachments VALUES(?,'u','c',?,?, 'fixture.png','image/png',1,1,1,0,9999999999999,'bound')").run(id,messageId,id);
 return {db,images,id,content,get storageReads(){return storageReads;}};
}
function addImage(f,n,bytes=1,prefix=''){const id=`${String(n).padStart(8,'0')}-1111-4111-8111-${String(n).padStart(12,'0')}`,content=`${prefix?prefix+'\n':''}image ${n}\n[Chatbot image: ${id}]`;const messageId=f.db.prepare("INSERT INTO messages(chat_id,role,content) VALUES('c','user',?)").run(content).lastInsertRowid;f.db.prepare("INSERT INTO image_attachments VALUES(?,'u','c',?,?, 'fixture.png','image/png',?,1,1,0,9999999999999,'bound')").run(id,messageId,id,bytes);return {role:'user',content};}
async function sendTextToLocalProvider(messages){
 let sent;
 const provider={id:'llama',name:'local',adapter:'llama.cpp',endpoint:'http://127.0.0.1:8080/v1',model:'qwen:latest',credentialRef:null,parameters:[],enabled:true,capabilities:{streaming:true,vision:false,models:true}};
 const adapter=createAdapter({secret:async()=>null,fetchImpl:async(url,options)=>{
  if(url.endsWith('/chat/completions')){sent=JSON.parse(options.body);return new Response('data: '+JSON.stringify({choices:[{delta:{content:'ok'}}]})+'\n\ndata: [DONE]\n\n');}
  return Response.json({model_alias:'qwen:latest'});
 }});
 const response=await adapter.chat(provider,{messages});await response.text();
 assert.deepEqual(sent.messages,messages);
}

test('new conversation text and text following historical image skip vision eligibility',async t=>{
 const f=fixture(t);let reads=0,capabilityChecks=0;
 const connections={read:async()=>{reads++;throw Error('vision selection must not be reached');}};
 const providers={capabilities:async()=>{capabilityChecks++;throw Error('vision metadata must not be read');}};
 const plain={chatId:'new-chat',messages:[{role:'user',content:'Hello'}]};
 assert.deepEqual(await prepareInferenceImages({input:plain,user:'u',connections,providers,images:f.images}),{provider:null,messages:plain.messages,currentImage:false});
 await sendTextToLocalProvider(plain.messages);
 const history={chatId:'c',messages:[{role:'user',content:f.content},{role:'assistant',content:'It is a red square.'},{role:'user',content:'What color did you say?'}],useTools:true};
 const prepared=await prepareInferenceImages({input:history,user:'u',connections,providers,images:f.images});
 assert.equal(prepared.currentImage,false);assert.equal(prepared.provider,null);assert.deepEqual(prepared.messages,history.messages);
 await sendTextToLocalProvider(prepared.messages);
 assert.equal(reads,0);assert.equal(capabilityChecks,0);
 assert.equal(f.storageReads,0);
});

test('vision context with 5, 10 and 30 historical images expands only the new image',async t=>{
 for(const count of [5,10,30]){
  const f=fixture(t),history=[];
  for(let n=1;n<=count;n++)history.push(n===1?{role:'user',content:f.content}:addImage(f,n));
  const original=f.db.prepare('SELECT COUNT(*) n FROM image_attachments').get().n;
  const current=addImage(f,100+count,1,'New image request');history.push(current);
  const provider={id:'vision',name:'vision',adapter:'ollama',model:'qwen-vl',endpoint:'http://127.0.0.1:11434',enabled:true,parameters:[],credentialRef:null,capabilities:{streaming:true,vision:false}};
  const context=await prepareInferenceImages({input:{chatId:'c',messages:history},user:'u',connections:{read:async()=>({revision:1,defaultId:'vision',connections:[provider]})},providers:{capabilities:async()=>({capabilities:{vision:{state:'verified'}}})},images:f.images});
  assert.equal(context.currentImage,true);assert.equal(context.provider.id,'vision');
  assert.equal(context.excludedHistoricalImages,count);assert.equal(context.imageCount,1);assert.equal(f.storageReads,1);
  assert.match(context.messages[0].content,/Historical image omitted from this request context/);
  assert.match(context.messages[0].content,/Describe this/);
  assert.match(context.messages.at(-1).content[0].text,/^New image request\nimage/);
  assert.equal(context.messages.at(-1).content[1].image_url.url,'data:image/png;base64,AA==');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM image_attachments').get().n,original+1);
  assert.equal(f.db.prepare('SELECT content FROM messages WHERE id=(SELECT message_id FROM image_attachments WHERE id=?)').get(f.id).content,f.content);
  assert.equal(f.db.prepare('SELECT content FROM messages WHERE id=(SELECT message_id FROM image_attachments WHERE id=?)').get(current.content.match(/[a-f0-9-]{36}/)[0]).content,current.content);
 }
});

test('text follow-up accepts a server-bound history larger than the vision expansion cap',async t=>{
 const f=fixture(t),history=[{role:'user',content:f.content}];
 for(let n=2;n<=5;n++){
  const id=`22222222-2222-4222-8222-${String(n).padStart(12,'0')}`;
  const content=`historical image ${n}\n[Chatbot image: ${id}]`;
  const messageId=f.db.prepare("INSERT INTO messages(chat_id,role,content) VALUES('c','user',?)").run(content).lastInsertRowid;
  f.db.prepare("INSERT INTO image_attachments VALUES(?,'u','c',?,?, 'fixture.png','image/png',1,1,1,0,9999999999999,'bound')").run(id,messageId,id);
  history.push({role:'user',content});
 }
 history.push({role:'user',content:'Please continue in text only.'});
 const input={chatId:'c',messages:history};
 const prepared=await prepareInferenceImages({input,user:'u',connections:{read:async()=>{throw Error('must not resolve a vision model');}},providers:{},images:f.images});
 assert.equal(prepared.currentImage,false);assert.deepEqual(prepared.messages,history);
 assert.equal(f.storageReads,0);
 const context=await f.images.prepareInferenceContext('u','c',history);assert.equal(context.excludedHistoricalImages,5);assert.equal(f.storageReads,0);
});

test('text follow-up validates oversized image metadata without loading bytes; vision expansion stays capped',async t=>{
 const f=fixture(t);f.db.prepare('UPDATE image_attachments SET bytes=? WHERE id=?').run(20*1024*1024+1,f.id);
 const input={chatId:'c',messages:[{role:'user',content:f.content},{role:'user',content:'Text follow-up'}]};
 const prepared=await prepareInferenceImages({input,user:'u',connections:{read:async()=>{throw Error('vision selection must not run');}},providers:{},images:f.images});
 assert.equal(prepared.currentImage,false);assert.deepEqual(prepared.messages,input.messages);
 assert.equal(f.storageReads,0);
 await assert.rejects(f.images.expand('u','c',input.messages.slice(0,1)),{code:'IMAGE_PAYLOAD_LIMIT_EXCEEDED'});
});

test('vision expansion accepts four images, rejects five and enforces the combined 20 MiB limit',async t=>{
 const f=fixture(t),four=[{role:'user',content:f.content},... [2,3,4].map(n=>addImage(f,n))];
 const expanded=await f.images.prepareInferenceContext('u','c',four,{includeIndices:[0,1,2,3]});assert.equal(expanded.imageCount,4);assert.equal(f.storageReads,4);
 const five=[...four,addImage(f,5)];await assert.rejects(f.images.prepareInferenceContext('u','c',five,{includeIndices:[0,1,2,3,4]}),{code:'IMAGE_COUNT_LIMIT_EXCEEDED'});
 const payload=[{role:'user',content:f.content},addImage(f,6,10*1024*1024),addImage(f,7,10*1024*1024+1)];
 await assert.rejects(f.images.prepareInferenceContext('u','c',payload,{includeIndices:[0,1,2]}),{code:'IMAGE_PAYLOAD_LIMIT_EXCEEDED'});
});

test('current image still requires verified vision and expands the authorized attachment',async t=>{
 const f=fixture(t);let capabilityChecks=0;
 const provider={id:'vision',name:'vision',adapter:'ollama',model:'qwen-vl',endpoint:'http://127.0.0.1:11434',enabled:true,parameters:[],credentialRef:null,capabilities:{streaming:true,vision:false}};
 const config={revision:4,defaultId:'vision',connections:[provider]};
 const prepared=await prepareInferenceImages({input:{chatId:'c',selection:{providerId:'vision',model:'qwen-vl'},messages:[{role:'user',content:f.content}]},user:'u',connections:{read:async()=>config},providers:{capabilities:async()=>{capabilityChecks++;return {capabilities:{vision:{state:'verified'}}};}},images:f.images});
 assert.equal(prepared.currentImage,true);assert.equal(prepared.provider.id,'vision');assert.equal(capabilityChecks,1);
 assert.equal(prepared.messages[0].content[1].image_url.url,'data:image/png;base64,AA==');
 assert.equal(f.storageReads,1);
});

test('historical and current image references remain bound to the owning user and conversation',async t=>{
 const f=fixture(t),connections={read:async()=>{throw Error('vision routing must not happen for history-only text');}},providers={};
 const forged='[Chatbot image: 22222222-2222-4222-8222-222222222222]';
 await assert.rejects(prepareInferenceImages({input:{chatId:'c',messages:[{role:'user',content:forged},{role:'user',content:'follow-up'}]},user:'u',connections,providers,images:f.images}));
 await assert.rejects(prepareInferenceImages({input:{chatId:'foreign-chat',messages:[{role:'user',content:f.content},{role:'user',content:'follow-up'}]},user:'u',connections,providers,images:f.images}));
 const provider={id:'vision',name:'vision',adapter:'ollama',model:'qwen-vl',endpoint:'http://127.0.0.1:11434',enabled:true,parameters:[],credentialRef:null,capabilities:{streaming:true,vision:false}};
 const config={revision:4,defaultId:'vision',connections:[provider]};
 await assert.rejects(prepareInferenceImages({input:{chatId:'c',selection:{providerId:'vision',model:'qwen-vl'},messages:[{role:'user',content:forged}]},user:'u',connections:{read:async()=>config},providers:{capabilities:async()=>({capabilities:{vision:{state:'verified'}}})},images:f.images}));
});
