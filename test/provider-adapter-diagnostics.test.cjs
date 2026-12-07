'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createAdapter}=require('../core/provider-adapter');
const connection={id:'llama',name:'fixture',adapter:'llama.cpp',endpoint:'http://127.0.0.1:8080/v1',model:'qwen:latest',credentialRef:'local-api-key',parameters:['temperature','max_tokens'],enabled:true,capabilities:{streaming:true,thinking:false,vision:false,tools:false,models:true},timeoutMs:180000};
const input={messages:[{role:'user',content:'synthetic prompt'}],temperature:0.7,max_tokens:512};

test('request construction matches configured llama endpoint, model, auth presence and streaming settings',async()=>{
 const calls=[];const adapter=createAdapter({secret:async()=> 'synthetic-secret',fetchImpl:async(url,options)=>{
  if(url.endsWith('/chat/completions')){const body=JSON.parse(options.body);calls.push({url,method:options.method,authPresent:!!options.headers.Authorization,body});return new Response('data: '+JSON.stringify({choices:[{delta:{content:'ok'}}]})+'\n\ndata: [DONE]\n\n');}
  assert(url.endsWith('/props'));return Response.json({model_alias:'qwen:latest',default_generation_settings:{n_ctx:4096}});
 }});
 const response=await adapter.chat(connection,input);await response.text();assert.equal(calls.length,1);
 assert.equal(calls[0].url,'http://127.0.0.1:8080/v1/chat/completions');assert.equal(calls[0].method,'POST');assert.equal(calls[0].authPresent,true);
 assert.equal(calls[0].body.model,'qwen:latest');assert.equal(calls[0].body.stream,true);assert.equal(calls[0].body.temperature,0.7);assert.equal(calls[0].body.max_tokens,512);assert.deepEqual(calls[0].body.stream_options,{include_usage:true});
 assert(!JSON.stringify(calls).includes('synthetic-secret'));
});

test('credential resolution failure is categorized without exposing backend error',async()=>{
 const events=[],adapter=createAdapter({secret:async()=>{throw Error('C:\\private\\key-file synthetic-secret');},fetchImpl:async()=>{throw Error('must not send');},onDiagnostics:e=>events.push(e)});
 await assert.rejects(adapter.chat(connection,input),{code:'PROVIDER_CREDENTIAL_RESOLUTION_FAILED'});assert.deepEqual(events,[{stage:'credential_resolution',errorCode:'PROVIDER_CREDENTIAL_RESOLUTION_FAILED'}]);assert(!JSON.stringify(events).includes('private'));
});

test('transport and upstream HTTP failures are distinguished and sanitized',async()=>{
 const transportEvents=[],transport=createAdapter({secret:async()=> 'synthetic-secret',fetchImpl:async()=>{throw Error('private endpoint and secret');}});
 await assert.rejects(transport.chat(connection,input,{onDiagnostics:e=>transportEvents.push(e)}),{code:'PROVIDER_TRANSPORT_FAILED'});assert.deepEqual(transportEvents,[{stage:'transport',errorCode:'PROVIDER_TRANSPORT_FAILED'}]);
 const httpEvents=[],rejected=createAdapter({secret:async()=> 'synthetic-secret',fetchImpl:async()=>Response.json({error:'private response body'}, {status:401})});
 await assert.rejects(rejected.chat(connection,input,{onDiagnostics:e=>httpEvents.push(e)}),{code:'PROVIDER_UPSTREAM_HTTP_REJECTED'});assert.deepEqual(httpEvents,[{stage:'upstream_http',httpStatus:401,errorCode:'PROVIDER_UPSTREAM_HTTP_REJECTED'}]);assert(!JSON.stringify(httpEvents).includes('private'));
});

test('stream parsing failures are categorized without recording response content',async()=>{
 const events=[],adapter=createAdapter({secret:async()=> 'synthetic-secret',fetchImpl:async url=>{
  if(url.endsWith('/chat/completions'))return new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('data: {malformed synthetic private content}\n\n'));controller.close();}}));
  return Response.json({});
 }});
 const response=await adapter.chat(connection,input,{onDiagnostics:e=>events.push(e)});await assert.rejects(response.text(),/Provider stream unavailable/);
 assert.deepEqual(events,[{stage:'streaming',errorCode:'PROVIDER_STREAM_FAILED'}]);assert(!JSON.stringify(events).includes('synthetic'));
});
