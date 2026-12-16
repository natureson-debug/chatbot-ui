'use strict';
const fs=require('node:fs/promises');
const {API_KEY_FILE}=require('./paths');
const ollamaStream=require('./ollama-stream');
const completionMetrics=require('./completion-metrics');
const contextTelemetry=require('./context-telemetry');
const modelConfig=require('./provider-models');
const {createCloudFetch}=require('./cloud-transport');

async function credential(connection){
 if(connection.credentialRef?.startsWith('protected:'))return require('./protected-credentials').read(connection);
 if(connection.credentialRef===null)return null;
 const value=connection.credentialRef==='local-api-key'?await fs.readFile(API_KEY_FILE,'utf8'):process.env[connection.credentialRef.slice(4)];
 if(typeof value!=='string'||!value.trim()||/[\r\n]/.test(value.trim()))throw Error('Provider credential unavailable');return value.trim();
}

function usable(c){
 const openaiLike=c.adapter==='openai-compatible'||c.adapter==='ollama';
 return {
  streaming:modelConfig.ready(c),
  thinking:c.adapter==='llama.cpp'&&c.capabilities.thinking===true,
  vision:openaiLike&&c.capabilities.vision===true,
  tools:openaiLike&&c.capabilities.tools===true,
  models:c.capabilities.models===true
 };
}

function createAdapter({fetchImpl,secret=credential,onDiagnostics}={}){
 const reportFailure=(callback,stage,httpStatus,errorCode)=>{try{(callback||onDiagnostics)?.({stage,...(httpStatus===undefined?{}:{httpStatus}),...(errorCode?{errorCode}:{})});}catch{}};
 const discover=require('./model-capabilities').createDiscovery();
 const capabilities=(c,model,options={})=>discover(c,model,{fetchImpl:transport(c),secret,signal:options.signal});
 const transport=c=>fetchImpl||createCloudFetch({allowPrivate:c.privateNetwork===true,allowLoopback:require('./connections').isLoopback(new URL(c.endpoint).hostname),allowHttp:new URL(c.endpoint).protocol==='http:'&&(c.allowInsecureHttp===true||require('./connections').isLoopback(new URL(c.endpoint).hostname))});
 function validateMessages(c,input){
  if(!Array.isArray(input.messages))throw Error('Unsupported message content');
  const ok=input.messages.every(m=>m&&['system','user','assistant'].includes(m.role)&&(
   typeof m.content==='string'||
   usable(c).vision&&m.role==='user'&&Array.isArray(m.content)&&m.content.length>0&&m.content.length<=9&&
   m.content.every(p=>p.type==='text'&&typeof p.text==='string'||p.type==='image_url'&&typeof p.image_url?.url==='string'&&/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(p.image_url.url)&&p.image_url.url.length<12000000)
  ));
  if(!ok)throw Error('Unsupported message content');
 }

 function buildChatBody(c,input,structuredOutput){
  const body={model:c.model,messages:input.messages,stream:true};
  if(c.parameters.includes('temperature')){const n=input.temperature??c.modelDefaults?.temperature??0.7;if(typeof n!=='number'||!Number.isFinite(n)||n<0||n>2)throw Error('Invalid temperature');body.temperature=n;}
  if(c.parameters.includes('max_tokens')){const n=input.max_tokens??c.modelDefaults?.max_tokens??512;if(!Number.isSafeInteger(n)||n<1||n>32768)throw Error('Invalid token limit');body.max_tokens=n;}
  if(usable(c).thinking)body.chat_template_kwargs={enable_thinking:input.enable_thinking===true};
  if(c.adapter==='llama.cpp')body.stream_options={include_usage:true};
  if(structuredOutput!==undefined){
   const requested=structuredOutput,mode=requested?.mode;
   if(!['llama.cpp','ollama'].includes(c.adapter)||!['json_schema','json_object'].includes(mode)||c.capabilities?.structuredOutput!==mode||
      (mode==='json_schema'&&(!requested.schema||typeof requested.schema!=='object'||Array.isArray(requested.schema)))||
      (mode==='json_object'&&Object.keys(requested).some(key=>key!=='mode'))||
      (mode==='json_schema'&&Object.keys(requested).some(key=>!['mode','schema'].includes(key)))){
    const error=Error('Native structured output is not qualified for this model');error.code='PROVIDER_STRUCTURED_OUTPUT_UNAVAILABLE';throw error;
   }
   let schemaBytes=0;try{schemaBytes=Buffer.byteLength(JSON.stringify(requested.schema||{}),'utf8');}catch{}
   if(schemaBytes>65536){const error=Error('Native structured output schema is too large');error.code='PROVIDER_STRUCTURED_OUTPUT_UNAVAILABLE';throw error;}
   if(c.adapter==='llama.cpp')body.response_format=mode==='json_schema'?{type:'json_schema',schema:requested.schema}:{type:'json_object'};
   else body.format=mode==='json_schema'?requested.schema:'json';
  }
  return body;
 }

 async function request(c,resource,{signal,body,timeout=120000,returnResponse=false,native=false,onDiagnostics:diagnostics}={}){
  const notify=event=>reportFailure(diagnostics,event.stage,event.httpStatus,event.errorCode);
  let key;
  try{key=await secret(c);}catch{notify({stage:'credential_resolution',errorCode:'PROVIDER_CREDENTIAL_RESOLUTION_FAILED'});const error=Error('Provider credential unavailable');error.code='PROVIDER_CREDENTIAL_RESOLUTION_FAILED';throw error;}
  const headers={'Content-Type':'application/json'};
  if(key){if(c.adapter==='anthropic-messages')headers['x-api-key']=key;else if(c.adapter==='gemini-native')headers['x-goog-api-key']=key;else headers.Authorization='Bearer '+key;}
  if(c.adapter==='anthropic-messages')headers['anthropic-version']='2023-06-01';
  const bounded=timeout===null?null:AbortSignal.timeout(timeout);
  let response;
  try{
   const base=c.adapter==='llama.cpp'?(()=>{const u=new URL(c.endpoint);const p=u.pathname.replace(/\/$/,'');if(!p.endsWith('/v1'))u.pathname=(p||'')+'/v1';return u.href.replace(/\/$/,'');})():c.endpoint.replace(/\/$/,'');
   response=await transport(c)(native?ollamaStream.nativeEndpoint(c.endpoint,resource):base+'/'+resource,{
    method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined,redirect:'error',
    signal:signal&&bounded?AbortSignal.any([signal,bounded]):signal||bounded||undefined
   });
  }catch{notify({stage:'transport',errorCode:'PROVIDER_TRANSPORT_FAILED'});const error=Error('Provider transport unavailable');error.code='PROVIDER_TRANSPORT_FAILED';throw error;}
  if(!response.ok&&!returnResponse){const status=Number.isInteger(response.status)?response.status:null;await response.body?.cancel().catch(()=>{});const structured=Boolean(body&&(Object.hasOwn(body,'response_format')||Object.hasOwn(body,'format')));notify({stage:'upstream_http',httpStatus:status,errorCode:structured?'PROVIDER_STRUCTURED_OUTPUT_UNAVAILABLE':'PROVIDER_UPSTREAM_HTTP_REJECTED'});const error=Error(structured?'Provider rejected native structured output':'Provider rejected the request');error.code=structured?'PROVIDER_STRUCTURED_OUTPUT_UNAVAILABLE':'PROVIDER_UPSTREAM_HTTP_REJECTED';if(structured&&status!==null)error.httpStatus=status;throw error;}
  return response;
 }

 async function chat(c,input,{signal,onProgress,beforeSend,maxOutputTokens,onDiagnostics:diagnostics,structuredOutput}={}){
  if(structuredOutput!==undefined&&!['llama.cpp','ollama'].includes(c.adapter)){const error=Error('Native structured output is unavailable for this adapter');error.code='PROVIDER_STRUCTURED_OUTPUT_UNAVAILABLE';throw error;}
  if(!modelConfig.ready(c))throw Error('Native inference adapter is not implemented yet');
  if(['openai-responses','deepseek-chat'].includes(c.adapter)){
   // Revalidate even direct adapter callers; never trust client-supplied approval.
   const validated=require('./connections').validate({version:1,revision:0,defaultId:c.id,connections:[c]}).connections[0];
   const selected=modelConfig.select(validated,c.model);
   return require(c.adapter==='deepseek-chat'?'./deepseek-chat':'./openai-responses').chat(selected,input,{fetchImpl:transport(selected),secret,signal,onDiagnostics:diagnostics||onDiagnostics,onProgress,beforeSend,maxOutputTokens});
  }
  validateMessages(c,input);
  const body=buildChatBody(c,input,structuredOutput);
  const timeout=c.legacy===true?null:(c.timeoutMs||120000);
  if(c.adapter==='ollama'){
   const messages=body.messages.map(m=>typeof m.content==='string'?m:{role:m.role,content:m.content.filter(p=>p.type==='text').map(p=>p.text).join('\n'),images:m.content.filter(p=>p.type==='image_url').map(p=>p.image_url.url.split(',')[1])});
   const options={};if(body.temperature!==undefined)options.temperature=body.temperature;if(body.max_tokens!==undefined)options.num_predict=body.max_tokens;
   const response=await request(c,'',{signal,body:{model:body.model,messages,stream:true,think:false,options,...(body.format!==undefined?{format:body.format}:{})},timeout,native:true,onDiagnostics:diagnostics});
   return ollamaStream.toSse(response,()=>contextTelemetry.observe(c,{fetchImpl:transport(c),secret,signal}),()=>reportFailure(diagnostics,'streaming',undefined,'PROVIDER_STREAM_FAILED'));
  }
  const response=await request(c,'chat/completions',{signal,body,returnResponse:c.legacy===true,timeout,onDiagnostics:diagnostics});
  return completionMetrics.stream(response,()=>contextTelemetry.observe(c,{fetchImpl:transport(c),secret,signal}),()=>reportFailure(diagnostics,'streaming',undefined,'PROVIDER_STREAM_FAILED'));
 }

 async function complete(c,input,{signal}={}){
  if(!modelConfig.ready(c)||!usable(c).tools)throw Error('Tools unsupported');
  const body={model:c.model,messages:input.messages,tools:input.tools,stream:false};
  if(c.parameters.includes('max_tokens'))body.max_tokens=512;
  const r=await request(c,'chat/completions',{body,signal,timeout:30000});
  let size=0,parts=[];
  for await(const b of r.body){size+=b.length;if(size>262144)throw Error('Provider response too large');parts.push(b);}
  try{
   const result=JSON.parse(Buffer.concat(parts).toString());
   const message=result.choices?.[0]?.message;
   if(!message||message.role!=='assistant')throw Error();
   return {...message,telemetry:{...completionMetrics.normalize(result),...await contextTelemetry.observe(c,{fetchImpl:transport(c),secret,signal})}};
  }catch{throw Error('Invalid provider completion');}
 }

 async function models(c,{signal}={}){
  if(!usable(c).models)throw Error('Model discovery unsupported');
  if(c.adapter==='ollama'){
   const r=await request(c,'api/tags',{signal,timeout:5000,native:true});
   let size=0;const chunks=[];
   for await(const chunk of r.body){size+=chunk.length;if(size>262144)throw Error('Provider response too large');chunks.push(chunk);}
   try{
    const body=JSON.parse(Buffer.concat(chunks).toString());
    if(!Array.isArray(body.models))throw Error();
    const seen=new Set();
    return body.models.slice(0,200).filter(m=>m&&typeof m.name==='string'&&m.name.length>0&&m.name.length<=512&&!seen.has(m.name)&&seen.add(m.name)).map(m=>({id:m.name,name:m.name,providerId:c.id}));
   }catch{throw Error('Invalid model discovery response');}
  }
  const r=await request(c,'models',{signal,timeout:5000});
  let size=0;const chunks=[];
  for await(const chunk of r.body){size+=chunk.length;if(size>262144)throw Error('Provider response too large');chunks.push(chunk);}
  try{
   const body=JSON.parse(Buffer.concat(chunks).toString());
   if(c.adapter==='gemini-native')body.data=body.models?.map(m=>({id:m.name}));
   if(!Array.isArray(body.data))throw Error();
   const seen=new Set();
   return body.data.slice(0,200).filter(m=>m&&typeof m.id==='string'&&m.id.length>0&&m.id.length<=512&&!seen.has(m.id)&&seen.add(m.id)).map(m=>({id:m.id,name:m.id,providerId:c.id}));
  }catch{throw Error('Invalid model discovery response');}
 }

 async function testConnection(c,{signal}={}){
  if(!usable(c).models)throw Error('Model discovery is not enabled for this provider');
  const discovered=await models(c,{signal});
  return {ok:true,models:discovered,capabilities:usable(c)};
 }

 return {usable,chat,complete,models,testConnection,capabilities};
}

module.exports={...createAdapter(),createAdapter,usable};
