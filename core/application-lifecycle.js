'use strict';
const {createGracefulShutdown}=require('./graceful-shutdown');
const {createShutdownCoordinator}=require('./shutdown-coordinator');
const {createDatabaseCleanup}=require('./database-cleanup');
const {createLifecycleOrchestrator}=require('./lifecycle-orchestrator');
const installed=new WeakMap();
function installApplicationLifecycle({server,requestTracker,db,signals=process,platform=process.platform,report=console.log,timeoutMs=38000,gracePeriodMs=30000,cleanupTimeoutMs=2000,resourceCleanupTimeoutMs=5000,beforeDatabaseClose=async()=>{}}) {
    if(installed.has(server))return installed.get(server);
    if(typeof beforeDatabaseClose!=='function')throw new TypeError('beforeDatabaseClose must be a function');
    if(!Number.isSafeInteger(resourceCleanupTimeoutMs)||resourceCleanupTimeoutMs<1)throw new RangeError('resourceCleanupTimeoutMs must be positive');
    const databaseCleanup=createDatabaseCleanup({db});
    let state='Running';
    const lifecycle=createLifecycleOrchestrator({
        shutdownCoordinator:createShutdownCoordinator({requestTracker,timeoutMs,
            gracefulShutdown:createGracefulShutdown({server,gracePeriodMs,cleanupTimeoutMs})}),
        databaseCleanup:{
            async cleanup(shutdownResult) {
                let timer;
                const resourcesStopped=await Promise.race([
                    Promise.resolve().then(beforeDatabaseClose).then(()=>true,()=>false),
                    new Promise(resolve=>{timer=setTimeout(()=>resolve(false),resourceCleanupTimeoutMs);})
                ]);
                clearTimeout(timer);
                if(!resourcesStopped)return {completed:false,reason:'resource-cleanup-incomplete'};
                return databaseCleanup.cleanup(shutdownResult);
            }
        }
    });
    let notification=null;
    function shutdown(){
        if(state==='Running'){
            state='Draining';
            try{report(JSON.stringify({event:'application-shutdown',state,drainTimeoutMs:gracePeriodMs}));}catch{}
        }
        if(!notification)notification=lifecycle.shutdown().then(result=>{
            if(result.completed)state='Stopped';
            try{report(JSON.stringify({event:'application-shutdown',completed:result.completed,databaseClosed:result.databaseClosed,reason:result.reason}));}catch{}
            // Never force exit. An incomplete handler may still use SQLite.
            if(!result.completed)signals.exitCode=1;
            return result;
        },()=>{signals.exitCode=1;return {completed:false,databaseClosed:false,reason:'lifecycle-failed'};});
        return notification;
    }
    const onSignal=()=>{void shutdown();};
    signals.on('SIGINT',onSignal);signals.on('SIGTERM',onSignal);
    if(platform==='win32')signals.on('SIGBREAK',onSignal);
    const api=Object.freeze({shutdown,getState:()=>state});installed.set(server,api);return api;
}
module.exports={installApplicationLifecycle};
