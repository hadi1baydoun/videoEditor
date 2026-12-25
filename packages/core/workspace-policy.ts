import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {Store,now} from './store.js';
import {providerNameSchema} from '../providers/registry.js';

/**
 * Workspace-level owner policies (ADR-030). One persistent owner decision replaces a repeated administrative
 * confirmation in Simple mode. They never cover external sharing of new material, privacy exceptions, content approval
 * or publishing, and they never apply to TEST_FIXTURE projects.
 */
export const OWNER_RECORDINGS_STATEMENT='Recordings uploaded here are created by me or authorized for editing.';
const Enabled=z.object({id:z.string().uuid(),enabled:z.boolean(),changedAt:z.string()}).strict();
export const WorkspacePolicySchema=z.object({
 /** New uploads receive the source-rights record under this one-time owner statement. */
 ownerRecordings:Enabled.extend({statement:z.literal(OWNER_RECORDINGS_STATEMENT)}).nullable(),
 /** No masking unless the owner asks for it: a no-mask privacy review is recorded automatically. */
 noMaskingByDefault:Enabled.nullable(),
 /** Providers (with their exact model) the owner allowed to receive prepared frames on "Produce video" without asking again. */
 rememberedProviders:z.array(z.object({provider:providerNameSchema,model:z.string().trim().min(1).max(200).nullable(),rememberedAt:z.string()}).strict()).max(16),
}).strict();
export type WorkspacePolicy=z.infer<typeof WorkspacePolicySchema>;
const KEY='workspace.policy';
const EMPTY:WorkspacePolicy={ownerRecordings:null,noMaskingByDefault:null,rememberedProviders:[]};
const table=(store:Store)=>store.db.exec('CREATE TABLE IF NOT EXISTS service_settings(key TEXT PRIMARY KEY,json TEXT NOT NULL)');

export function readWorkspacePolicy(store:Store):WorkspacePolicy{table(store);const row=store.db.prepare('SELECT json FROM service_settings WHERE key=?').get(KEY);return row?WorkspacePolicySchema.parse(JSON.parse(String(row.json))):EMPTY;}
function write(store:Store,value:WorkspacePolicy){table(store);store.db.prepare('INSERT INTO service_settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json').run(KEY,JSON.stringify(WorkspacePolicySchema.parse(value)));return value;}
/** Effective defaults: "no masking unless asked" is on until the owner turns it off; owner-recordings needs one explicit opt-in. */
export const ownerRecordingsEnabled=(policy:WorkspacePolicy)=>policy.ownerRecordings?.enabled===true;
/** Simple-only app: there is no masking editor, so no-masking always applies. */
export const noMaskingEnabled=(_policy:WorkspacePolicy)=>true;
export const providerRemembered=(policy:WorkspacePolicy,provider:string,model:string|null)=>policy.rememberedProviders.some(p=>p.provider===provider&&p.model===model);

export const WorkspacePolicyUpdate=z.object({ownerRecordings:z.boolean().optional(),noMaskingByDefault:z.boolean().optional(),forgetProviders:z.array(providerNameSchema).max(16).optional(),confirmed:z.literal(true)}).strict();
export function updateWorkspacePolicy(store:Store,input:unknown){
 const body=WorkspacePolicyUpdate.parse(input),prior=readWorkspacePolicy(store),at=now();
 const next:WorkspacePolicy={...prior,
  ownerRecordings:body.ownerRecordings===undefined?prior.ownerRecordings:{id:randomUUID(),enabled:body.ownerRecordings,changedAt:at,statement:OWNER_RECORDINGS_STATEMENT},
  noMaskingByDefault:body.noMaskingByDefault===undefined?prior.noMaskingByDefault:{id:randomUUID(),enabled:body.noMaskingByDefault,changedAt:at},
  rememberedProviders:body.forgetProviders?prior.rememberedProviders.filter(p=>!body.forgetProviders!.includes(p.provider)):prior.rememberedProviders};
 store.audit('WORKSPACE_POLICY_CHANGED',{ownerRecordings:ownerRecordingsEnabled(next),noMaskingByDefault:noMaskingEnabled(next),rememberedProviders:next.rememberedProviders.map(p=>`${p.provider}:${p.model??'default'}`)});
 return write(store,next);
}
export function rememberProvider(store:Store,provider:string,model:string|null){
 const prior=readWorkspacePolicy(store);if(providerRemembered(prior,provider,model))return prior;
 store.audit('WORKSPACE_PROVIDER_REMEMBERED',{provider,model});
 return write(store,{...prior,rememberedProviders:[...prior.rememberedProviders.filter(p=>p.provider!==provider),{provider,model,rememberedAt:now()}].slice(-16)});
}
