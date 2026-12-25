import {createHash, randomUUID} from 'node:crypto';
import {z} from 'zod';

export class AudioError extends Error {
  constructor(public code: string, message: string) {super(message); this.name = 'AudioError';}
}
const id = z.string().min(1).max(160).regex(/^[A-Za-z0-9_.:-]+$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const us = z.number().int().nonnegative().max(1_800_000_000);
const cleanText = z.string().min(1).max(20_000).refine(s => !/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s), 'Control characters and supplied bidi overrides are forbidden.');
export const LanguageSchema = z.enum(['en', 'ar', 'fr', 'es']);
export type Language = z.infer<typeof LanguageSchema>;
export const CaptionProfileSchema = z.object({
  maxLineCharacters: z.number().int().min(16).max(60).default(42),
  maxLines: z.number().int().min(1).max(2).default(2),
  minDurationUs: us.min(200_000).default(700_000), maxDurationUs: us.max(10_000_000).default(6_000_000),
  maxCharactersPerSecond: z.number().min(4).max(30).default(20),
}).strict().refine(p => p.minDurationUs <= p.maxDurationUs, 'Invalid caption duration limits.');
export type CaptionProfile = z.infer<typeof CaptionProfileSchema>;
// All offsets count Unicode code points, never UTF-16 code units or bytes.
export const NormalizationSpanSchema = z.object({
  originalStart: z.number().int().nonnegative(), originalEnd: z.number().int().positive(),
  normalizedStart: z.number().int().nonnegative(), normalizedEnd: z.number().int().positive(),
  displayStart: z.number().int().nonnegative(), displayEnd: z.number().int().positive(),
}).strict();
export type NormalizationSpan = z.infer<typeof NormalizationSpanSchema>;
export const AlignmentSchema = z.object({
  characters: z.array(z.string().refine(s => Array.from(s).length === 1, 'Exactly one Unicode code point is required.')).min(1).max(20_000),
  characterStartTimesSeconds: z.array(z.number().finite().nonnegative()).min(1).max(20_000),
  characterEndTimesSeconds: z.array(z.number().finite().nonnegative()).min(1).max(20_000),
}).strict();
const InputSchema = z.object({
  schemaVersion: z.literal('1.0'), audioId: id, audioSha256: hash, audioDurationUs: us.positive(),
  language: LanguageSchema.default('en'), originalText: cleanText, normalizedText: cleanText, displayText: cleanText,
  mapping: z.array(NormalizationSpanSchema).min(1).max(20_000).optional(),
  alignment: AlignmentSchema.nullable(),
  provenance: z.object({kind: z.enum(['PROVIDER_CHARACTER_ALIGNMENT', 'LOCAL_MEASURED_ALIGNMENT', 'TEST_FIXTURE']),
    receiptId: id, audioSha256: hash, measuredAt: z.string().datetime()}).strict(),
  profile: CaptionProfileSchema.default(() => CaptionProfileSchema.parse({})),
}).strict();
export type MeasuredCaptionInput = z.input<typeof InputSchema>;
export interface CaptionCue {
  id: string; groupId: string; startUs: number; endUs: number; text: string; lines: string[];
  originalStart: number; originalEnd: number; normalizedStart: number; normalizedEnd: number;
  displayStart: number; displayEnd: number; charactersPerSecond: number;
}
export interface CaptionTrack {
  schemaVersion: '1.0'; id: string; createdAt: string; audioId: string; audioSha256: string; audioDurationUs: number;
  language: Language; direction: 'ltr' | 'rtl'; originalText: string; normalizedText: string; displayText: string;
  mapping: NormalizationSpan[]; cues: CaptionCue[]; profile: CaptionProfile;
  provenance: z.infer<typeof InputSchema>['provenance']; timingStatus: 'SUPPLIED_MEASURED_ALIGNMENT';
  reviewStatus: 'PENDING'; renderShapingStatus: 'NOT_VERIFIED'; translation: null | {sourceTrackId: string; receiptId: string; approvalId: string | null};
}
const CueSchema=z.object({id,groupId:id,startUs:us,endUs:us,text:cleanText,lines:z.array(cleanText).min(1).max(2),originalStart:us,originalEnd:us,normalizedStart:us,normalizedEnd:us,displayStart:us,displayEnd:us,charactersPerSecond:z.number().finite().nonnegative()}).strict();
const TrackSchema=z.object({schemaVersion:z.literal('1.0'),id,createdAt:z.string().datetime(),audioId:id,audioSha256:hash,audioDurationUs:us.positive(),language:LanguageSchema,direction:z.enum(['ltr','rtl']),originalText:cleanText,normalizedText:cleanText,displayText:cleanText,mapping:z.array(NormalizationSpanSchema).min(1).max(20_000),cues:z.array(CueSchema).min(1).max(4_000),profile:CaptionProfileSchema,provenance:InputSchema.shape.provenance,timingStatus:z.literal('SUPPLIED_MEASURED_ALIGNMENT'),reviewStatus:z.literal('PENDING'),renderShapingStatus:z.literal('NOT_VERIFIED'),translation:z.object({sourceTrackId:id,receiptId:id,approvalId:id.nullable()}).strict().nullable()}).strict();
function fail(code: string, message: string): never {throw new AudioError(code, message);}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value); if (!result.success) return fail('CAPTION_SCHEMA_INVALID', result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')); return result.data;
}
const count = (s: string) => Array.from(s).length;
const spaces = (s: string) => s.replace(/\s+/gu, ' ').trim();
function wrap(text: string, profile: CaptionProfile): string[] | null {
  const words = spaces(text).split(' '); const lines: string[] = []; let line = '';
  for (const word of words) {
    if (count(word) > profile.maxLineCharacters) return null;
    const next = line ? `${line} ${word}` : word;
    if (count(next) > profile.maxLineCharacters) {lines.push(line); line = word;} else line = next;
  }
  if (line) lines.push(line); return lines.length > profile.maxLines ? null : lines;
}
function checkedMapping(input: {originalText:string;normalizedText:string;displayText:string;mapping?:NormalizationSpan[]}): NormalizationSpan[] {
  const original = Array.from(input.originalText), normalized = Array.from(input.normalizedText), display = Array.from(input.displayText);
  let mapping = input.mapping;
  if (!mapping) {
    if (input.originalText !== input.normalizedText || input.originalText !== input.displayText) return fail('NORMALIZATION_MAPPING_REQUIRED', 'Changed spoken/display text requires a complete explicit mapping.');
    mapping = original.map((_, i) => ({originalStart:i, originalEnd:i+1, normalizedStart:i, normalizedEnd:i+1, displayStart:i, displayEnd:i+1}));
  }
  let o=0, n=0, d=0;
  for (const span of mapping) {
    if (span.originalStart!==o || span.normalizedStart!==n || span.displayStart!==d || span.originalEnd<=o || span.normalizedEnd<=n || span.displayEnd<=d) return fail('NORMALIZATION_MAPPING_INVALID', 'Mappings must be ordered, nonempty, contiguous, and cover every text exactly.');
    o=span.originalEnd; n=span.normalizedEnd; d=span.displayEnd;
  }
  if (o!==original.length || n!==normalized.length || d!==display.length) return fail('NORMALIZATION_MAPPING_INVALID', 'Mapping coverage differs from the original/spoken/display text.');
  return mapping;
}

/** No alignment estimate, audio generation, translation or alignment service is called. */
export function segmentMeasuredAlignment(value: unknown): CaptionTrack {
  if (typeof value === 'object' && value && (!('alignment' in value) || (value as {alignment:unknown}).alignment == null)) return fail('ALIGNMENT_MISSING', 'Measured character alignment is missing; synchronized captions are blocked.');
  const input = parse(InputSchema, value); const alignment = input.alignment!;
  if (input.provenance.audioSha256 !== input.audioSha256) return fail('ALIGNMENT_AUDIO_MISMATCH', 'Alignment receipt belongs to another audio asset.');
  const chars = Array.from(input.normalizedText), display = Array.from(input.displayText), mapping = checkedMapping(input);
  if (alignment.characters.join('') !== input.normalizedText || alignment.characterStartTimesSeconds.length!==chars.length || alignment.characterEndTimesSeconds.length!==chars.length) return fail('ALIGNMENT_TEXT_MISMATCH', 'Character timing does not exactly cover normalized spoken text.');
  const starts = alignment.characterStartTimesSeconds.map(v=>Math.round(v*1e6)), ends = alignment.characterEndTimesSeconds.map(v=>Math.round(v*1e6));
  for(let i=0;i<chars.length;i++) {
    if (!Number.isSafeInteger(starts[i]) || !Number.isSafeInteger(ends[i]) || starts[i]>ends[i] || ends[i]>input.audioDurationUs || (i>0 && (starts[i]<starts[i-1] || ends[i]<ends[i-1])) || (!/\s/u.test(chars[i]) && starts[i]===ends[i])) return fail('ALIGNMENT_TIMING_INVALID', 'Alignment must be monotonic, positive for spoken characters, and within measured audio duration.');
  }
  // Boundaries are both linguistic boundaries and explicit normalization boundaries.
  const boundaries = [0];
  for(let i=0;i<mapping.length;i++) {
    const end=mapping[i].normalizedEnd, prev=chars[end-1], next=chars[end];
    if (end===chars.length || /\s/u.test(prev) || /[.!?;,:،؛؟。！]/u.test(prev) || /\s/u.test(next??'')) boundaries.push(i+1);
  }
  if(boundaries.length>4_001) return fail('CAPTION_RESOURCE_LIMIT','Caption input has too many potential cue boundaries; split the narration segment.');
  const candidates = new Map<string,CaptionCue>();
  const cueAt = (a:number,b:number):CaptionCue|null => {
    const first=mapping[boundaries[a]], last=mapping[boundaries[b]-1];
    if(!first||!last) return null;
    let left=first.normalizedStart,right=last.normalizedEnd-1;
    while(left<=right&&/\s/u.test(chars[left]))left++; while(right>=left&&/\s/u.test(chars[right]))right--;
    if(left>right)return null;
    const startUs=starts[left],endUs=ends[right],duration=endUs-startUs;
    const text=spaces(display.slice(first.displayStart,last.displayEnd).join('')); const lines=wrap(text,input.profile);
    const cps=count(text)/(duration/1e6);
    if(!lines||duration<input.profile.minDurationUs||duration>input.profile.maxDurationUs||cps>input.profile.maxCharactersPerSecond)return null;
    return {id:'',groupId:'',startUs,endUs,text,lines,originalStart:first.originalStart,originalEnd:last.originalEnd,normalizedStart:first.normalizedStart,normalizedEnd:last.normalizedEnd,displayStart:first.displayStart,displayEnd:last.displayEnd,charactersPerSecond:cps};
  };
  // Dynamic programming prefers measured clause endings without stretching timing.
  const best=Array(boundaries.length).fill(Infinity) as number[], next=Array(boundaries.length).fill(-1) as number[]; best[best.length-1]=0;
  for(let a=boundaries.length-2;a>=0;a--)for(let b=a+1;b<boundaries.length;b++) {
    const first=mapping[boundaries[a]], last=mapping[boundaries[b]-1];
    if(last.displayEnd-first.displayStart>input.profile.maxLineCharacters*input.profile.maxLines+20)break;
    const cue=cueAt(a,b);if(!cue||!Number.isFinite(best[b]))continue;
    // A cue may not overlap the next spoken character after its mapping boundary.
    let following=last.normalizedEnd;while(following<chars.length&&/\s/u.test(chars[following]))following++;
    if(following<chars.length&&cue.endUs>starts[following])continue;
    const clause=/[.!?;,:،؛؟。！]$/u.test(cue.text); const cost=best[b]+1+(clause?0:1.5)+Math.abs((cue.endUs-cue.startUs)/1e6-3)*0.05;
    if(cost<best[a]){best[a]=cost;next[a]=b;candidates.set(`${a}:${b}`,cue);}
  }
  if(!Number.isFinite(best[0]))return fail('CAPTION_READABILITY_BLOCKED','Measured timing and normalization boundaries cannot satisfy this caption profile. Revise/review text or supply measured alignment; timestamps were not invented.');
  const trackId=randomUUID(),cues:CaptionCue[]=[];
  for(let a=0;a<boundaries.length-1;){const b=next[a],cue=candidates.get(`${a}:${b}`)!;const groupId=createHash('sha256').update(`${input.audioSha256}:${cue.normalizedStart}:${cue.normalizedEnd}`).digest('hex').slice(0,24);cues.push({...cue,id:`${trackId}:${cues.length+1}`,groupId});a=b;}
  const track:CaptionTrack={schemaVersion:'1.0',id:trackId,createdAt:new Date().toISOString(),audioId:input.audioId,audioSha256:input.audioSha256,audioDurationUs:input.audioDurationUs,language:input.language,direction:input.language==='ar'?'rtl':'ltr',originalText:input.originalText,normalizedText:input.normalizedText,displayText:input.displayText,mapping,cues,profile:input.profile,provenance:input.provenance,timingStatus:'SUPPLIED_MEASURED_ALIGNMENT',reviewStatus:'PENDING',renderShapingStatus:'NOT_VERIFIED',translation:null};
  validateCaptionTrack(track);return track;
}

export function validateCaptionTrack(track: CaptionTrack): void {
  parse(TrackSchema,track);
  parse(LanguageSchema,track.language);const profile=parse(CaptionProfileSchema,track.profile);
  if(track.direction!==(track.language==='ar'?'rtl':'ltr')||track.audioSha256!==track.provenance.audioSha256)fail('CAPTION_SCHEMA_INVALID','Caption direction or audio provenance is inconsistent.');
  checkedMapping(track);
  if(track.schemaVersion!=='1.0'||!track.cues.length||track.cues.length>4_000||!Number.isSafeInteger(track.audioDurationUs)||track.audioDurationUs<=0)fail('CAPTION_SCHEMA_INVALID','Invalid caption track.');
  const ids=new Set<string>(),groups=new Set<string>();let previousEnd=0,previousOriginal=0,previousNormalized=0,previousDisplay=0;
  for(const cue of track.cues){
    parse(cleanText,cue.text);
    if(ids.has(cue.id)||!Number.isSafeInteger(cue.startUs)||!Number.isSafeInteger(cue.endUs)||cue.startUs<previousEnd||cue.endUs>track.audioDurationUs||cue.endUs<=cue.startUs)fail('CAPTION_TIMING_INVALID','Cue IDs/timing overlap or exceed audio bounds.');
    if(groups.has(cue.groupId)||cue.originalStart!==previousOriginal||cue.normalizedStart!==previousNormalized||cue.displayStart!==previousDisplay||cue.originalEnd<=cue.originalStart||cue.normalizedEnd<=cue.normalizedStart||cue.displayEnd<=cue.displayStart)fail('CAPTION_MAPPING_INVALID','Cues must preserve complete, contiguous semantic text spans.');
    const start=track.mapping.find(m=>m.normalizedStart===cue.normalizedStart),end=track.mapping.find(m=>m.normalizedEnd===cue.normalizedEnd);
    if(!start||!end||start.originalStart!==cue.originalStart||start.displayStart!==cue.displayStart||end.originalEnd!==cue.originalEnd||end.displayEnd!==cue.displayEnd)fail('CAPTION_MAPPING_INVALID','Cue cuts an atomic normalization span.');
    if(!track.translation&&cue.text!==spaces(Array.from(track.displayText).slice(cue.displayStart,cue.displayEnd).join('')))fail('CAPTION_MAPPING_INVALID','Cue display text differs from its stored normalization mapping.');
    ids.add(cue.id);groups.add(cue.groupId);previousEnd=cue.endUs;previousOriginal=cue.originalEnd;previousNormalized=cue.normalizedEnd;previousDisplay=cue.displayEnd;
    const duration=cue.endUs-cue.startUs,lines=wrap(cue.text,profile);
    if(!lines||JSON.stringify(lines)!==JSON.stringify(cue.lines)||duration<profile.minDurationUs||duration>profile.maxDurationUs||count(cue.text)/(duration/1e6)>profile.maxCharactersPerSecond)fail('CAPTION_READABILITY_BLOCKED','Cue text exceeds the declared readability profile.');
    if(Math.abs(cue.charactersPerSecond-count(cue.text)/(duration/1e6))>1e-9)fail('CAPTION_SCHEMA_INVALID','Stored reading-speed measurement is inconsistent.');
  }
  if(previousOriginal!==count(track.originalText)||previousNormalized!==count(track.normalizedText)||previousDisplay!==count(track.displayText))fail('CAPTION_MAPPING_INVALID','Caption cues omit mapped text.');
}

const TranslationSchema=z.object({language:LanguageSchema,receiptId:id,approvalId:id.nullable(),cues:z.array(z.object({groupId:id,text:cleanText}).strict()).min(1).max(4_000),profile:CaptionProfileSchema.optional(),glossary:z.array(z.object({source:cleanText,target:cleanText}).strict()).max(100).default([])}).strict();
/** Supplied translations only; no model, network or invented language content. */
export function translateCueGroups(source:CaptionTrack,value:unknown):CaptionTrack {
  validateCaptionTrack(source);const supplied=parse(TranslationSchema,value);
  if(supplied.language===source.language||supplied.cues.length!==source.cues.length)fail('TRANSLATION_GROUP_MISMATCH','Supply exactly one translated text per source semantic cue group in another language.');
  const entries=new Map(supplied.cues.map(c=>[c.groupId,c.text]));if(entries.size!==source.cues.length)fail('TRANSLATION_GROUP_MISMATCH','Duplicate translation group.');
  const profile=supplied.profile??source.profile,id=randomUUID();
  const cues=source.cues.map((cue,i)=>{const raw=entries.get(cue.groupId);if(raw===undefined)fail('TRANSLATION_GROUP_MISMATCH','Translation references a different semantic group.');const text=spaces(raw),lines=wrap(text,profile);if(!lines)fail('CAPTION_READABILITY_BLOCKED','Translation needs human reflow/revision within its measured spoken segment.');
    const numbers=(s:string)=>(s.match(/[+-]?\p{Nd}+(?:[.,٬٫]\p{Nd}+)*(?:%|٪)?/gu)??[]).sort();
    if(JSON.stringify(numbers(text))!==JSON.stringify(numbers(cue.text)))fail('TRANSLATION_FACT_MISMATCH','Numeric tokens changed; an explicitly reviewed normalization path is required.');
    for(const term of supplied.glossary)if(cue.text.includes(term.source)&&!text.includes(term.target))fail('TRANSLATION_GLOSSARY_MISMATCH','A supplied trading/pronunciation glossary term is missing.');
    return {...cue,id:`${id}:${i+1}`,text,lines,charactersPerSecond:count(text)/((cue.endUs-cue.startUs)/1e6)};});
  const track:CaptionTrack={...source,id,createdAt:new Date().toISOString(),language:supplied.language,direction:supplied.language==='ar'?'rtl':'ltr',cues,profile,reviewStatus:'PENDING',renderShapingStatus:'NOT_VERIFIED',translation:{sourceTrackId:source.id,receiptId:supplied.receiptId,approvalId:supplied.approvalId}};
  validateCaptionTrack(track);return track;
}
function timestamp(timeUs:number,separator:','|'.'){const ms=Math.round(timeUs/1000),h=Math.floor(ms/3_600_000),m=Math.floor(ms/60_000)%60,s=Math.floor(ms/1000)%60;return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}${separator}${String(ms%1000).padStart(3,'0')}`;}
function exportedLines(track:CaptionTrack,cue:CaptionCue){return cue.lines.map(line=>{const escaped=line.replace(/&/gu,'&amp;').replace(/</gu,'&lt;').replace(/>/gu,'&gt;');return track.direction==='rtl'?`\u200f${escaped}`:escaped;}).join('\n');}
/** UTF-8 bytes. Logical Arabic order is preserved; RLM declares direction, not glyph shaping. */
export function exportSrt(track:CaptionTrack):Buffer{validateCaptionTrack(track);return Buffer.from(track.cues.map((c,i)=>`${i+1}\n${timestamp(c.startUs,',')} --> ${timestamp(c.endUs,',')}\n${exportedLines(track,c)}\n`).join('\n'),'utf8');}
export function exportVtt(track:CaptionTrack):Buffer{validateCaptionTrack(track);return Buffer.from(`WEBVTT\n\n${track.cues.map((c,i)=>`${i+1}\n${timestamp(c.startUs,'.')} --> ${timestamp(c.endUs,'.')} align:${track.direction==='rtl'?'end':'center'}\n${exportedLines(track,c)}\n`).join('\n')}`,'utf8');}
