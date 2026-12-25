import {createHash,randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {z} from 'zod';

const actions={START:'StartRecord',STOP:'StopRecord',PAUSE:'PauseRecord',RESUME:'ResumeRecord'} as const;
export type ObsAction=keyof typeof actions;
export type ObsObservation={kind:'RECORD_STATE';active:boolean;state:string;observedControllerUs:number;mediaSync:'UNVERIFIED'}|{kind:'CALIBRATION_INVALIDATED';observedControllerUs:number;mediaSync:'UNVERIFIED'};
export type ObsSocket=Pick<WebSocket,'addEventListener'|'removeEventListener'|'send'|'close'>;
const StatusSchema=z.object({outputActive:z.boolean(),outputPaused:z.boolean(),outputTimecode:z.string().regex(/^\d{2,}:\d{2}:\d{2}\.\d{3}$/),outputDuration:z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER/1000)});
const VersionSchema=z.object({obsVersion:z.string().min(1).max(80),obsWebSocketVersion:z.string().min(1).max(80),rpcVersion:z.literal(1),availableRequests:z.array(z.string().max(100)).max(1000)});
type Version=z.infer<typeof VersionSchema>;
type Pending={type:string;resolve:(value:unknown)=>void;reject:(reason:Error)=>void;timer:ReturnType<typeof setTimeout>};
export function obsLoopbackUrl(value:string){const url=new URL(value);if(url.protocol!=='ws:'||url.hostname!=='127.0.0.1'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw new Error('OBS must use an explicit loopback ws://127.0.0.1:<port> endpoint.');return url.href;}
/** OBS native challenge response. Neither password nor derived authentication is persisted. */
export function obsAuthentication(password:string,salt:string,challenge:string){const secret=createHash('sha256').update(password+salt).digest('base64');return createHash('sha256').update(secret+challenge).digest('base64');}

/**
 * No connection is made by construction. The controller must explicitly call connect.
 * The supplied approval callback belongs to authenticated app UI, not Director/tool input.
 * Request timeouts never retry recording mutations: their outcome may be unknown.
 */
export class ObsBridge{
 #socket:ObsSocket|null=null;#identified=false;#version:Version|null=null;#pending=new Map<string,Pending>();#connecting=false;#changing=false;#controlBusy=false;#generation=0;
 #options:{socketFactory:(url:string)=>ObsSocket;timeoutMs:number;authorizeControl:(request:{sessionId:string;action:ObsAction})=>boolean|Promise<boolean>;onObservation:(event:ObsObservation)=>void};
 constructor(options:{socketFactory?:(url:string)=>ObsSocket;timeoutMs?:number;authorizeControl?:(request:{sessionId:string;action:ObsAction})=>boolean|Promise<boolean>;onObservation?:(event:ObsObservation)=>void}={}){
  this.#options={socketFactory:options.socketFactory??(url=>new WebSocket(url,'obswebsocket.json')),timeoutMs:Math.max(20,Math.min(options.timeoutMs??5000,15000)),authorizeControl:options.authorizeControl??(()=>false),onObservation:options.onObservation??(()=>{})};
 }
 get connectionStatus(){return this.#identified&&this.#version?'CONNECTED':'NOT_CONNECTED';}
 async connect(endpoint:string,password:string){
  const url=obsLoopbackUrl(endpoint);if(typeof password!=='string'||!password.length||password.length>4096)throw new Error('An explicitly supplied OBS WebSocket password is required.');if(this.#socket||this.#connecting)throw new Error('OBS bridge already has a connection.');this.#connecting=true;const generation=++this.#generation;
  try{
   const socket=this.#options.socketFactory(url);this.#socket=socket;
   await new Promise<void>((resolve,reject)=>{
    let identifiedSent=false,settled=false;const timer=setTimeout(()=>fail('OBS authenticated handshake timed out.'),this.#options.timeoutMs);
    const fail=(message:string)=>{if(!settled){settled=true;clearTimeout(timer);reject(new Error(message));}if(generation===this.#generation)this.disconnect();};
    socket.addEventListener('error',()=>fail('OBS connection failed.'));
    socket.addEventListener('close',()=>fail('OBS connection closed.'));
    socket.addEventListener('message',(event:MessageEvent)=>{
     if(generation!==this.#generation)return;
     try{
      if(typeof event.data!=='string'||event.data.length>128*1024)throw new Error();const envelope=JSON.parse(event.data);if(!envelope||typeof envelope.op!=='number'||!envelope.d||typeof envelope.d!=='object')throw new Error();const d=envelope.d;
      if(envelope.op===0){
       if(identifiedSent||this.#identified||d.rpcVersion!==1||typeof d.authentication?.salt!=='string'||typeof d.authentication?.challenge!=='string'||d.authentication.salt.length>512||d.authentication.challenge.length>512||!d.authentication.salt||!d.authentication.challenge)throw new Error();
       const authentication=obsAuthentication(password,d.authentication.salt,d.authentication.challenge);password='';identifiedSent=true;
       socket.send(JSON.stringify({op:1,d:{rpcVersion:1,authentication,eventSubscriptions:198}}));return;
      }
      if(envelope.op===2){if(!identifiedSent||this.#identified||d.negotiatedRpcVersion!==1)throw new Error();this.#identified=true;settled=true;clearTimeout(timer);resolve();return;}
      if(!this.#identified)throw new Error();
      if(envelope.op===7){const pending=this.#pending.get(d.requestId);if(!pending)return;this.#pending.delete(d.requestId);clearTimeout(pending.timer);if(d.requestType!==pending.type||d.requestStatus?.result!==true){pending.reject(new Error('OBS rejected the request.'));return;}pending.resolve(d.responseData??{});return;}
      if(envelope.op===5){this.#observe(d.eventType,d.eventData);return;}
     }catch{fail('OBS protocol or authentication requirements were not met.');}
    });
   });
   this.#version=VersionSchema.parse(await this.#request('GetVersion'));
   if(!this.#version.availableRequests.includes('GetRecordStatus'))throw new Error('OBS record status is unsupported.');return await this.getRecordStatus();
  }catch{this.disconnect();throw new Error('Could not establish an authenticated OBS v5 connection. Verify the loopback endpoint, password and OBS settings.');}finally{password='';this.#connecting=false;}
 }
 #observe(type:unknown,data:unknown){
  if(type==='CurrentSceneCollectionChanging')this.#changing=true;if(type==='CurrentSceneCollectionChanged')this.#changing=false;
  const observedControllerUs=Math.round(performance.now()*1000);
  if(['CurrentSceneCollectionChanging','CurrentSceneCollectionChanged','CurrentProgramSceneChanged','SceneItemTransformChanged','SceneItemEnableStateChanged','SceneItemCreated','SceneItemRemoved'].includes(String(type)))this.#options.onObservation({kind:'CALIBRATION_INVALIDATED',observedControllerUs,mediaSync:'UNVERIFIED'});
  if(type==='RecordStateChanged'){
   const parsed=z.object({outputActive:z.boolean(),outputState:z.enum(['OBS_WEBSOCKET_OUTPUT_STARTING','OBS_WEBSOCKET_OUTPUT_STARTED','OBS_WEBSOCKET_OUTPUT_STOPPING','OBS_WEBSOCKET_OUTPUT_STOPPED','OBS_WEBSOCKET_OUTPUT_PAUSED','OBS_WEBSOCKET_OUTPUT_RESUMED'])}).safeParse(data);
   if(!parsed.success)throw new Error('Invalid OBS recording event.');this.#options.onObservation({kind:'RECORD_STATE',active:parsed.data.outputActive,state:parsed.data.outputState,observedControllerUs,mediaSync:'UNVERIFIED'});
  }
 }
 async #request(type:string):Promise<unknown>{
  if(!this.#socket||!this.#identified||this.#changing)throw new Error('OBS is disconnected or changing scene collection.');if(!['GetVersion','GetRecordStatus',...Object.values(actions)].includes(type))throw new Error('OBS request is outside the allowed recording scope.');if(this.#pending.size>=8)throw new Error('Too many pending OBS requests.');if(this.#version&&!this.#version.availableRequests.includes(type))throw new Error('OBS does not support this request.');
  const requestId=randomUUID();return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.#pending.delete(requestId);reject(new Error('OBS request timed out; do not retry a recording action without reconciling status.'));},this.#options.timeoutMs);this.#pending.set(requestId,{type,resolve,reject,timer});try{this.#socket!.send(JSON.stringify({op:6,d:{requestType:type,requestId}}));}catch{clearTimeout(timer);this.#pending.delete(requestId);reject(new Error('OBS request delivery failed; reconcile recording state.'));}});
 }
 async getRecordStatus(){
  const sentControllerUs=Math.round(performance.now()*1000);const status=StatusSchema.parse(await this.#request('GetRecordStatus'));const receivedControllerUs=Math.round(performance.now()*1000);
  return {connectionStatus:this.connectionStatus,obsVersion:this.#version?.obsVersion??null,webSocketVersion:this.#version?.obsWebSocketVersion??null,active:status.outputActive,paused:status.outputPaused,timecode:status.outputTimecode,durationUs:Math.round(status.outputDuration*1000),sentControllerUs,receivedControllerUs,mediaSync:'UNVERIFIED' as const};
 }
 async control(action:ObsAction,sessionId:string){
  if(!Object.hasOwn(actions,action)||!z.string().uuid().safeParse(sessionId).success)throw new Error('Invalid recording action or session.');if(this.#controlBusy)throw new Error('A recording control is already pending.');this.#controlBusy=true;
  try{if(!await this.#options.authorizeControl({sessionId,action}))throw new Error('Explicit owner authorization for this session/action is required.');const status=await this.getRecordStatus();if((action==='START'&&status.active)||(action!=='START'&&!status.active)||(action==='PAUSE'&&status.paused)||(action==='RESUME'&&!status.paused))throw new Error('Recording state changed; review it before retrying.');await this.#request(actions[action]);return await this.getRecordStatus();}finally{this.#controlBusy=false;}
 }
 disconnect(){const socket=this.#socket;this.#socket=null;this.#generation++;this.#identified=false;this.#version=null;this.#changing=false;for(const p of this.#pending.values()){clearTimeout(p.timer);p.reject(new Error('OBS disconnected; reconcile any recording action.'));}this.#pending.clear();if(socket)try{socket.close();}catch{/* No raw transport exception or close reason is logged. */}}
}
