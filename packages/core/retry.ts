import {AppError} from './contracts.js';

/**
 * Bounded retry for temporary failures of an outside service (one HTTP 503 from the free voice
 * service stopped a whole production). Only the same request to the same provider is repeated; nothing switches provider,
 * model or plan. A permanent error (rejected key, payment, bad input) fails at once.
 */
const TRANSIENT_CODES=new Set(['TTS_PROVIDER_FAILED','TTS_RATE_LIMITED','TTS_AUDIO_INVALID','MUSIC_SOURCE_UNAVAILABLE','MUSIC_RATE_LIMITED','MUSIC_NETWORK_ERROR','MUSIC_TIMEOUT']);
export function isTransientFailure(error:unknown):boolean{
 if(error instanceof AppError){
  if(!TRANSIENT_CODES.has(error.code))return false;
  // A daily or plan quota does not come back in seconds; retrying only spends more of it.
  if(/per[- ]day|daily|quota|credits?\b/i.test(error.message))return false;
  // A provider answer with a 4xx status other than 408/409/425/429 is the request's fault, not a passing outage.
  const status=/HTTP (\d{3})/.exec(error.message)?.[1];
  return !status||/^(?:5\d\d|408|409|425|429)$/.test(status);
 }
 const e=error as {name?:string;code?:string;cause?:{code?:string}}|null;
 if(e?.name==='AbortError')return false;
 // fetch() network failures: reset connections, DNS hiccups, timeouts.
 return e?.name==='TypeError'||/^(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|UND_ERR_\w+)$/.test(e?.code??e?.cause?.code??'');
}

const wait=(ms:number,signal?:AbortSignal)=>new Promise<void>((resolve,reject)=>{
 if(signal?.aborted){reject(signal.reason??new Error('Cancelled'));return;}
 const timer=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},ms);
 const stop=()=>{clearTimeout(timer);reject(signal?.reason??new Error('Cancelled'));};
 signal?.addEventListener('abort',stop,{once:true});
});

/** Runs work; on a temporary failure waits and runs it again (default 3 s, 10 s, 30 s), then gives the last error. */
export async function retryTransient<T>(work:()=>Promise<T>,options:{signal?:AbortSignal;delaysMs?:readonly number[];onRetry?:(attempt:number,error:unknown)=>void}={}):Promise<T>{
 const delays=options.delaysMs??[3_000,10_000,30_000];
 for(let attempt=0;;attempt++){
  try{return await work();}
  catch(error){
   if(attempt>=delays.length||!isTransientFailure(error)||options.signal?.aborted)throw error;
   options.onRetry?.(attempt+1,error);await wait(delays[attempt],options.signal);
  }
 }
}
