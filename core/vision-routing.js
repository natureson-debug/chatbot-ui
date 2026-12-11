'use strict';
const catalog=require('./chat-models'),prefs=require('./routing-preferences'),router=require('./model-router');
const pair=c=>({providerId:c.id,model:c.model});
function failure(code){const e=Error(code);e.code=code;return e;}
function preferences(db,user){const raw=db.prepare('SELECT routing_preferences FROM user_settings WHERE user_id=?').get(user)?.routing_preferences;if(!raw)return prefs.defaults();try{const value=JSON.parse(raw);return prefs.validate(value,Object.values(value.priorities).flat());}catch{return prefs.defaults();}}
// Explicit operator attestation of non-billable providers, never inferred from URL/adapter.
function freeProviders(env=process.env){return new Set((env.CHATBOT_ROUTING_FREE_PROVIDERS||'').split(',').map(s=>s.trim()).filter(Boolean));}
function selectionSnapshot(db,user,chatId){
 const row=db.prepare('SELECT model_selection,model_selection_revision FROM chats WHERE id=? AND user_id=?').get(chatId,user);
 if(!row)return null;
 const raw=row.model_selection;
 if(raw===null)return {raw,value:null,valid:true,revision:row.model_selection_revision};
 try{const value=JSON.parse(raw),normalized=require('./chat-model-selection').pair(value);return {raw,value:normalized===undefined?null:normalized,valid:normalized!==undefined,revision:row.model_selection_revision};}
 catch{return {raw,value:null,valid:false,revision:row.model_selection_revision};}
}
async function select({db,user,chatId,connections,providers,selection,authorize,signal,free=freeProviders()}){
 const settings=preferences(db,user),savedSelection=selectionSnapshot(db,user,chatId);if(!settings.enabled)return null;
 if(!savedSelection||!savedSelection.valid||!require('./chat-model-selection').same(savedSelection.value,selection))throw failure('VISION_ROUTING_CHANGED');
 const config=structuredClone(await connections.read()),defaultModel=selection??catalog.defaultChoice(config,null);
 const profiles=new Map(),availability=new Map();const key=p=>JSON.stringify([p.providerId,p.model]);
 const candidates=[...settings.priorities.vision,...(defaultModel?[defaultModel]:[])];
 let configured=false,unauthorized=false,unavailable=false,capabilityUnverified=false;
 const deadline=AbortSignal.timeout(15000),bounded=signal?AbortSignal.any([signal,deadline]):deadline;
 for(const p of candidates){
  if(!authorize())throw failure('SESSION_EXPIRED');bounded.throwIfAborted();
  if(profiles.has(key(p)))continue;
  try{const c=catalog.resolve(config,p,null);configured=true;if(c.adapter!=='ollama'||!free.has(c.id)){unauthorized=true;continue;}
   const base=config.connections.find(c=>c.id===p.providerId);
   const models=await providers.models(base,{signal:bounded});if(!models.some(m=>m.id===p.model)){unavailable=true;continue;}
   const profile=await providers.capabilities(base,p.model,{signal:bounded});profiles.set(key(p),profile);availability.set(key(p),{...p,state:'available',checkedAt:new Date().toISOString()});
   if(profile?.capabilities?.vision?.state!=='verified')capabilityUnverified=true;
  }catch{unavailable=true;if(bounded.aborted)throw failure('VISION_PROVIDER_UNAVAILABLE');}
 }
 if(!authorize()||(await connections.read()).revision!==config.revision||JSON.stringify(preferences(db,user))!==JSON.stringify(settings))throw failure('VISION_ROUTING_CHANGED');
 const decision=router.decide({config,defaultModel,request:{hasImage:true},priorities:settings.priorities,
  authorize:(p,c)=>authorize()&&c.adapter==='ollama'&&free.has(c.id),costPolicy:()=> 'free',approvePaid:()=>false,
  availability:p=>availability.get(key(p)),capabilities:(c,m)=>profiles.get(key({providerId:c.id,model:m}))});
 if(!decision.selected){
  if(!configured)throw failure('VISION_NO_ELIGIBLE_MODEL_CONFIGURED');
  if(capabilityUnverified)throw failure('VISION_CAPABILITY_NOT_VERIFIED');
  if(unavailable)throw failure('VISION_PROVIDER_UNAVAILABLE');
  if(unauthorized)throw failure('VISION_PROVIDER_NOT_AUTHORIZED');
  throw failure('VISION_NO_ELIGIBLE_MODEL_CONFIGURED');
 }
 if(decision.fallbackUsed&&settings.fallback!=='next-eligible')throw failure(settings.fallback==='ask'?'VISION_FALLBACK_CONFIRMATION_REQUIRED':'VISION_FALLBACK_DISABLED');
 const selected=catalog.resolve(config,decision.selected,null);
 return {provider:{...selected,capabilities:{...selected.capabilities,vision:true}},decision,
  selectionSnapshot:savedSelection,
  revalidate:async()=>authorize()&&(await connections.read()).revision===config.revision&&JSON.stringify(preferences(db,user))===JSON.stringify(settings)&&selectionSnapshot(db,user,chatId)?.raw===savedSelection.raw&&selectionSnapshot(db,user,chatId)?.revision===savedSelection.revision,
  notice:'automatic-vision-routing'};
}
function currentImage(input){const last=input.messages?.at(-1);return last?.role==='user'&&require('./image-attachments').references(last.content).length>0;}
module.exports={select,preferences,freeProviders,currentImage,failure};
