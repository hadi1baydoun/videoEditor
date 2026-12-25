import {VERSION,appendPageBatch,acceptAcknowledgement,exportSidecar,isUuid,loopbackBase,newState,nextNetworkBatch,sanitizeLocation} from './protocol.js';
import {installRecorder} from './recorder.js';

let chain=Promise.resolve(),networkFlight=null;
const locked=fn=>{const result=chain.then(fn);chain=result.catch(()=>{});return result;};
const ready=Promise.all([chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'}),chrome.storage.session.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'})]);
const load=async()=>{await ready;return (await chrome.storage.local.get('capture')).capture??null;};
async function save(state){await chrome.storage.local.set({capture:state});await chrome.action.setBadgeText({text:state?.session.state==='RECORDING'?'REC':state?.session.state==='PAUSED'?'II':''});await chrome.action.setBadgeBackgroundColor({color:state?.session.state==='RECORDING'?'#b42318':'#7a631b'});await chrome.action.setTitle({title:`Algonney capture: ${(state?.session.state??'stopped').toLowerCase()}`});}
const pairing=async()=>{await ready;return (await chrome.storage.session.get('pairing')).pairing??null;};
function popup(sender){return sender.id===chrome.runtime.id&&sender.url===chrome.runtime.getURL('popup.html')&&!sender.tab;}
function selected(sender,state){const loc=sanitizeLocation(sender.url??'');return sender.id===chrome.runtime.id&&sender.tab?.id===state?.tabId&&sender.frameId===0&&loc?.origin===state.session.scopeOrigin;}
function view(state,pair){return {extensionId:chrome.runtime.id,session:state?.session??null,eventCount:state?.events.length??0,pendingCount:state?.events.filter(e=>e.sequence>state.deliveredThrough).length??0,error:state?.error??null,paired:!!(pair&&pair.sessionId===state?.session.id&&Date.parse(pair.expiresAt)>Date.now()),pairExpiresAt:pair?.expiresAt??null};}
async function failure(message){await locked(async()=>{const state=await load();if(state){state.error=message;await save(state);}});}
async function control(next){
 if(!['RECORDING','PAUSED','STOPPED'].includes(next))throw new Error('Invalid recording control.');
 const before=await locked(load);if(!before)throw new Error('Start a session first.');if(before.session.state==='STOPPED')throw new Error('This session has ended. Save its sidecar before starting another.');
 if(next==='RECORDING'){
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});const loc=sanitizeLocation(tab?.url??'');if(!tab?.id||tab.id!==before.tabId||loc?.origin!==before.session.scopeOrigin)throw new Error('Select the original approved tab and open the extension to resume.');
  await locked(async()=>{const state=await load();if(state?.session.id!==before.session.id)throw new Error('Session changed.');state.session.state='RECORDING';state.error=null;await save(state);});
  try{await chrome.scripting.executeScript({target:{tabId:before.tabId},world:'ISOLATED',func:installRecorder,args:[{sessionId:before.session.id,scopeOrigin:before.session.scopeOrigin,sessionEpochUs:before.sessionEpochUs,firstPosition:before.events.length?'resume':'start'}]});}catch{await interrupt('This page cannot be recorded. Select an ordinary HTTP(S) tab.');throw new Error('Chrome could not attach the visible recorder.');}
 }else{
  let response;try{response=await chrome.tabs.sendMessage(before.tabId,{type:'CONTROL',sessionId:before.session.id,state:next},{frameId:0});}catch{/* A closed/reloaded document cannot flush; interruption remains explicit. */}
  if(response&&!response.ok)throw new Error('The page still has unsaved events. Keep it open and retry.');
  await locked(async()=>{const state=await load();if(state?.session.id!==before.session.id)return;state.session.state=next;await save(state);});
 }
 void sendPending();void sampleClock();return view(await load(),await pairing());
}
async function interrupt(reason){const state=await locked(async()=>{const s=await load();if(s&&s.session.state==='RECORDING'){s.session.state='PAUSED';s.error=reason;if(!s.session.limitations.includes('capture-interrupted'))s.session.limitations.push('capture-interrupted');await save(s);return s;}return null;});if(state)void chrome.tabs.sendMessage(state.tabId,{type:'CONTROL',sessionId:state.session.id,state:'PAUSED',discardPending:true},{frameId:0}).catch(()=>{});}
async function fetchLocal(base,path,token,body){const response=await fetch(base+path,{method:body===undefined?'GET':'POST',mode:'cors',credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000),headers:{...(token?{Authorization:`Bearer ${token}`} : {}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});if(!response.ok)throw new Error(`Local controller rejected the request (${response.status}).`);const text=await response.text();if(text.length>16000)throw new Error('Unexpected controller response size.');return JSON.parse(text);}
async function pair(message){
 const state=await locked(load);if(!state)throw new Error('Start a capture session before pairing.');const base=loopbackBase(message.base);const code=String(message.code??'').trim().toUpperCase();if(!/^[A-Z0-9-]{6,32}$/.test(code))throw new Error('Enter the one-time pairing code from the local app.');
 const result=await fetchLocal(base,'/capture/v1/pair',null,{schemaVersion:VERSION,code,sessionId:state.session.id,extensionId:chrome.runtime.id});
 if(result.sessionId!==state.session.id||typeof result.token!=='string'||!/^[a-zA-Z0-9_-]{32,256}$/.test(result.token)||!Number.isFinite(Date.parse(result.expiresAt))||Date.parse(result.expiresAt)<=Date.now())throw new Error('Invalid pairing response.');
 await locked(async()=>{const current=await load();if(current?.session.id!==state.session.id)throw new Error('Session changed during pairing.');await chrome.storage.session.set({pairing:{base,token:result.token,sessionId:result.sessionId,expiresAt:result.expiresAt}});current.error=null;await save(current);});await sendPending();void sampleClock();return view(await load(),await pairing());
}
/** Automatic page/controller clock samples while paired; failures never block capture. */
async function sampleClock(){try{const s=await load(),auth=await pairing();if(s&&s.session.state!=='STOPPED'&&auth?.sessionId===s.session.id){await measureClock();await sendPending();}}catch{/* Retried on the next alarm or control. */}}
async function sendPending(){
 if(networkFlight)return networkFlight;
 networkFlight=(async()=>{const auth=await pairing();const initial=await load();if(!auth||!initial||auth.sessionId!==initial.session.id)return;if(Date.parse(auth.expiresAt)<=Date.now()){await chrome.storage.session.remove('pairing');await failure('Pairing expired. Sidecar recording remains local.');return;}
  for(let i=0;i<10;i++){
   const batch=await locked(async()=>{const s=await load();if(!s||s.session.id!==auth.sessionId)return null;const b=nextNetworkBatch(s);await save(s);return b;});if(!batch)return;
   try{const ack=await fetchLocal(auth.base,'/capture/v1/events',auth.token,batch);await locked(async()=>{const s=await load();if(s?.session.id!==auth.sessionId)return;acceptAcknowledgement(s,ack);s.error=null;await save(s);});}catch{await failure('Controller delivery pending. Saved events will retry; export remains available.');return;}
   const current=await load();if(!current||!current.events.some(e=>e.sequence>current.deliveredThrough))return;
  }
 })().finally(()=>{networkFlight=null;});return networkFlight;
}
async function measureClock(){const s=await load(),auth=await pairing();if(!s||!auth||auth.sessionId!==s.session.id)throw new Error('Pair this session first.');const request={type:'PAGE_CLOCK',sessionId:s.session.id};const a=await chrome.tabs.sendMessage(s.tabId,request,{frameId:0});const result=await fetchLocal(auth.base,'/capture/v1/clock',auth.token);const b=await chrome.tabs.sendMessage(s.tabId,request,{frameId:0});if(a.pageId!==b.pageId||a.clockId!==b.clockId||!isUuid(a.pageId)||!isUuid(a.clockId)||!isUuid(result.controllerClockId)||result.sessionId!==s.session.id||!Number.isSafeInteger(a.monotonicUs)||!Number.isSafeInteger(b.monotonicUs)||b.monotonicUs<a.monotonicUs||!Number.isSafeInteger(result.controllerUs)||result.controllerUs<0)throw new Error('Clock sample invalidated by page or controller change.');await locked(async()=>{const current=await load();if(current?.session.id!==s.session.id)return;current.session.clockSamples.push({pageId:a.pageId,clockId:a.clockId,controllerClockId:result.controllerClockId,sentUs:a.monotonicUs,receivedUs:b.monotonicUs,controllerUs:result.controllerUs});current.session.clockSamples=current.session.clockSamples.slice(-64);await save(current);});return view(await load(),await pairing());}
async function handle(message,sender){
 if(message?.type==='EVENTS')return locked(async()=>{const state=await load();if(!selected(sender,state)||message.sessionId!==state.session.id||state.session.state==='STOPPED')throw new Error('Capture sender is outside the approved session.');if(state.session.state==='PAUSED'&&message.events?.some(e=>!['state','marker','visibility'].includes(e.kind)))throw new Error('Capture is paused.');const through=appendPageBatch(state,message);await save(state);return {ok:true,through,droppedEvents:state.session.droppedEvents,state:state.session.state};});
 if(message?.type==='INDICATOR_CONTROL'){const state=await load();if(!selected(sender,state)||message.sessionId!==state.session.id)throw new Error('Invalid capture control sender.');return {ok:true,...await control(message.state)};}
 if(!popup(sender))throw new Error('Only the extension popup can perform this action.');
 if(message.type==='STATUS')return {ok:true,...view(await load(),await pairing())};
 if(message.type==='START'){
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true}),loc=sanitizeLocation(tab?.url??'');if(!tab?.id||!loc)throw new Error('Choose an ordinary HTTP(S) tab before recording.');
  await locked(async()=>{const existing=await load();if(existing&&existing.session.state!=='STOPPED')throw new Error('Pause or stop the current session first.');if(existing?.events.length&&!message.savedPrevious)throw new Error('Download the previous sidecar and acknowledge it before starting another.');const state=newState(loc.origin);state.tabId=tab.id;await chrome.storage.session.remove('pairing');await save(state);});return {ok:true,...await control('RECORDING')};
 }
 if(message.type==='CONTROL')return {ok:true,...await control(message.state)};
 if(message.type==='PAIR')return {ok:true,...await pair(message)};
 if(message.type==='SEND'){await sendPending();return {ok:true,...view(await load(),await pairing())};}
 if(message.type==='CLOCK')return {ok:true,...await measureClock()};
 if(message.type==='REVOKE'){const auth=await pairing();if(auth){await fetchLocal(auth.base,'/capture/v1/revoke',auth.token,{sessionId:auth.sessionId});await chrome.storage.session.remove('pairing');}return {ok:true,...view(await load(),await pairing())};}
 if(message.type==='EXPORT'){const state=await locked(load);if(!state)throw new Error('No capture session exists.');if(state.session.state==='RECORDING')throw new Error('Pause or stop recording before downloading a consistent sidecar.');return {ok:true,sidecar:exportSidecar(state)};}
 throw new Error('Unsupported extension action.');
}
chrome.runtime.onMessage.addListener((message,sender,reply)=>{void handle(message,sender).then(reply).catch(()=>reply({ok:false,error:'Capture action failed. Check the approved tab, session, pairing code or controller, then retry.'}));return true;});
chrome.tabs.onRemoved.addListener(tabId=>{void load().then(s=>{if(s?.tabId===tabId)return interrupt('The approved tab closed. Save the sidecar and start a new session.');});});
chrome.tabs.onUpdated.addListener((tabId,change)=>{if(change.status==='loading')void load().then(s=>{if(s?.tabId===tabId)return interrupt('Page navigation paused recording. Reopen the extension on the approved origin to resume with a new clock.');});});
chrome.tabs.onActivated.addListener(({tabId})=>{void load().then(s=>{if(s&&s.tabId!==tabId)return interrupt('The approved tab is no longer active. Reopen it and resume explicitly.');});});
chrome.runtime.onStartup.addListener(()=>{void interrupt('Browser restart paused recording. Reopen the approved tab to resume.');});
chrome.alarms.create('deliver-capture',{periodInMinutes:1});
chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name==='deliver-capture'){void sendPending();void sampleClock();}});
