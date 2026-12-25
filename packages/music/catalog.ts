import {retryTransient} from '../core/retry.js';
import {z} from 'zod';
import {createHash,randomUUID} from 'node:crypto';
import {publicGet,approvedUrl,type PublicResponse,type PublicGetOptions} from './network.js';
import {AppError} from '../core/contracts.js';

export const sourceHosts=['www.jamendo.com','jamendo.com','freesound.org','commons.wikimedia.org'] as const;
export const mediaHosts=['prod-1.storage.jamendo.com','prod-2.storage.jamendo.com','cdn.freesound.org','freesound.org','upload.wikimedia.org'] as const;
const text=z.string().max(2000).nullable().optional();
const indexed=z.object({id:z.string().uuid(),title:text,creator:text,license:z.string().max(40),license_version:text,license_url:text,provider:text,foreign_landing_url:text,url:text,duration:z.number().nonnegative().nullable().optional(),tags:z.array(z.object({name:z.string().max(100)})).max(100).nullable().optional()});
export type MusicCandidate={id:string;providerId:string;title:string;creator:string|null;license:string;licenseVersion:string|null;licenseUrl:string|null;provider:string|null;sourceUrl:string|null;mediaUrl:string|null;durationUs:number|null;tags:string[];discoveredAt:string;discoveryHash:string;rightsStatus:'QUARANTINED';eligibility:'REVIEW_REQUIRED'|'BLOCKED';reason:string};
export type FetchPublic=(url:string,hosts:readonly string[],maxBytes:number,signal?:AbortSignal,options?:PublicGetOptions)=>Promise<PublicResponse>;
/** Openverse providers with reviewed source/media adapters. Openverse does not category-classify Freesound or Wikimedia audio. */
export const searchSources=['jamendo','freesound','wikimedia_audio'] as const;
/** Free/open music discovery: Openverse CC0-first, no category filter
 * (it excluded useful CC0 audio), anonymous page_size cap 20, optional multi-term search deduplicated
 * by Openverse id. License policy stays centralized in licenseEligible() so PDM and other explicitly
 * supported licenses can be added later without touching discovery or storage. */
export const musicSearchInput=z.object({query:z.string().trim().min(2).max(160),terms:z.array(z.string().trim().min(2).max(160)).max(6).optional(),source:z.enum(searchSources).optional(),page:z.number().int().min(1).max(20).optional()}).strict();
/** Openverse does not
 * classify Freesound audio, so a track counts as music only when its title or tags say so and nothing marks it as a field
 * recording, the sound of a place, voices or a sound effect. */
const MUSICAL=/\b(music|musical|instrumental|piano|guitar|melody|melodic|soundtrack|score|theme|song|beat|beats|lofi|lo-fi|synth|synthwave|orchestra|orchestral|classical|electronic|electro|groove|chill|chillout|jazz|acoustic|strings|cello|violin|track|loop|loopable|cinematic|downtempo|hip-hop|house|pop|rock)\b/i;
const NOT_MUSIC=/\b(field[- ]?recording|asmr|birds?|birdsong|city|street|traffic|crowd|children|child|kids|scream|screams|screaming|church|bell|bells|rain|thunder|forest|nature|park|playground|foley|sfx|sound[- ]?effects?|footsteps?|doors?|voice|voices|speech|vocal|vocals|talking|commuting|train|people|walla|room[- ]?tone|binaural|hydrophone|insects?|frogs?|dogs?|cats?|water|waves|ocean|river|wind|machine|engine|cars?)\b/i;
export function musicLike(item:{title:string;tags:string[]}){const text=`${item.title} ${item.tags.join(' ')}`;return MUSICAL.test(text)&&!NOT_MUSIC.test(text);}
export const OPENVERSE_PAGE_SIZE=20;
/** Canonical Creative Commons license URL (https, lowercase, trailing slash, no deed/legalcode suffix) or null. */
export function canonicalLicense(value:string){
 let url:URL;try{url=new URL(value.replace(/&amp;/g,'&'),'https://creativecommons.org/');}catch{return null;}
 if(url.hostname!=='creativecommons.org'&&url.hostname!=='www.creativecommons.org'||!['https:','http:'].includes(url.protocol))return null;
 const path=url.pathname.replace(/\/(deed|legalcode)(\.[a-z-]+)?$/i,'').replace(/\/+$/,'').toLowerCase();
 return /^\/(licenses\/[a-z-]+\/\d\.\d|publicdomain\/zero\/1\.0)$/.test(path)?`https://creativecommons.org${path}/`:null;
}
/**
 * License links in the page's own content. Site chrome (head, scripts, styles and footer) is excluded: hosts such as
 * Wikimedia Commons link CC0/BY-SA for their site text on every page, which is not the file's license.
 */
/** Original pages that still answer 200 after the creator deleted the item (Freesound serves "Deleted sound"). */
export function sourcePageRemoved(html:string){const title=/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]??'';return /\b(deleted|removed) (sound|file|track|audio)\b/i.test(title)||/This sound has been deleted/i.test(html);}
export function pageLicenseLinks(html:string){
 const content=html.replace(/<head[\s>][\s\S]*?<\/head>/gi,' ').replace(/<(script|style|noscript|template)[\s>][\s\S]*?<\/\1>/gi,' ').replace(/<footer[\s>][\s\S]*?<\/footer>/gi,' ');
 const links=new Set<string>();for(const match of content.matchAll(/\shref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)){const value=canonicalLicense(match[1]??match[2]??'');if(value)links.add(value);}
 return [...links].sort();
}
export function licenseEligible(license:string,version:string|null,url:string|null) {
 if(!url)return false;
 if(license==='cc0')return version==='1.0'&&url==='https://creativecommons.org/publicdomain/zero/1.0/';
 return license==='by'&&['2.0','2.5','3.0','4.0'].includes(version??'')&&url===`https://creativecommons.org/licenses/by/${version}/`;
}
export class MusicDiscovery {
 #fetch:FetchPublic;#next=0;#active=false;#waiting=0;
 // Catalog reads retry a temporary failure (HTTP 5xx/429, network or DNS drop) with short waits; nothing else changes.
 constructor(fetcher:FetchPublic=publicGet){this.#fetch=((url,hosts,maxBytes,signal,options)=>retryTransient(()=>fetcher(url,hosts,maxBytes,signal,options),{signal,delaysMs:[2_000,6_000]})) as FetchPublic;}
 async search(input:unknown,signal?:AbortSignal) {
  const parsed=musicSearchInput.parse(input);
  // Catalog politeness: one search per 10 s. A few searches queue and wait their turn instead of failing.
  if(this.#waiting>=3)throw new AppError('MUSIC_SEARCH_LIMIT','Several catalog searches are already waiting. Try again in a few seconds.',429);
  this.#waiting++;try{while(this.#active||Date.now()<this.#next){if(signal?.aborted)throw new AppError('MUSIC_SEARCH_CANCELLED','Catalog search cancelled.',409);await new Promise(resolve=>setTimeout(resolve,Math.max(50,Math.min(500,this.#next-Date.now()))));}}finally{this.#waiting--;}
  this.#active=true;this.#next=Date.now()+10_000;
  try{
   const queries=[parsed.query,...(parsed.terms??[])].slice(0,7),seen=new Map<string,z.infer<typeof indexed>>();
   for(const term of new Set(queries)){
    const url=new URL('https://api.openverse.org/v1/audio/');url.searchParams.set('q',term);url.searchParams.set('license','cc0,by');if(parsed.source)url.searchParams.set('source',parsed.source);url.searchParams.set('page_size',String(OPENVERSE_PAGE_SIZE));if(parsed.page&&parsed.page>1)url.searchParams.set('page',String(parsed.page));
    const response=await this.#fetch(url.toString(),['api.openverse.org'],2*1024*1024,signal);
    if(response.contentType!=='application/json')throw new AppError('MUSIC_RESPONSE_INVALID','Catalog response was not JSON.');
    const raw=z.object({results:z.array(indexed).max(OPENVERSE_PAGE_SIZE)}).parse(JSON.parse(response.body.toString('utf8')));
    for(const item of raw.results)if(!seen.has(item.id))seen.set(item.id,item); // deduplicate by Openverse id across terms
   }
   const discoveredAt=new Date().toISOString();
   // CC0 first: it minimizes attribution and commercial-use complexity.
   return [...seen.values()].sort((a,b)=>(a.license==='cc0'?0:1)-(b.license==='cc0'?0:1)).map(item=>{
    const eligible=licenseEligible(item.license,item.license_version??null,item.license_url??null);
    let allowedSource=false,allowedMedia=false;try{approvedUrl(item.foreign_landing_url??'',sourceHosts);allowedSource=true;}catch{}try{approvedUrl(item.url??'',mediaHosts);allowedMedia=true;}catch{}
    return {id:randomUUID(),providerId:item.id,title:item.title||'Untitled indexed audio',creator:item.creator??null,license:item.license,licenseVersion:item.license_version??null,licenseUrl:item.license_url??null,provider:item.provider??null,sourceUrl:allowedSource?item.foreign_landing_url!:null,mediaUrl:allowedMedia?item.url!:null,durationUs:item.duration==null?null:Math.round(item.duration*1000),tags:(item.tags??[]).map(tag=>tag.name),discoveredAt,discoveryHash:createHash('sha256').update(JSON.stringify(item)).digest('hex'),rightsStatus:'QUARANTINED',eligibility:eligible&&allowedSource&&allowedMedia?'REVIEW_REQUIRED':'BLOCKED',reason:!eligible?'License is outside the implemented CC0 / CC BY policy.':!allowedSource||!allowedMedia?'Source provider requires a reviewed acquisition adapter.':'Index metadata is not rights proof. Verify the original track page, synchronization and cross-platform permission.'} satisfies MusicCandidate;
   });
  }finally{this.#active=false;}
 }
 async sourceEvidence(candidate:MusicCandidate,signal?:AbortSignal) {
  if(!candidate.sourceUrl||candidate.eligibility==='BLOCKED')throw new AppError('MUSIC_RIGHTS_BLOCKED','This candidate does not have an eligible source adapter.');
  const response=await this.#fetch(candidate.sourceUrl,sourceHosts,2*1024*1024,signal,{maxRedirects:3});
  if(!['text/html','application/xhtml+xml'].includes(response.contentType))throw new AppError('MUSIC_RESPONSE_INVALID','The original source did not return a readable page.');
  const html=response.body.toString('utf8');
  if(sourcePageRemoved(html))throw new AppError('MUSIC_SOURCE_REMOVED','The original page says this track was deleted or removed. The catalog index is out of date, so it cannot be licensed. Choose another track.',409);
  const licenseLinks=pageLicenseLinks(html),wanted=candidate.licenseUrl?canonicalLicense(candidate.licenseUrl):null;
  return {capturedAt:new Date().toISOString(),url:candidate.sourceUrl,finalUrl:response.finalUrl??candidate.sourceUrl,redirects:response.redirects??[],status:response.status,sha256:createHash('sha256').update(response.body).digest('hex'),licenseLinks,licenseLinkPresent:!!wanted&&licenseLinks.includes(wanted),bytes:response.body.length,reviewStatus:'OWNER_REVIEW_REQUIRED' as const,body:response.body};
 }
}

export function rankMusic<T extends {id:string;sha256:string|null;rightsStatus:string;durationUs:number|null;tags:string[];usedAt:string[]}>(tracks:T[],context:{durationUs:number;tags:string[];nowMs:number;repeatWindowDays?:number}){
 const input=z.object({durationUs:z.number().int().positive().max(1800e6),tags:z.array(z.string().trim().min(1).max(100)).max(50),nowMs:z.number().finite(),repeatWindowDays:z.number().int().min(1).max(365).default(30)}).strict().parse(context);
 const window=input.repeatWindowDays*86400_000;const seen=new Set<string>();const wanted=[...new Set(input.tags.map(tag=>tag.toLowerCase()))];
 return tracks.filter(track=>{if(track.rightsStatus!=='VERIFIED')return false;const key=track.sha256??track.id;if(seen.has(key))return false;seen.add(key);return true;}).map(track=>{
  const recent=track.usedAt.filter(time=>Number.isFinite(Date.parse(time))&&input.nowMs-Date.parse(time)>=0&&input.nowMs-Date.parse(time)<window).length;
  const tagMatches=wanted.filter(tag=>track.tags.some(value=>value.toLowerCase()===tag)).length;
  const durationFit=track.durationUs==null?0:track.durationUs>=input.durationUs?1:-1;
  return {track,score:tagMatches*3+durationFit-Math.min(recent,5)*4,recentUses:recent,reason:recent?'Recent use reduces rank; it is not a permanent ban.':'No use recorded inside the selected repeat window.'};
 }).sort((a,b)=>b.score-a.score||a.track.id.localeCompare(b.track.id));
}
