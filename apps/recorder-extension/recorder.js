/** Self-contained: Chrome serializes this function into the isolated content world. */
export function installRecorder(config){
 /** Reuse only a live recorder of this session; one left by an earlier session or a reloaded extension is replaced. */
 const previous=globalThis.__avfRecorder;if(previous){let live=false;try{live=!!chrome.runtime?.id&&previous.sessionId===config.sessionId;}catch{}if(live){previous.resume(config);return;}try{previous.dispose();}catch{}delete globalThis.__avfRecorder;}
 if(window.top!==window||location.origin!==config.scopeOrigin)return;
 const pageId=crypto.randomUUID(),clockId=crypto.randomUUID();let sequence=0,pending=[],dropped=0,sending=null,paused=true,ended=false,sessionId=config.sessionId,totalLoss=0,intervalId=crypto.randomUUID(),captureRevision=0,started=config.firstPosition==='resume';
 const sessionEpochUs=Number.isSafeInteger(config.sessionEpochUs)?config.sessionEpochUs:Math.round((performance.timeOrigin+performance.now())*1000);
 const safeLabels=new Set(['button','link','menu','tab','dialog','image','control','run','start','stop','pause','save','cancel','close','next','back','submit','search','settings','unknown']);
 const routes=new Set(['home','dashboard','projects','project','settings','help','about','results','result','reports','report','editor','builder','backtest','backtests','strategies','strategy','new','edit','view','overview','search','login','logout','account','profile','docs']);
 const POSITIONS=['start','end','pause','resume','manual'],MARKER={cols:20,rows:2,left:20,cellWidth:3,top:42,cellHeight:8,cornerCss:40,visibleMs:1500};
 /** Verbatim copy of protocol.js/packages/capture/marker.ts markerBits; parity is tested. */
 function markerBits(code,position,elapsedMs){
  const bits=[];const push=(value,width)=>{for(let i=width-1;i>=0;i--)bits.push((value>>>i)&1);};
  push(code&0xffff,16);push(position&7,3);push(Math.max(0,Math.min(8191,Math.round(elapsedMs))),13);
  let crc=0;for(let i=0;i<32;i++){const bit=bits[i]^((crc>>>7)&1);crc=(crc<<1)&0xff;if(bit)crc^=0x07;}push(crc,8);return bits;
 }
 const viewport=()=>({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,visualScale:visualViewport?.scale??1});
 const host=document.createElement('div');host.setAttribute('data-algonney-recorder','');const shadow=host.attachShadow({mode:'closed'});
 const bar=document.createElement('div');bar.style.cssText='all:initial;position:fixed;z-index:2147483647;top:12px;right:12px;display:flex;gap:10px;align-items:center;padding:10px 14px;border:2px solid #fff;border-radius:10px;background:#b42318;color:#fff;font:13px system-ui;box-shadow:0 3px 18px #0008';
 const status=document.createElement('span'),pause=document.createElement('button'),stop=document.createElement('button'),mark=document.createElement('button');
 for(const b of [pause,stop,mark])b.style.cssText='font:12px system-ui;border:1px solid #fff;background:transparent;color:#fff;border-radius:4px;padding:4px 7px;cursor:pointer';
 pause.textContent='Pause';stop.textContent='Stop';mark.textContent='Marker';bar.append(status,pause,stop,mark);shadow.append(bar);document.documentElement.append(host);
 function paint(){status.textContent=`Algonney ${ended?'stopped':paused?'paused':'recording'} · known loss ${Math.max(totalLoss,dropped)}`;pause.textContent=paused?'Resume':'Pause';bar.style.background=paused?'#5c4a16':'#b42318';}
 /** atMs: an explicit page-clock time (a painted animation frame); defaults to now. */
 function add(kind,payload={},force=false,atMs=performance.now()){if(ended||(!force&&(paused||document.visibilityState==='hidden'))||location.origin!==config.scopeOrigin)return;if(pending.length>=200){pending.shift();dropped++;paint();}pending.push({schemaVersion:'1.1',sessionId,pageId,pageSequence:++sequence,clockId,intervalId,captureRevision,monotonicUs:Math.round(atMs*1000),sessionUs:Math.max(0,Math.round((performance.timeOrigin+atMs)*1000)-sessionEpochUs),viewport:viewport(),kind,...payload});}
 const accept=reply=>{if(!reply?.ok)throw new Error('Capture delivery interrupted.');pending=pending.filter(e=>e.pageSequence>reply.through);totalLoss=reply.droppedEvents;paint();if(reply.state!=='RECORDING'&&!paused){paused=true;paint();}};
 function flush(){if(sending)return sending;sending=(async()=>{try{while(pending.length)accept(await chrome.runtime.sendMessage({type:'EVENTS',sessionId,pageId,clockId,events:pending.slice(0,50),dropped}));}catch{status.textContent='Capture delivery interrupted · open extension';}})().finally(()=>{sending=null;});return sending;}
 /** A click may start navigation: hand it to the worker in this same task even while another batch is in flight. */
 function urgent(){if(!sending){void flush();return;}void chrome.runtime.sendMessage({type:'EVENTS',sessionId,pageId,clockId,events:pending.slice(-50),dropped}).then(accept).catch(()=>{});}
 /** Full-viewport calibration marker. Each animation frame re-encodes elapsed ms since the first painted frame. */
 function marker(position){
  if(ended||document.visibilityState==='hidden')return Promise.resolve();
  const markerId=crypto.randomUUID(),code=crypto.getRandomValues(new Uint16Array(1))[0],index=POSITIONS.indexOf(position);
  const overlay=document.createElement('div');overlay.style.cssText='all:initial;position:fixed;inset:0;z-index:2147483647;background:#000;pointer-events:none;display:block';
  const corner=`all:initial;position:absolute;width:${MARKER.cornerCss}px;height:${MARKER.cornerCss}px;background:#ff00ff`;
  for(const place of ['left:0;top:0','right:0;top:0','left:0;bottom:0','right:0;bottom:0']){const c=document.createElement('div');c.style.cssText=`${corner};${place}`;overlay.append(c);}
  const label=document.createElement('div');label.textContent=`ALGONNEY SYNC · ${position.toUpperCase()}`;label.style.cssText='all:initial;position:absolute;left:0;right:0;top:22%;text-align:center;color:#fff;font:bold 28px monospace';overlay.append(label);
  const cells=[];for(let i=0;i<MARKER.cols*MARKER.rows;i++){const r=Math.floor(i/MARKER.cols),c=i%MARKER.cols,cell=document.createElement('div');cell.style.cssText=`all:initial;position:absolute;left:${MARKER.left+c*MARKER.cellWidth}%;top:${MARKER.top+r*MARKER.cellHeight}%;width:${MARKER.cellWidth}%;height:${MARKER.cellHeight}%;background:#000`;cells.push(cell);overlay.append(cell);}
  shadow.append(overlay);
  return new Promise(resolve=>{
   let first=null,done=false;const finish=()=>{if(!done){done=true;overlay.remove();void flush();resolve();}};
   const frame=ts=>{if(done)return;if(first===null){first=ts;add('marker',{markerId,code,position,status:'CANDIDATE_UNCONFIRMED'},true,ts);}const elapsed=ts-first;const bits=markerBits(code,index,elapsed);cells.forEach((cell,i)=>{cell.style.background=bits[i]?'#fff':'#000';});if(elapsed<MARKER.visibleMs)requestAnimationFrame(frame);else finish();};
   requestAnimationFrame(frame);setTimeout(finish,MARKER.visibleMs+1500);
  });
 }
 function safeTarget(target){if(!(target instanceof Element))return {role:'unknown',label:'unknown',rect:null,limitation:'unknown-target'};const sensitive=target.closest('input,textarea,select,[contenteditable]');let limitation=sensitive?'sensitive-element':target.tagName==='CANVAS'?'canvas':target.shadowRoot?'shadow-boundary':'none';const tag=target.tagName.toLowerCase();let role=sensitive?'control':({button:'button',a:'link',img:'img'}[tag]??'unknown');const attr=target.getAttribute('role');if(!sensitive&&['button','link','tab','menuitem','dialog','img'].includes(attr))role=attr;const aria=sensitive?'':(target.getAttribute('aria-label')??'').trim().toLowerCase();const label=safeLabels.has(aria)?aria:role==='img'?'image':safeLabels.has(role)?role:'unknown';const r=target.getBoundingClientRect();return {role,label,rect:{x:r.x,y:r.y,width:r.width,height:r.height},limitation};}
 /** Window capture phase runs before any page handler or default action (navigation, submit). */
 function click(event){if(event.composedPath().includes(host)||!event.isTrusted)return;add('click',{x:event.clientX,y:event.clientY,target:safeTarget(event.target)});urgent();}
 let lastScroll=0,lastResize=0,lastPath='';
 function route(){const pathname='/'+location.pathname.split('/').filter(Boolean).slice(0,12).map(s=>routes.has(s)?s:'~').join('/');if(pathname!==lastPath){lastPath=pathname;add('route',{origin:location.origin,pathname});}}
 function scroll(){const now=performance.now();if(now-lastScroll>100){lastScroll=now;add('scroll',{x:scrollX,y:scrollY});}}
 let geometryKey='';function resize(){const key=JSON.stringify([innerWidth,innerHeight,devicePixelRatio,visualViewport?.scale??1,screenX,screenY]);if(key!==geometryKey){geometryKey=key;captureRevision++;const now=performance.now();if(now-lastResize>150){lastResize=now;add('resize');}}}
 function visibility(){add('visibility',{state:document.visibilityState==='visible'?'visible':'hidden'},true);if(document.visibilityState==='hidden')void flush();}
 const onFocus=()=>add('focus',{focused:true}),onBlur=()=>add('focus',{focused:false}),pageHide=()=>{add('state',{state:'pause'},true);void flush();};
 window.addEventListener('click',click,true);window.addEventListener('scroll',scroll,{passive:true});window.addEventListener('resize',resize,{passive:true});visualViewport?.addEventListener('resize',resize,{passive:true});document.addEventListener('visibilitychange',visibility);window.addEventListener('focus',onFocus);window.addEventListener('blur',onBlur);window.addEventListener('pagehide',pageHide);
 async function setState(state,discard=false){if(ended)return;if(state==='RECORDING'){if(!paused)return;intervalId=crypto.randomUUID();paused=false;add('state',{state:started?'resume':'start'},true);route();paint();const position=started?'resume':'start';started=true;await marker(position);}else{if(!discard&&!paused)await marker(state==='STOPPED'?'end':'pause');add('state',{state:state==='STOPPED'?'stop':'pause'},true);paused=true;}paint();await flush();if(state==='STOPPED'&&pending.length===0)dispose();}
 let disposed=false;function dispose(){if(disposed)return;disposed=true;ended=true;clearInterval(timer);window.removeEventListener('click',click,true);window.removeEventListener('scroll',scroll);window.removeEventListener('resize',resize);visualViewport?.removeEventListener('resize',resize);document.removeEventListener('visibilitychange',visibility);window.removeEventListener('focus',onFocus);window.removeEventListener('blur',onBlur);window.removeEventListener('pagehide',pageHide);try{chrome.runtime.onMessage.removeListener(command);}catch{}host.remove();if(globalThis.__avfRecorder?.sessionId===sessionId)delete globalThis.__avfRecorder;}
 function command(message,sender,respond){if(message.type==='CONTROL'&&message.sessionId===sessionId){void(async()=>{if(message.discardPending){paused=true;await flush();dropped+=pending.length;pending=[];}await setState(message.state,!!message.discardPending);respond({ok:pending.length===0,remaining:pending.length});})();return true;}if(message.type==='PAGE_CLOCK'&&message.sessionId===sessionId){respond({pageId,clockId,monotonicUs:Math.round(performance.now()*1000)});}return false;}
 chrome.runtime.onMessage.addListener(command);
 pause.onclick=()=>void chrome.runtime.sendMessage({type:'INDICATOR_CONTROL',sessionId,state:paused?'RECORDING':'PAUSED'});
 stop.onclick=()=>void chrome.runtime.sendMessage({type:'INDICATOR_CONTROL',sessionId,state:'STOPPED'});
 mark.onclick=()=>{if(!paused)void marker('manual');};
 const timer=setInterval(()=>{if(!paused){resize();route();}if(pending.length)void flush();},500);
 globalThis.__avfRecorder={sessionId,resume(next){if(next.sessionId===sessionId)void setState('RECORDING');},dispose};
 void setState('RECORDING');
}
