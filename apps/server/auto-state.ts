/**
 * Simple-mode state machine (ADR-030). Pure: derived from the recorded setup facts, never stored, so every screen and
 * test sees the same answer. Order: NEEDS_UPLOAD → PREPARING → (NEEDS_RIGHTS) → (NEEDS_PRIVACY_REVIEW) → READY_FOR_STYLE →
 * READY_TO_PRODUCE → PRODUCING → (NEEDS_MORE_EVIDENCE) → PREVIEW_READY → APPROVED, or FAILED with one plain reason.
 */
export const SIMPLE_STATES=['NEEDS_UPLOAD','PREPARING','NEEDS_RIGHTS','NEEDS_PRIVACY_REVIEW','READY_FOR_STYLE','READY_TO_PRODUCE','PRODUCING','NEEDS_MORE_EVIDENCE','PLAN_READY','RENDER_READY','PREVIEW_READY','APPROVED','FAILED'] as const;
export type SimpleState=typeof SIMPLE_STATES[number];
export interface SimpleFacts{
 importing:boolean;hasSource:boolean;rights:boolean;privacy:boolean;
 /** Workspace policies (ADR-030) and whether the owner must confirm manually because a policy is off. */
 ownerRecordingsPolicy:boolean;noMaskingPolicy:boolean;
 /** Local sensitive-content findings awaiting owner review. No detector exists yet, so this is always 0 today. */
 sensitiveFindings:number;
 styleConfirmed:boolean;
 run:{status:'RUNNING'|'WAITING_OWNER'|'PREVIEW_READY'|'FAILED'|'CANCELLED';approved:boolean;planReview?:boolean;renderReview?:boolean}|null;
}
export function deriveSimpleState(f:SimpleFacts):SimpleState{
 if(f.run?.status==='RUNNING')return 'PRODUCING';
 if(f.run?.status==='WAITING_OWNER')return f.run.planReview?'PLAN_READY':f.run.renderReview?'RENDER_READY':'NEEDS_MORE_EVIDENCE';
 if(f.run?.status==='PREVIEW_READY')return f.run.approved?'APPROVED':'PREVIEW_READY';
 if(f.run?.status==='FAILED')return 'FAILED';
 if(!f.hasSource)return f.importing?'PREPARING':'NEEDS_UPLOAD';
 if(!f.rights)return f.ownerRecordingsPolicy?'PREPARING':'NEEDS_RIGHTS';
 if(f.sensitiveFindings>0)return 'NEEDS_PRIVACY_REVIEW';
 if(!f.privacy)return f.noMaskingPolicy?'PREPARING':'NEEDS_PRIVACY_REVIEW';
 return f.styleConfirmed?'READY_TO_PRODUCE':'READY_FOR_STYLE';
}
/** The six owner-facing production stages; internal stages map onto them (INGEST/EVIDENCE happen before Produce). */
export const SIMPLE_STAGES=[['DIRECTOR','Planning'],['COMPILE','Building'],['TTS','Voice'],['MUSIC','Music'],['RENDER','Rendering'],['QA','Checking']] as const;
