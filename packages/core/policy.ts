import {z} from 'zod';
import type {Store} from './store.js';

/**
 * Project operating modes.
 *
 * `development_personal`: personal/internal development. Optional verification, future
 * commercial licensing questions and provider-preference prompts must not interrupt
 * rendering and testing. Compliance information is preserved but informational.
 *
 * `commercial_publish`: the appropriate rights/provenance checks apply before final
 * publishing. Nothing is deleted at publish time — the same gates simply switch from
 * informational to enforcing.
 */
export const OPERATING_MODES=['development_personal','commercial_publish'] as const;
export type OperatingMode=typeof OPERATING_MODES[number];
export const OperatingModeSchema=z.enum(OPERATING_MODES);

export interface ModeGates {
  /** External licensed music: rights review is informational (dev) or required (publish). */
  musicRightsReview:'INFORMATIONAL'|'REQUIRED';
  /** Remotion/company license and local-release eligibility record: informational in development. */
  releaseLicenseRecord:'INFORMATIONAL'|'REQUIRED';
  /** Final publishing always requires the full gates in commercial mode. */
  publishingRequiresFullGates:boolean;
  /** OBS recorder synchronization is an optional validation test, never a project blocker. */
  captureSync:'OPTIONAL_VALIDATION'|'REQUIRED';
  /** Generic TTS narration voice (OpenRouter etc.): provenance only in development; a voice-rights review before commercial publishing. ElevenLabs-only gates never apply to it. */
  ttsVoiceRights:'INFORMATIONAL'|'REQUIRED';
}

export function modeGates(mode:OperatingMode):ModeGates{
  return mode==='commercial_publish'
    ? {musicRightsReview:'REQUIRED',releaseLicenseRecord:'REQUIRED',publishingRequiresFullGates:true,captureSync:'REQUIRED',ttsVoiceRights:'REQUIRED'}
    : {musicRightsReview:'INFORMATIONAL',releaseLicenseRecord:'INFORMATIONAL',publishingRequiresFullGates:false,captureSync:'OPTIONAL_VALIDATION',ttsVoiceRights:'INFORMATIONAL'};
}

export function projectOperatingMode(store:Store,projectId:string):OperatingMode{
  const project=store.project(projectId) as {operatingMode?:unknown};
  const parsed=OperatingModeSchema.safeParse(project.operatingMode);
  // Development/personal is the safe default for this local application.
  return parsed.success?parsed.data:'development_personal';
}

export function setProjectOperatingMode(store:Store,projectId:string,mode:OperatingMode){
  store.updateProject(projectId,{operatingMode:mode} as never);
  return mode;
}
