/**
 * One common interface for every AI model the films can use (video, image, presenter/avatar, voice, upscale,
 * free stock footage). Each provider is ONE adapter file in packages/aigen/adapters/ plus ONE price file in
 * config/ai-prices/<adapter id>.json; the registry discovers both at start, so adding a model needs no other code change.
 *
 * Rules every adapter follows:
 * - Built from the provider's official API documentation (docs URL recorded below). A feature with no public API is
 *   declared with `available: false` and a plain reason, never faked.
 * - estimate() is pure and free (prices come from the editable price table, never from a paid call).
 * - checkKey() makes at most ONE free metadata call (account / models / credits) and NEVER starts a generation.
 * - submit() returns the provider's job id as soon as the provider accepted the request; the caller saves it BEFORE
 *   polling, so a restart resumes the same job and never pays twice.
 * - The key is passed in the call context only; adapters never log it, never put it in an error message, never return it.
 */
export type AiRole = 'DIRECTOR' | 'VIDEO' | 'IMAGE' | 'AVATAR' | 'VOICE' | 'UPSCALE' | 'STOCK';
/** How a model is billed in the price table. */
export type PriceUnit = 'PER_SECOND' | 'PER_IMAGE' | 'PER_MINUTE' | 'PER_1K_CHARS' | 'PER_REQUEST' | 'FREE';
/** The quality class the cost router matches against a shot's need (abstract light → BASIC is enough; faces → PREMIUM). */
export type Quality = 'BASIC' | 'GOOD' | 'PREMIUM';

export interface AiModel {
  /** Stable id, unique inside the adapter (e.g. 'kling-v2-1-master'). The global id is `${adapter.id}/${model.id}`. */
  id: string;
  /** Plain name the owner sees ("Kling 2.1 Master"). */
  label: string;
  role: AiRole;
  quality: Quality;
  /** What the model accepts: text prompt, a first-frame image, a script (avatar / voice), a video (upscale). */
  inputs: Array<'TEXT' | 'IMAGE' | 'SCRIPT' | 'VIDEO' | 'QUERY'>;
  /** Clip lengths the API accepts (video / avatar), in seconds; the router picks the shortest that covers the shot. */
  seconds?: number[];
  /** The longest clip the API accepts. */
  maxSeconds?: number;
  /** Output sizes the API accepts, as the provider names them ('720p', '1080p', '1024x1024'). */
  resolutions?: string[];
  /** Aspect ratios accepted ('16:9', '9:16', '1:1'). */
  aspects?: string[];
  /** Set on a DRAFT-tier model (cheap/fast): the id of the final model it drafts for, in the same adapter. Draft models are never used as finals. */
  draftOf?: string;
  /** The first-frame picture this model accepts (aspect range w/h, smallest width / height in px), when the provider documents it. */
  imageInput?: {minAspect?: number; maxAspect?: number; minWidth?: number; minHeight?: number};
  /** True when the model runs on this PC (no money, no key). */
  local?: boolean;
  /** False when the feature has no public API (or is not installed here): shown greyed with `reason`, never called. */
  available?: boolean;
  reason?: string;
}

export interface AiAdapter {
  /** Stable adapter id, also the price-file name and the key-store name ('kling', 'fal', 'pexels', 'local-ltx'). */
  id: string;
  /** Provider name the owner sees ("Kling AI"). */
  provider: string;
  /** Roles this adapter serves (an aggregator serves several). */
  roles: AiRole[];
  /** Official pages shown on the Settings card. */
  links: {docs: string; pricing: string; terms: string; keys?: string};
  /** A plain one-line licence / terms note copied onto every result ("Commercial use allowed for paid plans — see terms"). */
  termsNote: string;
  /** How the key is entered: one secret, or none (local / free engines). Some providers need two parts (id + secret). */
  /** pattern: a regex the key must match (checked before saving, so a wrong kind of value is caught in plain words). */
  key: {kind: 'NONE'} | {kind: 'API_KEY'; label?: string; hint?: string; pattern?: string} | {kind: 'KEY_PAIR'; labels: [string, string]; hint?: string; pattern?: string};
  /** True when nothing it does costs money (local engines, free stock). */
  free?: boolean;
  models: AiModel[];
  /** The company / console this adapter belongs to: one entry per company in Settings (defaults to the adapter itself). */
  company?: {id: string; name: string};
  /** Adapters of one console share ONE key (e.g. two model families on one platform): the key is stored under this id. */
  keyId?: string;
  /** The env variable older parts of the app read this key from (kept working; Settings stores it encrypted). */
  envKey?: string;
  /** Keyless adapters (this PC, keys kept elsewhere): whether a model can run now. */
  ready?(model: AiModel): boolean | Promise<boolean>;
  /** Connected through another part of Settings (e.g. the Director sign-ins): shown, with no key field of its own. */
  managedBy?: string;
  /** The models (and prices, when the API reports them) the owner's account offers — read with the key check, never a generation. */
  listModels?(ctx: CallContext): Promise<Array<AiModel & {prices?: Array<{resolution: string; unit: PriceUnit; usd: number}>}>>;
  /** One free metadata call. Never a generation. */
  checkKey(ctx: CallContext): Promise<KeyCheck>;
  /** Starts the work. Returns as soon as the provider has accepted it (or, for synchronous APIs, the finished result). */
  submit(ctx: CallContext, req: GenRequest): Promise<Submitted>;
  /** One status check of a submitted job. */
  poll(ctx: CallContext, job: JobRef): Promise<PollResult>;
  /** Saves the finished result to `dest` (a file path the caller owns). */
  download(ctx: CallContext, job: JobRef, result: PollResult, dest: string): Promise<{path: string; mime: string}>;
  /** Best-effort cancel; resolves even when the provider has no cancel endpoint. */
  cancel(ctx: CallContext, job: JobRef): Promise<void>;
}

export interface CallContext {
  /** The decrypted secret(s); NEVER log, persist or echo. For KEY_PAIR: key = first part, secret = second. */
  key: string | null;
  secret?: string | null;
  signal?: AbortSignal;
  /** fetch with a timeout; adapters use this, never the global fetch, so the server can audit egress without the key. */
  http: (url: string, init?: RequestInit & {timeoutMs?: number}) => Promise<Response>;
}

export type KeyCheck = {state: 'CONNECTED'; detail?: string; credit?: string | null} | {state: 'INVALID_KEY' | 'NO_CREDIT' | 'UNREACHABLE' | 'UNAVAILABLE'; detail: string};

export interface GenRequest {
  model: string;
  /** English prompt (visual words) — video, image, stock query. */
  prompt?: string;
  negative?: string;
  /** A first frame (image-to-video) as a local file path; the adapter uploads or inlines it as its API requires. */
  imagePath?: string;
  /** Presenter / voice script. */
  script?: string;
  /** The owner's own (or the provider's stock) avatar / voice id; never an imitation of a real person. */
  avatarId?: string;
  voiceId?: string;
  /** Upscale input. */
  videoPath?: string;
  seconds?: number;
  resolution?: string;
  aspect?: '16:9' | '9:16' | '1:1';
  seed?: number | null;
}

export interface Submitted {
  /** The provider's job / task / generation id — saved before any polling. */
  providerJobId: string;
  /** Some APIs answer synchronously: the result is already here (poll() is then not needed). */
  done?: PollResult;
}
export interface JobRef {providerJobId: string; model: string; request: GenRequest}
export interface PollResult {
  state: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
  /** 0-1 when the provider reports it. */
  progress?: number | null;
  /** Where the finished file is (provider URL) or inline data. */
  url?: string | null;
  base64?: string | null;
  mime?: string | null;
  /** The real amount the provider charged (USD), when its API returns it. */
  costUsd?: number | null;
  /** True when the provider states it did not charge for a failed job (the only case an automatic retry is allowed). */
  notCharged?: boolean;
  error?: string | null;
  /** Stock footage: author / page / licence for the licence record. */
  credit?: {author: string; page: string; licence: string} | null;
  seed?: number | null;
}

/** One row of the editable price table (config/ai-prices/<adapter>.json holds the defaults). */
export interface PriceRow {
  model: string;
  /** '*' = any resolution. */
  resolution: string;
  unit: PriceUnit;
  usd: number;
  /** Where the number comes from and when it was read ("https://… read 2026-10-16"). */
  source: string;
  updated: string;
  /** An estimate borrowed from a priced sibling of the same family (its id), shown as "estimate" on every card. */
  estimate?: string | null;
}
export interface PriceFile {adapter: string; currency: 'USD'; rows: PriceRow[]}
