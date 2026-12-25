// Browser-only implementation of the strict capture boundary; parity is checked against Zod.
export const VERSION='1.1', MAX_EVENTS=5000, MAX_BATCH=100, MAX_PAGE_BATCH=50;
export const MARKER_POSITIONS=['start','end','pause','resume','manual'];
/** A marker keeps its painted-frame time; Chrome's rAF frame time can precede a performance.now() taken in the same frame. */
export const MARKER_FRAME_SLACK_US=100_000;
const routes=new Set(['home','dashboard','projects','project','settings','help','about','results','result','reports','report','editor','builder','backtest','backtests','strategies','strategy','new','edit','view','overview','search','login','logout','account','profile','docs']);
const labels=new Set(['button','link','menu','tab','dialog','image','control','run','start','stop','pause','save','cancel','close','next','back','submit','search','settings','unknown']);
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isUuid=value=>typeof value==='string'&&uuid.test(value);
const number=(v,min=0,max=Number.MAX_SAFE_INTEGER)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
const integer=(v,min=0)=>number(v,min)&&Number.isSafeInteger(v);
const keys=(v,allowed)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>allowed.includes(k))&&allowed.every(k=>Object.hasOwn(v,k));
export function sanitizeLocation(value){try{const u=new URL(value);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)return null;return {origin:u.origin,pathname:'/'+u.pathname.split('/').filter(Boolean).slice(0,12).map(s=>routes.has(s)?s:'~').join('/')};}catch{return null;}}
export const sanitizeLabel=value=>typeof value==='string'&&labels.has(value.trim().toLowerCase())?value.trim().toLowerCase():'unknown';
export function loopbackBase(value){const u=new URL(value);if(u.protocol!=='http:'||u.hostname!=='127.0.0.1'||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw new Error('Use http://127.0.0.1:<port> only.');return u.origin;}
export function normalizeEvent(raw,sessionId,sequence){
 const common=['schemaVersion','sessionId','pageId','pageSequence','clockId','intervalId','captureRevision','monotonicUs','sessionUs','viewport','kind'];
 const fields={click:['x','y','target'],scroll:['x','y'],resize:[],route:['origin','pathname'],visibility:['state'],focus:['focused'],state:['state'],marker:['markerId','code','position','status']};
 if(!raw||!Object.hasOwn(fields,raw.kind)||!keys(raw,[...common,...fields[raw.kind]]))throw new Error('Unexpected event fields.');
 if(raw.schemaVersion!==VERSION||raw.sessionId!==sessionId||!isUuid(sessionId)||!isUuid(raw.pageId)||!isUuid(raw.clockId)||!isUuid(raw.intervalId)||!integer(raw.captureRevision)||!integer(raw.pageSequence,1)||!integer(raw.monotonicUs)||!integer(raw.sessionUs)||!integer(sequence,1))throw new Error('Invalid event identity or clock.');
 const v=raw.viewport;if(!keys(v,['width','height','dpr','visualScale'])||!number(v.width,1,100000)||!number(v.height,1,100000)||!number(v.dpr,0.01,16)||!number(v.visualScale,0.01,16))throw new Error('Invalid viewport.');
 if(raw.kind==='click'){
  const t=raw.target;if(!number(raw.x,0,v.width)||!number(raw.y,0,v.height)||!keys(t,['role','label','rect','limitation'])||!['button','link','tab','menuitem','dialog','img','control','unknown'].includes(t.role)||!labels.has(t.label)||!['none','sensitive-element','canvas','shadow-boundary','unknown-target'].includes(t.limitation))throw new Error('Invalid click.');
  if(t.rect!==null&&(!keys(t.rect,['x','y','width','height'])||!number(t.rect.x,-100000,100000)||!number(t.rect.y,-100000,100000)||!number(t.rect.width,0,100000)||!number(t.rect.height,0,100000)))throw new Error('Invalid target rectangle.');
 }
 if(raw.kind==='scroll'&&(!number(raw.x,-100000000,100000000)||!number(raw.y,-100000000,100000000)))throw new Error('Invalid scroll.');
 if(raw.kind==='route'){const loc=sanitizeLocation(raw.origin+raw.pathname);if(!loc||loc.origin!==raw.origin||loc.pathname!==raw.pathname)throw new Error('Unsafe route.');}
 if(raw.kind==='visibility'&&!['visible','hidden'].includes(raw.state))throw new Error('Invalid visibility.');
 if(raw.kind==='focus'&&typeof raw.focused!=='boolean')throw new Error('Invalid focus.');
 if(raw.kind==='state'&&!['start','pause','resume','stop'].includes(raw.state))throw new Error('Invalid capture state.');
 if(raw.kind==='marker'&&(!isUuid(raw.markerId)||!Number.isInteger(raw.code)||raw.code<0||raw.code>0xffff||!MARKER_POSITIONS.includes(raw.position)||raw.status!=='CANDIDATE_UNCONFIRMED'))throw new Error('Invalid marker.');
 return {...raw,sequence};
}
/** Session clock origin: epoch microseconds from performance.timeOrigin+now(), shared with every page of the session. */
export const epochUs=()=>Math.round((performance.timeOrigin+performance.now())*1000);
export function newState(origin){const id=crypto.randomUUID();return {sessionEpochUs:epochUs(),session:{schemaVersion:VERSION,id,createdAt:new Date().toISOString(),provenance:'BROWSER_EXTENSION',scopeOrigin:origin,tabPseudonym:crypto.randomUUID(),sourceId:null,state:'PAUSED',syncStatus:'UNVERIFIED',clockSamples:[],droppedEvents:0,limitations:['top-frame-only','no-video-captured','marker-unconfirmed','clock-unverified','coordinates-uncalibrated']},tabId:null,events:[],nextSequence:1,deliveredThrough:0,pageCursors:{},networkBatch:null,error:null};}
export function appendPageBatch(state,message){
 if(!keys(message,['type','sessionId','pageId','clockId','events','dropped'])||message.type!=='EVENTS'||message.sessionId!==state.session.id||!isUuid(message.pageId)||!isUuid(message.clockId)||!Array.isArray(message.events)||message.events.length>MAX_PAGE_BATCH||!integer(message.dropped))throw new Error('Invalid content batch.');
 if(!state.pageCursors[message.pageId]&&Object.keys(state.pageCursors).length>=256)throw new Error('Page clock limit reached; start a new session.');
 const cursor=state.pageCursors[message.pageId]??{through:0,dropped:0,clockId:message.clockId,lastUs:0};if(cursor.clockId!==message.clockId)throw new Error('Page clock mismatch.');
 const accepted=[];let next=state.nextSequence,through=cursor.through,lastUs=cursor.lastUs,missing=0;
 for(const raw of message.events){if(!raw||raw.pageId!==message.pageId||raw.clockId!==message.clockId)throw new Error('Page identity mismatch.');const event=normalizeEvent(raw,state.session.id,next);if(event.kind==='route'&&event.origin!==state.session.scopeOrigin)throw new Error('Route origin exceeds session scope.');if(event.pageSequence<=through)continue;if(event.monotonicUs<lastUs-(event.kind==='marker'?MARKER_FRAME_SLACK_US:0))throw new Error('Page clock moved backwards.');missing+=Math.max(0,event.pageSequence-through-1);through=event.pageSequence;lastUs=Math.max(lastUs,event.monotonicUs);accepted.push(event);next++;}
 // Local drop totals and missing sequences describe overlapping loss; do not double count.
 const newLoss=Math.max(missing,message.dropped-cursor.dropped,0);state.session.droppedEvents+=newLoss;state.events.push(...accepted);state.nextSequence=next;state.pageCursors[message.pageId]={through,dropped:Math.max(cursor.dropped,message.dropped),clockId:message.clockId,lastUs};
 if(state.events.length>MAX_EVENTS){const excess=state.events.length-MAX_EVENTS;state.events.splice(0,excess);state.session.droppedEvents+=excess;}
 if(state.session.droppedEvents&&!state.session.limitations.includes('queue-loss'))state.session.limitations.push('queue-loss');return through;
}
export function nextNetworkBatch(state){
 if(state.networkBatch)return state.networkBatch;
 const events=state.events.filter(e=>e.sequence>state.deliveredThrough).slice(0,MAX_BATCH);
 state.networkBatch={schemaVersion:VERSION,sessionId:state.session.id,batchId:crypto.randomUUID(),events,droppedEvents:state.session.droppedEvents,sessionState:state.session.state,clockSamples:state.session.clockSamples.slice(-16)};return state.networkBatch;
}
export function acceptAcknowledgement(state,body){const batch=state.networkBatch;if(!batch||!keys(body,['sessionId','batchId','acceptedThrough'])||body.sessionId!==state.session.id||body.batchId!==batch.batchId||body.acceptedThrough!==(batch.events.at(-1)?.sequence??state.deliveredThrough))throw new Error('Controller acknowledgement does not match this batch.');state.deliveredThrough=Math.max(state.deliveredThrough,body.acceptedThrough);state.networkBatch=null;}
export function exportSidecar(state){return {schemaVersion:VERSION,session:structuredClone(state.session),events:structuredClone(state.events)};}
/** Marker payload bits. Kept verbatim in recorder.js and packages/capture/marker.ts; parity is tested. */
export function markerBits(code,position,elapsedMs){
 const bits=[];const push=(value,width)=>{for(let i=width-1;i>=0;i--)bits.push((value>>>i)&1);};
 push(code&0xffff,16);push(position&7,3);push(Math.max(0,Math.min(8191,Math.round(elapsedMs))),13);
 let crc=0;for(let i=0;i<32;i++){const bit=bits[i]^((crc>>>7)&1);crc=(crc<<1)&0xff;if(bit)crc^=0x07;}push(crc,8);return bits;
}
