'use strict';
(() => {
 const list=document.getElementById('providerList');
 const editor=document.getElementById('providerEditor');
 const form=document.getElementById('providerForm');
 const status=document.getElementById('connectionStatus');
 const discoverStatus=document.getElementById('providerDiscoverStatus');
 const modelChoices=document.getElementById('providerModelChoices');

 let state={version:1,revision:0,defaultId:'legacy-local',connections:[]};
 let editingId=null;
 let presets=[],modelDraft=[];
 const capabilityPanel=createCapabilityPanel({document,api,notify:message=>globalThis.ChatbotNotifications?.show(message)});
 editor.appendChild(capabilityPanel.root);

 function createCapabilityPanel({document,api,notify}){
  const root=document.createElement('section'),heading=document.createElement('h3'),label=document.createElement('label'),select=document.createElement('select'),refresh=document.createElement('button'),details=document.createElement('div');
  heading.textContent='Model Capabilities';label.textContent='Saved model ';label.appendChild(select);
  refresh.type='button';refresh.className='action-btn';refresh.textContent='Refresh Capabilities';
  details.setAttribute('aria-live','polite');root.append(heading,label,refresh,details);
  let provider=null,epoch=0;
  const clear=()=>{details.textContent='Not checked. Save provider/model changes before refreshing. Discovery does not change inference settings.';};
  select.addEventListener('change',()=>{epoch++;refresh.disabled=!provider;clear();});
  refresh.addEventListener('click',async()=>{
   if(!provider)return;const version=++epoch,id=provider.id,model=select.value;refresh.disabled=true;clear();
   try{
    const result=await api('/api/admin/ai/connections/'+encodeURIComponent(id)+'/capabilities',{method:'POST',body:JSON.stringify({model})});
    if(version!==epoch)return;
    details.replaceChildren();
    for(const [key,name] of [['text','Text'],['vision','Vision'],['tools','Tool calling'],['documents','Document processing (application text extraction)']]){
     const value=result.capabilities?.[key],row=document.createElement('p');
     row.textContent=`${name}: ${['verified','unsupported','unknown'].includes(value?.state)?value.state:'unknown'} | Detection source: ${value?.method||'unavailable'}`;details.appendChild(row);
    }
    const checked=document.createElement('p');checked.textContent='Last checked: '+(Number.isFinite(Date.parse(result.checkedAt))?new Date(result.checkedAt).toLocaleString():'Unavailable');details.appendChild(checked);
    notify({severity:'success',title:'Capabilities refreshed',message:'Metadata checked. Verified means provider-declared, not inference-tested. Documents use application text extraction.'});
   }catch{if(version===epoch){details.textContent='Capabilities unavailable; no current metadata.';notify({severity:'error',title:'Capability discovery failed',message:'Metadata unavailable. Check the saved provider connection.'});}}
   finally{if(version===epoch)refresh.disabled=false;}
  });
  return {root,reset(c){epoch++;provider=c;select.replaceChildren();for(const m of c?.models|| (c?[{id:c.model,name:c.model}]:[])){const option=document.createElement('option');option.value=m.id;option.textContent=m.name||m.id;select.appendChild(option);}select.value=c?.model||'';refresh.disabled=!c;clear();}};
 }

 function setStatus(message,isError=false){
  status.textContent=message||'';
  status.classList.toggle('error',isError);
 }

 function showResult(severity,title,message,fallback=status){
  try{
   if(globalThis.ChatbotNotifications){
    globalThis.ChatbotNotifications.show({severity,title,message});
    fallback.textContent='';
    return;
   }
  }catch{console.warn('Could not display provider notification.');}
  fallback.textContent=message;
 }

 async function api(url,options={}){
  const headers=Object.assign({'Content-Type':'application/json','X-Chatbot-Action':'configure-connections'},options.headers||{});
  const response=await fetch(url,{...options,headers,credentials:'same-origin',cache:'no-store'});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw Error(data.error||`HTTP ${response.status}`);
  return data;
 }

 async function load(){
  try{
   presets=await api('/api/admin/ai/connections/presets');
   const types=document.getElementById('providerType');types.replaceChildren();
   for(const p of presets){const option=document.createElement('option');option.value=p.id;option.textContent=p.name;types.appendChild(option);}
   state=await api('/api/admin/ai/connections');
   render();
   setStatus('');
  }catch(error){setStatus('Provider settings unavailable: '+(error.message||'unknown error'),true);}
 }

 function render(){
  list.replaceChildren();
  for(const c of state.connections){
   const card=document.createElement('article');
   card.className='provider-card'+(c.id===state.defaultId?' default':'');

   const head=document.createElement('div');
   head.className='provider-card-head';

   const title=document.createElement('div');
   title.className='provider-card-title';
   const name=document.createElement('h3');
   name.textContent=c.name;
   const meta=document.createElement('p');
   meta.textContent=c.adapter+' · '+c.endpoint+' · '+(c.enabled===false?'disabled':'enabled');
   title.append(name,meta);

   const actions=document.createElement('div');
   actions.className='provider-card-actions';
   actions.append(button('Edit',()=>edit(c.id),'action-btn'));
   actions.append(button('Discover',()=>discover(c.id),'action-btn'));
   actions.append(button(c.enabled===false?'Enable':'Disable',()=>toggleEnabled(c),'action-btn'));
   actions.append(button('Set Default',()=>setDefault(c.id),'action-btn'));
   actions.append(button('Delete',()=>remove(c),'action-btn delete-btn'));

   head.append(title,actions);
   card.appendChild(head);
   list.appendChild(card);
  }
 }

 function button(label,onClick,className){
  const b=document.createElement('button');
  b.type='button';
  b.textContent=label;
  b.className=className||'';
  b.addEventListener('click',onClick);
  return b;
 }

 function openForm(provider=null){
  capabilityPanel.reset(provider);
  editingId=provider?provider.id:null;
  editor.hidden=false;
  document.getElementById('providerId').value=provider?provider.id:'';
  document.getElementById('providerId').disabled=!!provider;
  document.getElementById('providerName').value=provider?provider.name:'';
  document.getElementById('providerType').value=provider?(provider.providerType|| (provider.adapter==='llama.cpp'?'llama.cpp':provider.adapter==='ollama'?'ollama':'custom')):'custom';
  document.getElementById('providerEndpoint').value=provider?provider.endpoint:'';
  const auth=provider?.credentialRef?.startsWith('protected:')?'protected':provider?.credentialRef==='local-api-key'?'local-key':provider?.credentialRef?'env':'none';
  document.getElementById('providerAuthMode').value=auth;
  document.getElementById('providerCredentialRef').value=provider?.credentialRef&&provider.credentialRef!=='local-api-key'?provider.credentialRef:'';
  document.getElementById('providerModel').value=provider?provider.model:'';
  document.getElementById('providerBackendIdentity').value=provider?.backendModelIdentity??'';
  document.getElementById('providerTimeoutMs').value=provider?.timeoutMs||'';
  document.getElementById('providerEnabled').checked=provider?provider.enabled!==false:true;
  document.getElementById('providerPrivateNetwork').checked=provider?provider.privateNetwork===true:false;
  document.getElementById('providerAllowInsecureHttp').checked=provider?provider.allowInsecureHttp===true:false;
  document.getElementById('providerCapModels').checked=provider?provider.capabilities.models===true:true;
  document.getElementById('providerCapThinking').checked=provider?provider.capabilities.thinking===true:false;
  document.getElementById('providerCapVision').checked=provider?provider.capabilities.vision===true:false;
  document.getElementById('providerCapTools').checked=provider?provider.capabilities.tools===true:false;
  document.getElementById('providerApiKey').value='';document.getElementById('providerStreaming').checked=provider?.streaming!==false;
  modelChoices.replaceChildren();
  discoverStatus.textContent='';
  modelDraft=provider?.models?structuredClone(provider.models):provider?[{id:provider.model,name:provider.model,enabled:true,chat:true,parameters:[...provider.parameters],defaults:{}}]:[];
  renderModels();updateType(false);
 }

 function closeForm(){
  capabilityPanel.reset(null);
  editor.hidden=true;
  editingId=null;document.getElementById('providerApiKey').value='';globalThis.AdminProviderUI?.select(null);
 }

 function collect(){
  const id=document.getElementById('providerId').value.trim();
  if(!/^[a-z][a-z0-9-]{0,47}$/.test(id))throw Error('Provider ID must start with a letter and contain only lowercase letters, digits, and dashes.');
  const name=document.getElementById('providerName').value.trim();
  if(!name)throw Error('Display name is required.');
  const type=document.getElementById('providerType').value;
  const endpoint=document.getElementById('providerEndpoint').value.trim();
  if(!endpoint)throw Error('Base URL is required.');
  const auth=document.getElementById('providerAuthMode').value;
  const credentialRef=auth==='protected'?'protected:'+id:auth==='local-key'?'local-api-key':auth==='env'?document.getElementById('providerCredentialRef').value.trim():null;
  const model=document.getElementById('providerModel').value.trim();
  const backendModelIdentity=document.getElementById('providerBackendIdentity').value;
  if(backendModelIdentity&&!['llama.cpp-openai','llama.cpp'].includes(type))throw Error('Backend identity is only supported for llama.cpp. Clear it before changing provider type.');
  if(!model)throw Error('Default model is required.');
  if(typeof modelDraft!=='undefined'&&!modelDraft.length)throw Error('Add and explicitly approve at least one chat model.');
  const timeoutRaw=document.getElementById('providerTimeoutMs').value;
  const timeoutMs=timeoutRaw?Number(timeoutRaw):null;
  return {
   id,name,...(type==='deepseek'?{streaming:document.getElementById('providerStreaming').checked}:{}),adapter:(typeof presets!=='undefined'?presets.find(p=>p.id===type)?.adapter:null)||type,
   ...(typeof presets!=='undefined'&&presets.some(p=>p.id===type)?{providerType:type}:{}),endpoint,credentialRef,model,timeoutMs,
   ...(typeof modelDraft!=='undefined'&&modelDraft.length?{models:structuredClone(modelDraft)}:{}),
   backendModelIdentity:backendModelIdentity||null,
   parameters:['temperature','max_tokens'],
   capabilities:{
    streaming:true,
    thinking:document.getElementById('providerCapThinking').checked,
    vision:document.getElementById('providerCapVision').checked,
    tools:document.getElementById('providerCapTools').checked,
    models:document.getElementById('providerCapModels').checked
   },
   contextLimit:typeof state!=='undefined'?state.connections.find(c=>c.id===id)?.contextLimit??null:null,
   privateNetwork:document.getElementById('providerPrivateNetwork').checked,
   allowInsecureHttp:document.getElementById('providerAllowInsecureHttp').checked,
   enabled:document.getElementById('providerEnabled').checked
  };
 }

 async function saveProvider(event){
  event.preventDefault();
  const validationMessages=new Set([
   'Provider ID must start with a letter and contain only lowercase letters, digits, and dashes.',
   'Display name is required.',
   'Base URL is required.',
   'Backend identity is only supported for llama.cpp. Clear it before changing provider type.',
   'Default model is required.',
   'Add and explicitly approve at least one chat model.',
   'A provider with this ID already exists. Edit the existing provider instead.'
  ]);
  let outcome;
  try{
   const provider=collect();
   const prior=structuredClone(state);
   const existing=editingId?state.connections.find(c=>c.id===editingId):null;
   if(existing){
    Object.assign(existing,provider);
   }else{
    if(state.connections.some(c=>c.id===provider.id))throw Error('A provider with this ID already exists. Edit the existing provider instead.');
    state.connections.push(provider);
   }
   try{
    await save();
    closeForm();
    render();
    outcome={severity:'success',title:'Provider saved',message:'Provider configuration saved.'};
   }catch(error){
    state=prior;
    throw error;
   }
  }catch(error){
   const safeMessage=error?.message||'Provider configuration could not be saved. Check the settings and try again.';
   outcome={severity:'error',title:'Provider save failed',message:safeMessage};
  }
  showResult(outcome.severity,outcome.title,outcome.message);
 }

 async function save(){
  const saved=await api('/api/admin/ai/connections',{method:'POST',body:JSON.stringify(state)});
  state=saved;
 }

 async function toggleEnabled(provider){
  provider.enabled=provider.enabled===false;
  try{await save();render();showResult('success','Provider updated',provider.enabled?'Provider enabled.':'Provider disabled.');}catch(error){provider.enabled=!provider.enabled;showResult('error','Provider update failed','Provider could not be updated. Check the settings and try again.');}
 }

 async function setDefault(id){
  state.defaultId=id;
  try{await save();render();showResult('success','Provider updated','Default provider updated.');}catch(error){showResult('error','Provider update failed','Default provider could not be updated.');}
 }

 async function remove(provider){
  const confirmed=typeof terminalConfirm==='function'?await terminalConfirm(`Delete provider "${provider.name}"? This does not stop or change any running inference service.`,'DELETE PROVIDER'):window.confirm(`Delete provider "${provider.name}"?`);
  if(!confirmed)return;
  state.connections=state.connections.filter(c=>c.id!==provider.id);
  if(state.defaultId===provider.id)state.defaultId='legacy-local';
  try{await save();render();showResult('success','Provider deleted','Provider deleted.');}catch(error){showResult('error','Provider deletion failed','Provider could not be deleted.');}
 }

 function edit(id){
  const provider=state.connections.find(c=>c.id===id);
  if(provider)openForm(provider);
 }

 async function discover(id){
  discoverStatus.textContent='Discovering models...';
  try{
   const result=await api('/api/admin/ai/connections/'+encodeURIComponent(id)+'/check',{method:'POST',body:'{}'});
   const ids=(result.models||[]).map(m=>m.id);
   modelChoices.replaceChildren();
   for(const modelId of ids){
    const option=document.createElement('option');
    option.value=modelId;
    modelChoices.appendChild(option);
   }
   discoverStatus.textContent='Discovered: '+(ids.join(', ')||'(none)')+'. Capability classification is unknown for OpenAI-compatible model lists.';
   showResult('success','Model discovery complete','Model suggestions are available. Review capabilities before enabling them.',status);
   // Discovery is suggestions only: no approvals, deletions or defaults change.
  }catch(error){discoverStatus.textContent='';showResult('error','Model discovery failed','Model discovery failed. Check the provider connection and try again.',discoverStatus);}
 }


 function updateType(prefill){
  const p=presets.find(p=>p.id===document.getElementById('providerType').value);if(!p)return;
  if(prefill){document.getElementById('providerApiKey').value='';document.getElementById('providerTestStatus').textContent='';}
  globalThis.AdminProviderUI?.select(p.id,document.getElementById('providerAuthMode').value);
  if(prefill&&p.id==='deepseek'){document.getElementById('providerCredentialRef').value='';document.getElementById('providerName').value='DeepSeek';document.getElementById('providerEnabled').checked=false;document.getElementById('providerModel').value=p.models[0];modelDraft=p.models.map(id=>({id,name:id,enabled:true,chat:true,parameters:['max_tokens','temperature'],defaults:{max_tokens:128}}));renderModels();}
  if(prefill){document.getElementById('providerEndpoint').value=p.endpoint;document.getElementById('providerAuthMode').value=p.id==='deepseek'?'protected':p.cloud?'env':'none';}
  document.getElementById('providerProtocolStatus').textContent=p.id==='deepseek'?'Save a protected key and enable DeepSeek safeguards below. Environment references still require the deployment environment gate.':['openai-responses','deepseek-chat'].includes(p.adapter)?'Native text inference requires the server feature gate (disabled by default), a credential reference and an approved model. Enable only model parameters verified as supported.':['anthropic-messages','gemini-native'].includes(p.adapter)?'Configuration and discovery only. Native inference is not implemented.':'Uses the existing adapter; individual model compatibility requires qualification.';
  document.getElementById('providerBackendIdentity').closest('.field-group').querySelector('small').hidden=p.adapter!=='llama.cpp';
  document.getElementById('providerBackendIdentity').disabled=p.adapter!=='llama.cpp';
  if(prefill&&p.adapter!=='llama.cpp')document.getElementById('providerBackendIdentity').value='';
  for(const id of ['providerPrivateNetwork','providerAllowInsecureHttp']){document.getElementById(id).disabled=p.cloud;if(p.cloud&&prefill)document.getElementById(id).checked=false;}
  document.getElementById('providerProtectedKey').hidden=p.id!=='deepseek';document.getElementById('providerStreamingLabel').hidden=p.id!=='deepseek';
  if(p.id==='deepseek')void keyOperation('status');
  updateAuth();
 }
 function updateAuth(){document.getElementById('providerCredentialRef').disabled=document.getElementById('providerAuthMode').value!=='env';globalThis.AdminProviderUI?.select(document.getElementById('providerType').value,document.getElementById('providerAuthMode').value);}
 function renderModels(){
  const root=document.getElementById('providerConfiguredModels');root.replaceChildren();
  for(const m of modelDraft){
   const row=document.createElement('fieldset');row.className='provider-model-row';const legend=document.createElement('legend');legend.textContent=m.id;row.appendChild(legend);
   const input=(labelText,value,type,onchange)=>{const label=document.createElement('label');label.textContent=labelText;const field=document.createElement('input');field.type=type;if(type==='checkbox')field.checked=value;else field.value=value;field.addEventListener('change',()=>onchange(type==='checkbox'?field.checked:field.value));label.appendChild(field);row.appendChild(label);return field;};
   input('Display name',m.name,'text',v=>m.name=v);
   input('Enabled',m.enabled,'checkbox',v=>m.enabled=v);
   input('Administrator-approved chat model',m.chat,'checkbox',v=>m.chat=v);
   for(const capability of ['thinking','vision','tools'])input('Supports '+capability,m.capabilities?.[capability]??document.getElementById('providerCap'+capability[0].toUpperCase()+capability.slice(1)).checked,'checkbox',v=>{m.capabilities={...(m.capabilities||{}),[capability]:v};});
   if(['llama.cpp','llama.cpp-openai','ollama'].includes(document.getElementById('providerType').value)){
    const label=document.createElement('label');label.textContent='Qualified native structured output (verify this backend/model first)';
    const field=document.createElement('select');for(const [value,text] of [['','Unverified'],['unsupported','Unsupported'],['json_schema','JSON Schema'],['json_object','JSON object']]){const option=document.createElement('option');option.value=value;option.textContent=text;field.appendChild(option);}
    field.value=m.capabilities?.structuredOutput||'';field.addEventListener('change',()=>{m.capabilities={...(m.capabilities||{})};if(field.value)m.capabilities.structuredOutput=field.value;else delete m.capabilities.structuredOutput;});label.appendChild(field);row.appendChild(label);
   }
   for(const parameter of ['temperature','max_tokens']){
    input('Supports '+parameter,m.parameters.includes(parameter),'checkbox',v=>{m.parameters=v?[...new Set([...m.parameters,parameter])]:m.parameters.filter(p=>p!==parameter);if(!v)delete m.defaults[parameter];renderModels();});
    const field=input(parameter+' default (optional)',m.defaults[parameter]??'','number',v=>{if(v==='')delete m.defaults[parameter];else m.defaults[parameter]=Number(v);});field.disabled=!m.parameters.includes(parameter);field.step=parameter==='temperature'?'0.1':'1';
   }
   row.appendChild(button('Use as default',()=>{document.getElementById('providerModel').value=m.id;},'action-btn'));
   row.appendChild(button('Remove model',()=>{modelDraft=modelDraft.filter(item=>item!==m);renderModels();},'action-btn'));root.appendChild(row);
  }
 }
 document.getElementById('addProviderModel').addEventListener('click',()=>{
  const field=document.getElementById('providerNewModel'),id=field.value.trim();if(!id||modelDraft.some(m=>m.id===id)){setStatus('Enter a unique model ID.',true);return;}
  modelDraft.push({id,name:id,enabled:true,chat:false,parameters:[],defaults:{},capabilities:{thinking:false,vision:false,tools:false}});field.value='';renderModels();
 });
 document.getElementById('providerType').addEventListener('change',()=>updateType(true));
 document.getElementById('providerAuthMode').addEventListener('change',updateAuth);
 document.getElementById('newProvider').addEventListener('click',()=>openForm(null));
 document.getElementById('cancelProvider').addEventListener('click',closeForm);
 document.getElementById('saveProvider').addEventListener('click',saveProvider);
 document.getElementById('discoverProvider').addEventListener('click',()=>{
  const id=document.getElementById('providerId').value.trim();
  if(!id){discoverStatus.textContent='Enter a provider ID first.';return;}
  if(!state.connections.some(c=>c.id===id)){discoverStatus.textContent='Save this provider before discovering models.';return;}
  discover(id);
 });

 load();

 async function keyOperation(action){
  const indicator=document.getElementById('providerKeyStatus'),result=document.getElementById('providerTestStatus'),field=document.getElementById('providerApiKey');
  if(!editingId){indicator.textContent='Not configured';if(action!=='status')result.textContent='Save the provider disabled first, then edit it.';return;}
  const id=editingId;
  try{
   if(action==='test'&&!window.confirm('This test sends a paid DeepSeek request with at most 16 output tokens. Continue?'))return;
   const options=action==='status'?{}:action==='delete'?{method:'DELETE'}:{method:'POST',body:JSON.stringify(action==='save'?{apiKey:field.value}:{confirmPaidTest:true,model:document.getElementById('providerModel').value})};
   if(action==='save')field.value='';
   const data=await api('/api/admin/ai/connections/'+encodeURIComponent(id)+'/'+(action==='test'?'test':'credential'),options);
   if(editingId!==id)return;
   if(action==='test'){
    result.textContent=globalThis.AdminProviderUI?AdminProviderUI.testResult(data):'Connection test completed. See provider status.';
    const success=data.success===true;
    showResult(success?'success':'error',success?'Connection test complete':'Connection test failed',success?'Connection test succeeded. See the connection details.':'Connection test failed. See the connection details.',status);
   }else{indicator.textContent=data.configured?'Configured':'Not configured';if(action!=='status')showResult('success','Credential updated','Provider credential change saved.',result);if(action==='delete'){document.getElementById('providerEnabled').checked=false;void load();}}
  }catch{if(editingId===id){if(action==='status')result.textContent='Credential status unavailable.';else showResult('error','Provider operation failed','Operation failed. Check the saved provider, credential and DeepSeek safeguards.',result);}}
 }
 document.getElementById('saveProviderKey').addEventListener('click',()=>keyOperation('save'));
 document.getElementById('deleteProviderKey').addEventListener('click',()=>keyOperation('delete'));
 document.getElementById('testProviderKey').addEventListener('click',()=>keyOperation('test'));
})();
