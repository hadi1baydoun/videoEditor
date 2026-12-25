import type {ReactNode} from 'react';

/** A job as the pages see it: the persisted stage text carries a measured percentage when the backend has one. */
export type Job={id:string;type:string;status:string;stage:string|null;percent:number|null;error:string|null;diagnostic:string|null};
const ACTIVE=new Set(['QUEUED','RUNNING']);

/** The real job's stage drives the overlay: a measured percentage when the backend reports one, otherwise indeterminate. */
export function ScanPlayer({src,job,stages,label,children}:{src:string|null;job:Job|null;stages:string[]|null;label:string;children?:ReactNode}){
 const active=!!job&&ACTIVE.has(job.status),stageText=job?.stage??'',current=stages?Math.max(0,stages.findIndex(s=>stageText.startsWith(s))):-1;
 return <div className={`scan-player${active?' scan-active':''}`}>
  {children??(src?<video controls preload="metadata" src={src}/>:<div className="scan-empty">No finished file yet</div>)}
  {active&&<div className="scan-overlay" aria-live="polite">
   <div className="scan-grid"/><div className="scan-line"/>
   <div className="scan-hud">
    <p className="scan-title">{label}</p>
    {stages&&<ol className="scan-stages">{stages.map((s,i)=><li key={s} className={i<current?'done':i===current?'now':''}>{s}</li>)}</ol>}
    <p className="scan-stage">{job.status==='QUEUED'?'Waiting for the local worker…':stageText}</p>
    <div className={`scan-bar${job.percent===null?' scan-bar-indeterminate':''}`}><span style={job.percent===null?undefined:{width:`${job.percent}%`}}/></div>
    {job.percent!==null&&<p className="scan-percent">{job.percent} %</p>}
   </div>
  </div>}
 </div>;
}
