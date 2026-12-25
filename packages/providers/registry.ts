import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import {AppError} from '../core/contracts.js';

/**
 * Generic provider registry. Providers are equal peers: no provider is the
 * implicit main authority and none is secondary. A provider only describes how
 * to reach it (transport) and what it can do (capabilities). Roles own
 * permissions; the provider assigned to a role receives that role's
 * permissions and capabilities for the duration of the assignment.
 *
 * Built-in definitions cover the installed native tools. Additional providers
 * (Gemini, Qwen, OpenRouter-routed models, …) are added through
 * config/providers.json without touching orchestration logic.
 */
export type ProviderTransport='codex-cli'|'opencode'|'claude-cli';

export interface ProviderCapabilities {text:boolean;structuredOutput:boolean;vision:boolean;tools:boolean}

export interface ProviderDefinition {
  id:string;
  label:string;
  transport:ProviderTransport;
  /** Transport-level provider id (OpenCode provider, e.g. 'zai-coding-plan'). */
  transportProviderId?:string;
  /** Providers whose terms require an owner policy review before automatic use. */
  policyStatus:'PERMITTED'|'REVIEW_REQUIRED';
  /** An owner-supplied API key (billed per use to the owner) is allowed next to subscriptions. */
  billing?:'SUBSCRIPTION'|'PAY_PER_USE';
  capabilities:ProviderCapabilities;
  notes?:string;
  /** The company this provider belongs to (Settings shows one entry per company: its subscription and its API key together). */
  company?:{id:string;name:string};
}

const idPattern=/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Standalone provider-id schema for API inputs: format-valid, registry-agnostic. Registry membership is checked separately. */
export const providerNameSchema=z.string().trim().min(1).max(64).regex(idPattern);
export const ProviderDefinitionSchema=z.object({
  id:z.string().regex(idPattern),
  label:z.string().trim().min(1).max(80),
  transport:z.enum(['codex-cli','opencode','claude-cli']),
  transportProviderId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/).optional(),
  policyStatus:z.enum(['PERMITTED','REVIEW_REQUIRED']).default('PERMITTED'),
  billing:z.enum(['SUBSCRIPTION','PAY_PER_USE']).optional(),
  capabilities:z.object({text:z.boolean(),structuredOutput:z.boolean(),vision:z.boolean(),tools:z.boolean()}).strict(),
  notes:z.string().max(1000).optional(),
  company:z.object({id:z.string().regex(idPattern),name:z.string().trim().min(1).max(80)}).strict().optional()
}).strict();

/** Roles own permissions. Capabilities listed here are what the role needs from its assigned provider. */
export interface RoleDefinition {
  id:string;
  label:string;
  description:string;
  /** Capability floor the assigned provider must expose for this role. */
  requires:Partial<ProviderCapabilities>;
}

export const ROLE_DEFINITIONS:readonly RoleDefinition[]=Object.freeze([
  {id:'director',label:'Director',description:'Creative lead: proposes and compiles plans, revises and reviews against approved evidence.',requires:{text:true,structuredOutput:true,vision:true}},
  {id:'producer',label:'Producer',description:'Turns accepted proposals into executable, schema-validated plans and patches.',requires:{text:true,structuredOutput:true}},
  {id:'reviewer',label:'Reviewer / Critic',description:'Reviews rendered output and drafts; may inspect images.',requires:{text:true,vision:true}},
  {id:'writer',label:'Writer',description:'Writes narration, titles and treatment copy.',requires:{text:true}},
  {id:'researcher',label:'Researcher',description:'Summarizes source material and answers bounded questions.',requires:{text:true}}
] as const);
export const ROLE_IDS=ROLE_DEFINITIONS.map(role=>role.id);
export type RoleId=typeof ROLE_DEFINITIONS[number]['id'];

export const BUILTIN_PROVIDERS:readonly ProviderDefinition[]=Object.freeze([
  {id:'Codex',label:'Codex · ChatGPT subscription',company:{id:'openai',name:'OpenAI'},transport:'codex-cli',policyStatus:'PERMITTED',capabilities:{text:true,structuredOutput:true,vision:true,tools:false},notes:'Native Codex CLI with the fixed read-only no-tools profile.'},
  {id:'Claude',label:'Claude · Claude Code subscription',company:{id:'anthropic',name:'Anthropic (Claude)'},transport:'claude-cli',policyStatus:'REVIEW_REQUIRED',capabilities:{text:true,structuredOutput:true,vision:true,tools:false},notes:'Native login confirmed; unattended automatic use still requires an owner policy review.'},
  {id:'GLM',label:'GLM · Z.AI Coding Plan via OpenCode',company:{id:'zai',name:'Z.AI (GLM)'},transport:'opencode',transportProviderId:'zai-coding-plan',policyStatus:'PERMITTED',capabilities:{text:true,structuredOutput:true,vision:true,tools:false},notes:'Owner decision ADR-021: OpenCode is a Z.ai-listed supported tool; every tool is denied.'},
  {id:'ClaudeAPI',label:'Claude · Anthropic API key',company:{id:'anthropic',name:'Anthropic (Claude)'},transport:'opencode',transportProviderId:'anthropic',policyStatus:'PERMITTED',billing:'PAY_PER_USE',capabilities:{text:true,structuredOutput:true,vision:true,tools:false},notes:'The owner’s own Anthropic API key (Claude Console), billed per use to the owner, through OpenCode with every tool denied. Never chosen automatically.'}
] as const);
/** True for providers that run on an owner-supplied API key and are billed per use. */
export function isPayPerUse(id:string){const registry=builtinRegistry();return registry.has(id)&&registry.get(id).billing==='PAY_PER_USE';}
/** OpenCode provider ids that run on an owner API key (not a subscription plan). */
export const PAY_PER_USE_OPENCODE=new Set(BUILTIN_PROVIDERS.filter(p=>p.billing==='PAY_PER_USE'&&p.transportProviderId).map(p=>p.transportProviderId!));

/** Owner-editable extra/override definitions. Schema failures are surfaced, never silently dropped. */
export function parseProviderConfig(value:unknown):ProviderDefinition[]{
  const parsed=z.object({schemaVersion:z.literal('1.0').default('1.0'),providers:z.array(ProviderDefinitionSchema).max(32).default([])}).passthrough().safeParse(value);
  if(!parsed.success)throw new AppError('PROVIDER_CONFIG_INVALID',`config/providers.json is invalid: ${parsed.error.issues.map(issue=>`${issue.path.join('.')||'(root)'}: ${issue.message}`).join('; ')}`,400);
  return parsed.data.providers.map(entry=>({...entry,capabilities:{...entry.capabilities}}));
}

export async function readProviderConfigFile(path:string):Promise<ProviderDefinition[]>{
  let raw:string;
  try{raw=await readFile(path,'utf8');}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;}
  return parseProviderConfig(JSON.parse(raw));
}

export class ProviderRegistry {
  readonly providers:readonly ProviderDefinition[];
  #byId:Map<string,ProviderDefinition>;
  constructor(definitions:Iterable<ProviderDefinition>){
    const list=[...definitions];
    const seen=new Set<string>();
    for(const definition of list){
      if(seen.has(definition.id))throw new AppError('PROVIDER_CONFIG_INVALID',`Duplicate provider id '${definition.id}'.`,400);
      seen.add(definition.id);
    }
    this.providers=Object.freeze(list);
    this.#byId=new Map(list.map(definition=>[definition.id,definition]));
  }
  has(id:string){return this.#byId.has(id);}
  get(id:string){const definition=this.#byId.get(id);if(!definition)throw new AppError('PROVIDER_UNKNOWN',`Provider '${id}' is not in the registry. Add it in config/providers.json or choose a configured provider.`,404);return definition;}
  ids(){return this.providers.map(definition=>definition.id);}
  /** Zod string validated against this registry; safe for API inputs. */
  schema(message='Choose a provider from the registry.'){return z.string().regex(idPattern).refine(id=>this.has(id),{message});}
  /** Transports with an implemented live invocation path. Others dispatch-block until an adapter lands. */
  hasLiveTransport(id:string){return ['codex-cli','opencode'].includes(this.get(id).transport);}
  meetsRoleRequirements(id:string,roleId:RoleId){const definition=this.get(id),role=ROLE_DEFINITIONS.find(entry=>entry.id===roleId);if(!role)throw new AppError('ROLE_UNKNOWN',`Role '${roleId}' is not defined.`,404);return Object.entries(role.requires).every(([capability,needed])=>!needed||definition.capabilities[capability as keyof ProviderCapabilities]===true);}
}

let cachedDefault:ProviderRegistry|null=null;
/** Built-ins merged with config/providers.json (config entries override built-ins by id). */
export async function buildDefaultRegistry(repositoryRoot:string=process.cwd()):Promise<ProviderRegistry>{
  const extra=await readProviderConfigFile(join(repositoryRoot,'config','providers.json'));
  const merged=new Map<string,ProviderDefinition>(BUILTIN_PROVIDERS.map(definition=>[definition.id,{...definition,capabilities:{...definition.capabilities}}]));
  for(const definition of extra)merged.set(definition.id,definition);
  return new ProviderRegistry(merged.values());
}
/** Synchronous registry without config extras; used where async config loading is impractical. */
export function builtinRegistry(){return cachedDefault??=new ProviderRegistry(BUILTIN_PROVIDERS);}
export function resetBuiltinRegistryCache(){cachedDefault=null;}

/** Role assignments: which provider (and optional model) each role uses. Defaults: Director = GLM. */
export const RoleAssignmentSchema=z.object({providerId:z.string().regex(idPattern),model:z.string().trim().min(1).max(200).nullable().default(null)}).strict();
export type RoleAssignment=z.infer<typeof RoleAssignmentSchema>;
export const RoleAssignmentsSchema=z.record(z.string().regex(idPattern),RoleAssignmentSchema).refine(entries=>Object.keys(entries).every(key=>ROLE_IDS.includes(key as RoleId)),{message:'Unknown role id in assignments.'});
export type RoleAssignments=Record<string,RoleAssignment>;

export function defaultRoleAssignments(registry:ProviderRegistry,preferred='GLM'):RoleAssignments{
  const director=registry.has(preferred)?preferred:registry.ids()[0];
  const fallback=registry.ids().find(id=>id!==director)??director;
  return Object.fromEntries(ROLE_DEFINITIONS.map(role=>[role.id,{providerId:role.id==='director'?director:fallback,model:null}]));
}

/** Resolve a role's provider, validating the assignment against the registry and the role's capability floor. */
export function resolveRole(registry:ProviderRegistry,assignments:RoleAssignments,roleId:RoleId):{providerId:string;model:string|null}{
  const assignment=assignments[roleId];
  if(!assignment)throw new AppError('ROLE_UNASSIGNED',`No provider is assigned to the '${roleId}' role. Configure it in Settings → Providers & roles.`,409);
  const definition=registry.get(assignment.providerId);
  if(!registry.meetsRoleRequirements(definition.id,roleId))throw new AppError('ROLE_CAPABILITY_MISMATCH',`Provider '${definition.id}' does not expose the capabilities the '${roleId}' role requires.`,409);
  return {providerId:definition.id,model:assignment.model};
}
