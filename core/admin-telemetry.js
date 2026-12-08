'use strict';
const {execFile} = require('node:child_process');
const {performance} = require('node:perf_hooks');
const GPU_ARGS = ['--query-gpu=uuid,name,driver_version,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,power.limit','--format=csv,noheader,nounits'];
const numeric = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const positiveInt = value => Number.isSafeInteger(value) && value > 0 ? value : null;
const label = value => typeof value === 'string' && value.length <= 256 && !/[\x00-\x1f]/.test(value) ? value : null;
function parseGpu(text) {
    if(!text.trim())throw Error('GPU_EMPTY');
    return text.trim().split(/\r?\n/).filter(Boolean).slice(0,16).map(line => {
        const fields = line.split(',').map(s=>s.trim());
        if (fields.length !== 9 || !/^GPU-[a-f0-9-]+$/i.test(fields[0])) throw Error('GPU_FORMAT');
        const number = i => fields[i] !== '' && /^[\d.]+$/.test(fields[i]) ? numeric(Number(fields[i])) : null;
        const utilization = number(3);
        return {uuid: fields[0], name: label(fields[1]), driver: label(fields[2]),
            utilizationPercent: utilization !== null && utilization <= 100 ? utilization : null,
            memoryUsedMiB: number(4), memoryTotalMiB: number(5), temperatureC: number(6), powerW: number(7), powerLimitW: number(8)};
    });
}
const METRICS = Object.freeze({
    'llamacpp:prompt_tokens_total':'promptTokensTotal', 'llamacpp:tokens_predicted_total':'generatedTokensTotal',
    'llamacpp:prompt_tokens_seconds':'promptTokensPerSecond', 'llamacpp:predicted_tokens_seconds':'generatedTokensPerSecond',
    'llamacpp:requests_processing':'requestsProcessing', 'llamacpp:requests_deferred':'requestsDeferred'
});
function parseMetrics(text) {
    const result=Object.fromEntries(Object.values(METRICS).map(k=>[k,null]));
    const seen=new Set();
    for(const line of text.split(/\r?\n/)) {
        const sample=line.trim();
        if(!sample||sample.startsWith('#'))continue;
        const match=/^(llamacpp:[a-z_]+)(?:\{[^}]*\})?\s+([^\s]+)(?:\s+\d+)?\s*$/.exec(sample);
        if (!match || !Object.hasOwn(METRICS,match[1])) continue;
        const key=METRICS[match[1]];
        result[key]=seen.has(key)||!/^\+?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(match[2])?null:numeric(Number(match[2]));seen.add(key);
    }
    return result;
}
function parseSlots(value) {
    if (!Array.isArray(value) || value.length > 16) {
        return {state:'unavailable',activeRequests:null,promptTokens:null,slots:[]};
    }
    const seen=new Set(),slots=[];
    for(const slot of value) {
        if(!slot||typeof slot!=='object'||!Number.isSafeInteger(slot.id)||slot.id<0||
            seen.has(slot.id)||typeof slot.is_processing!=='boolean') {
            return {state:'unavailable',activeRequests:null,promptTokens:null,slots:[]};
        }
        seen.add(slot.id);
        const contextCapacityTokens=positiveInt(slot.n_ctx);
        const promptTokens=Number.isSafeInteger(slot.n_prompt_tokens)&&slot.n_prompt_tokens>=0
            ?slot.n_prompt_tokens:null;
        slots.push({id:slot.id,isProcessing:slot.is_processing,contextCapacityTokens,promptTokens});
    }
    const promptCounts=slots.map(slot=>slot.promptTokens).filter(value=>value!==null);
    return {
        state:'available',
        activeRequests:slots.filter(slot=>slot.isProcessing).length,
        promptTokens:promptCounts.length?promptCounts.reduce((total,value)=>total+value,0):null,
        slots
    };
}
function readGpu({environment,execFileImpl=execFile}={}) {
    return new Promise((resolve,reject)=>{
        // Fixed executable and arguments, no shell/PATH lookup or browser-supplied options.
        const options={windowsHide:true,shell:false,timeout:2500,maxBuffer:32768,encoding:'utf8'};
        if(environment!==undefined)options.env=environment;
        execFileImpl('C:\\Windows\\System32\\nvidia-smi.exe',GPU_ARGS,options,(error,stdout,stderrOutput)=>{
            if(!error){resolve(stdout);return;}
            const failure=Error('GPU_UNAVAILABLE');
            const detail=String([stdout,stderrOutput,error.stderr].filter(Boolean).join('\n'));
            failure.diagnosticCode=error.code==='ETIMEDOUT'?'ETIMEDOUT':error.code==='ENOENT'?'ENOENT':error.code==='EACCES'?'EACCES':error.killed?'PROCESS_KILLED':/failed to initialize NVML/i.test(detail)?'NVML_INITIALIZATION_FAILED':/driver\/library version mismatch/i.test(detail)?'NVML_VERSION_MISMATCH':/could(?: not|n't) communicate with the NVIDIA driver/i.test(detail)?'NVIDIA_DRIVER_COMMUNICATION_FAILED':/no devices were found/i.test(detail)?'NO_DEVICES':Number.isInteger(error.code)?`NONZERO_EXIT_${error.code}`:'PROCESS_FAILED';
            reject(failure);
        });
    });
}
function createTelemetry({request,gpu=readGpu,now=()=>performance.now(),timestamp=()=>new Date().toISOString()}={}) {
    let cached=null,completed=-Infinity,pending=null;
    async function observe(resource) {
        try {
            const r=await request(resource);
            if(r.status===401||r.status===403)return {state:'authentication_failed'};
            if(r.status===404||r.status===501)return {state:'unsupported'};
            if(r.status===503)return {state:'loading_or_unavailable'};
            if(r.status!==200)return {state:'unavailable'};
            return {state:'available',value:resource==='/metrics'?r.text:JSON.parse(r.text)};
        } catch {return {state:'unavailable'};}
    }
    async function collect() {
        const [gpuResult,health,models,props,metrics,slotObservation]=await Promise.all([
            gpu().then(text=>({state:'available',devices:parseGpu(text)})).catch(()=>({state:'unavailable',devices:[]})),
            observe('/health'),observe('/v1/models'),observe('/props'),observe('/metrics'),observe('/slots')
        ]);
        const modelList=models.value?.data;
        const model=Array.isArray(modelList)&&modelList.length===1?label(modelList[0]?.id):null;
        const runtime=props.value;
        const slots=parseSlots(slotObservation.value);
        const slotState=slotObservation.state==='available'?slots.state:slotObservation.state;
        return {sampledAt:timestamp(),pollIntervalMs:5000,gpu:gpuResult,backend:{
            state:health.state==='available'?(health.value?.status==='ok'?'ready':'unavailable'):health.state,
            model,modelState:models.state,contextPerSlot:positiveInt(runtime?.default_generation_settings?.n_ctx),
            parallelSlots:positiveInt(runtime?.total_slots),propertiesState:props.state,
            metricsState:metrics.state,metrics:metrics.state==='available'?parseMetrics(metrics.value):parseMetrics(''),
            slotState,activeRequests:slotState==='available'?slots.activeRequests:null,
            slotPromptTokens:slotState==='available'?slots.promptTokens:null,contextUsedTokens:null,
            slots:slotState==='available'?slots.slots:[]
        }};
    }
    return async function sample() {
        if(cached&&now()-completed<5000)return cached;
        if(pending)return pending;
        pending=collect().then(value=>{cached=value;completed=now();return value;}).finally(()=>{pending=null;});
        return pending;
    };
}
let sampler;
function getAdminTelemetry() {
    if(!sampler)sampler=createTelemetry({request:require('./llama-client').readTelemetryResource});
    return sampler();
}
module.exports={getAdminTelemetry,createTelemetry,parseGpu,parseMetrics,parseSlots,readGpu};
