import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';
import https from 'node:https';
import {AppError} from '../core/contracts.js';

export function publicAddress(address:string) {
 if(isIP(address)===4){const [a,b,c]=address.split('.').map(Number);return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===0||b===168||b===88&&c===99)||a===100&&b>=64&&b<=127||a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113);}
 // Public global IPv6 only. Mapped IPv4, link-local, unique-local and metadata are excluded.
 if(isIP(address)!==6||address.includes('.'))return false;const [left,right='']=address.toLowerCase().split('::'),a=left?left.split(':'):[],b=right?right.split(':'):[];const words=[...a,...Array(Math.max(0,8-a.length-b.length)).fill('0'),...b].map(word=>parseInt(word,16));if(words.length!==8||words.some(word=>!Number.isInteger(word)))return false;const [first,second]=words;
 return first>=0x2000&&first<0x4000&&first!==0x2002&&first!==0x3fff&&!(first===0x2001&&(second<0x200||second===0xdb8));
}
export function approvedUrl(value:string,hosts:readonly string[]) {
 let url:URL;try{url=new URL(value);}catch{throw new AppError('MUSIC_URL_DENIED','The source URL is invalid.');}
 if(url.protocol!=='https:'||url.username||url.password||url.port&&url.port!=='443'||!hosts.includes(url.hostname)||url.hash)throw new AppError('MUSIC_URL_DENIED','This HTTPS source is not approved for acquisition.');
 return url;
}
export interface RedirectHop {url:string;status:number;location:string}
export interface PublicResponse {body:Buffer;contentType:string;status:number;finalUrl?:string;redirects?:RedirectHop[]}
/** maxRedirects: 0-3 (default 0). totalTimeoutMs: whole-transfer deadline, 1 s-30 min (default 20 s). headerTimeoutMs:
 * time allowed from request start to response headers (default 20 s) — a stalled connect or silent server aborts here
 * instead of hanging until the total deadline. Any response also fails after 20 s without data. */
export interface PublicGetOptions {maxRedirects?:number;totalTimeoutMs?:number;headerTimeoutMs?:number;
 /** Each received piece of the final (non-redirect) body as it arrives, with its content type (live preview streaming). */
 onChunk?:(chunk:Buffer,contentType:string)=>void}
const IDLE_TIMEOUT_MS=20_000;
const HEADER_TIMEOUT_MS=20_000;
const REDIRECT_STATUSES=new Set([301,302,303,307,308]);
/**
 * Pin DNS to a checked public address; no cookies, credentials or environment proxy.
 * Redirects are refused unless the caller opts in with a bounded maxRedirects (at most 3). Each Location is
 * resolved against the current URL and must pass the same HTTPS host allowlist; every hop re-resolves DNS and
 * repeats the public-address check. Loops, downgrades, credentials, ports and fragments are refused.
 */
export async function publicGet(value:string,hosts:readonly string[],maxBytes:number,signal?:AbortSignal,options:PublicGetOptions={}):Promise<PublicResponse> {
 const totalTimeoutMs=options.totalTimeoutMs??20_000;if(!Number.isSafeInteger(totalTimeoutMs)||totalTimeoutMs<1000||totalTimeoutMs>30*60_000)throw new AppError('MUSIC_TIMEOUT_INVALID','Invalid source transfer deadline.');
 const headerTimeoutMs=options.headerTimeoutMs??HEADER_TIMEOUT_MS;if(!Number.isSafeInteger(headerTimeoutMs)||headerTimeoutMs<1000||headerTimeoutMs>5*60_000)throw new AppError('MUSIC_TIMEOUT_INVALID','Invalid source response-header deadline.');
 return followRedirects(value,hosts,options.maxRedirects??0,url=>requestOnce(url,maxBytes,totalTimeoutMs,signal,headerTimeoutMs,options.onChunk));
}
export type SingleRequest=(url:URL)=>Promise<PublicResponse|{redirect:string;status:number}>;
/** Bounded allowlisted redirect policy, separated from transport so it is testable without network access. */
export async function followRedirects(value:string,hosts:readonly string[],maxRedirects:number,request:SingleRequest):Promise<PublicResponse> {
 if(!Number.isSafeInteger(maxRedirects)||maxRedirects<0||maxRedirects>3)throw new AppError('MUSIC_REDIRECT_LIMIT','Invalid source redirect limit.');
 let url=approvedUrl(value,hosts);const visited=new Set([url.href]),redirects:RedirectHop[]=[];
 for(;;){
  const result=await request(url);
  if(!('redirect' in result))return {...result,finalUrl:url.href,redirects};
  if(redirects.length>=maxRedirects)throw new AppError('MUSIC_SOURCE_UNAVAILABLE',`Source returned HTTP ${result.status}; ${maxRedirects?'the redirect limit was reached':'redirects are not followed for this request'}.`,502);
  let next:URL;try{next=new URL(result.redirect,url);}catch{throw new AppError('MUSIC_URL_DENIED','The source redirect location is invalid.');}
  next=approvedUrl(next.href,hosts);if(visited.has(next.href))throw new AppError('MUSIC_URL_DENIED','The source redirected in a loop.');
  visited.add(next.href);redirects.push({url:url.href,status:result.status,location:next.href});url=next;
 }
}
async function requestOnce(url:URL,maxBytes:number,totalTimeoutMs:number,signal?:AbortSignal,headerTimeoutMs:number=HEADER_TIMEOUT_MS,onChunk?:(chunk:Buffer,contentType:string)=>void):Promise<PublicResponse|{redirect:string;status:number}> {if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>32*1024*1024)throw new AppError('MUSIC_RESPONSE_LIMIT','Invalid source response limit.');if(signal?.aborted)throw new AppError('CANCELLED','Music request cancelled.');
 const addresses=await new Promise<{address:string;family:number}[]>((resolve,reject)=>{const abort=()=>finish(new AppError('CANCELLED','Music request cancelled.'));const timer=setTimeout(()=>finish(new AppError('MUSIC_TIMEOUT','Source DNS resolution timed out.')),5000);let done=false;const finish=(error?:Error,value?:any)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);error?reject(error):resolve(value);};signal?.addEventListener('abort',abort,{once:true});lookup(url.hostname,{all:true}).then(value=>finish(undefined,value),()=>finish(new AppError('MUSIC_NETWORK_ERROR','Source DNS could not be resolved.')));});if(!addresses.length||addresses.some(item=>!publicAddress(item.address)))throw new AppError('MUSIC_DESTINATION_DENIED','Source DNS must resolve only to public addresses.');
 const selected=addresses.find(item=>item.family===4)??addresses[0];
 return new Promise((resolve,reject)=>{
  let done=false,idle:NodeJS.Timeout|undefined;const finish=(error?:Error,value?:PublicResponse|{redirect:string;status:number})=>{if(done)return;done=true;clearTimeout(timer);clearTimeout(idle);clearTimeout(headerTimer);signal?.removeEventListener('abort',abort);error?reject(error):resolve(value!);};
  // Connection/header deadline: a stalled TCP connect or a server that never answers aborts here, destroying the socket.
  const headerTimer=setTimeout(()=>{const error=new AppError('MUSIC_TIMEOUT',`Music source did not respond within ${Math.round(headerTimeoutMs/1000)} seconds.`);finish(error);request.destroy(error);},headerTimeoutMs);
  const request=https.get(url,{headers:{'User-Agent':'AlgonneyVideoFactory/0.1 local-media','Accept':'application/json,text/html,audio/*;q=0.8'},lookup:(_host,options,callback)=>{if(typeof options==='object'&&options.all)(callback as Function)(null,[selected]);else(callback as Function)(null,selected.address,selected.family);}},response=>{
   clearTimeout(headerTimer);
   const status=response.statusCode??0;if(REDIRECT_STATUSES.has(status)&&typeof response.headers.location==='string'){response.destroy();finish(undefined,{redirect:response.headers.location,status});return;}if(status!==200){response.destroy();finish(new AppError(status===429?'MUSIC_RATE_LIMITED':'MUSIC_SOURCE_UNAVAILABLE',`Source returned HTTP ${status}.`,502));return;}
   if(Number(response.headers['content-length']??0)>maxBytes){response.destroy();finish(new AppError('MUSIC_RESPONSE_LIMIT','Source response exceeds its allowed size.'));return;}
   const stall=()=>{clearTimeout(idle);idle=setTimeout(()=>{const error=new AppError('MUSIC_TIMEOUT',`Music source sent no data for ${IDLE_TIMEOUT_MS/1000} seconds.`);finish(error);request.destroy(error);},IDLE_TIMEOUT_MS);};stall();
   const chunks:Buffer[]=[],type=String(response.headers['content-type']??'').split(';')[0].toLowerCase();let bytes=0;response.on('data',(chunk:Buffer)=>{stall();bytes+=chunk.length;if(bytes>maxBytes){response.destroy();finish(new AppError('MUSIC_RESPONSE_LIMIT','Source response exceeds its allowed size.'));}else{chunks.push(chunk);try{onChunk?.(chunk,type);}catch{/* a listener never breaks the download */}}});
   response.on('end',()=>finish(undefined,{body:Buffer.concat(chunks),contentType:String(response.headers['content-type']??'').split(';')[0].toLowerCase(),status}));response.on('error',()=>finish(new AppError('MUSIC_NETWORK_ERROR','Source transfer interrupted.')));
  });
  const abort=()=>request.destroy(new AppError('CANCELLED','Music request cancelled.'));
  const timer=setTimeout(()=>{const error=new AppError('MUSIC_TIMEOUT',`Music source did not complete within ${Math.round(totalTimeoutMs/1000)} seconds.`);finish(error);request.destroy(error);},totalTimeoutMs);
  signal?.addEventListener('abort',abort,{once:true});request.on('error',error=>finish(error instanceof AppError?error:new AppError('MUSIC_NETWORK_ERROR','Source could not be reached.')));if(signal?.aborted)abort();
 });
}
