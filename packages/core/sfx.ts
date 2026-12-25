import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {commitFile,contained,run,tools} from './media.js';
import type {Store} from './store.js';

/**
 * Sound effects: clicks, whooshes, pops, dings, rises, typing — synthesized locally with FFmpeg,
 * so no download and no licence is involved. Each sound is made once and kept as an asset (48 kHz stereo WAV).
 */
const RECIPES: Record<string, string> = {
 CLICK: "aevalsrc='0.9*exp(-t*180)*sin(2*PI*2300*t)+0.4*exp(-t*90)*sin(2*PI*900*t)':s=48000:d=0.09",
 POP: "aevalsrc='0.8*exp(-t*28)*sin(2*PI*(420+1100*exp(-t*35))*t)':s=48000:d=0.2",
 DING: "aevalsrc='0.45*exp(-t*3.5)*(sin(2*PI*1318.5*t)+0.45*sin(2*PI*2637*t)+0.2*sin(2*PI*3955*t))':s=48000:d=1.3",
 RISE: "aevalsrc='0.32*sin(2*PI*(220*t+520*t*t))*min(1\\,t*5)*max(0\\,1-t/0.85)':s=48000:d=0.85",
 TYPING: "aevalsrc='0.55*exp(-mod(t\\,0.105)*230)*sin(2*PI*(1700+300*sin(t*37))*t)':s=48000:d=0.95",
 // Film sounds never read as computer beeps — air is low-passed noise in the 120-600 Hz band,
 // weight is a warm 45-90 Hz sub pulse, each around -18 dBFS. No short sine tones above 400 Hz in the film's sounds.
 WHOOSH: 'anoisesrc=d=0.6:c=pink:r=48000:a=0.9,highpass=f=120,lowpass=f=600,afade=t=in:d=0.28:curve=exp,afade=t=out:st=0.28:d=0.32:curve=exp,volume=0.5',
 /** A soft cursor press: a short low air puff with a warm 70 Hz body (the film's click). */
 PRESS: "anoisesrc=d=0.25:c=brown:r=48000:a=0.6,highpass=f=120,lowpass=f=500,afade=t=out:st=0.02:d=0.2:curve=exp,volume=0.35[n];aevalsrc='0.22*exp(-t*20)*sin(2*PI*70*t)':s=48000:d=0.25[b];[n][b]amix=inputs=2:normalize=0",
 SWOOSH_DOWN: 'anoisesrc=d=0.45:c=brown:r=48000:a=0.7,highpass=f=120,lowpass=f=2400,afade=t=in:d=0.08,afade=t=out:st=0.1:d=0.35:curve=exp',
 /** Sub-bass impact for major page transitions and the end card: a falling 70→38 Hz thump with a short body. */
 IMPACT: "aevalsrc='0.95*exp(-t*6)*sin(2*PI*(38*t+32*(1-exp(-t*14))/14))+0.25*exp(-t*40)*sin(2*PI*120*t)':s=48000:d=0.9",
 // Trailer sound design — all synthesized here, no download, no licence.
 /** A riser whose peak is its last frame (placed so the peak lands exactly on the hit). */
 RISER: "aevalsrc='0.35*(t/2.4)^2*(sin(2*PI*(180*t+260*t*t/2.4))+0.5*sin(2*PI*(361*t+520*t*t/2.4)))+0.08*(t/2.4)^3*(random(0)*2-1)':s=48000:d=2.4",
 /** A reverse swell sucked into a cut. */
 SUCKBACK: "aevalsrc='0.5*(t/0.6)^3*(random(0)*2-1)*(0.6+0.4*sin(2*PI*90*t))':s=48000:d=0.6,highpass=f=300,lowpass=f=7000",
 /** A braam: a low, wide, brassy blast with a slow decay. */
 BRAAM: "aevalsrc='0.55*exp(-t*1.1)*min(1\\,t*12)*(sin(2*PI*55*t)+0.6*sin(2*PI*110.5*t+sin(2*PI*3*t))+0.35*sin(2*PI*165.3*t)+0.2*sin(2*PI*221*t))':s=48000:d=2.6,lowpass=f=1800",
 /** A sub-bass drop under hits (60 → 28 Hz). */
 SUB_DROP: "aevalsrc='0.9*exp(-t*2.2)*sin(2*PI*(60*t-16*t*t))':s=48000:d=1.2",
 /** A short electric synth pulse for each chain connection. */
 CHAIN_PULSE: "aevalsrc='0.2*exp(-t*9)*sin(2*PI*(55+30*exp(-t*20))*t)':s=48000:d=0.45[b];anoisesrc=d=0.45:c=pink:r=48000:a=0.5,highpass=f=120,lowpass=f=600,afade=t=in:d=0.06,afade=t=out:st=0.08:d=0.37:curve=exp,volume=0.25[n];[b][n]amix=inputs=2:normalize=0",
 /** A rising shimmer for chart chases. */
 SHIMMER: 'anoisesrc=d=1.2:c=pink:r=48000:a=0.8,highpass=f=120,lowpass=f=600,afade=t=in:d=0.7:curve=qsin,afade=t=out:st=0.7:d=0.5:curve=exp,volume=0.3',
 /** A soft count-up tick. */
 TICK: "aevalsrc='0.16*exp(-t*30)*sin(2*PI*80*t)':s=48000:d=0.2",
 /** An airy glass-lift whoosh. */
 GLASS_LIFT: 'anoisesrc=d=0.5:c=pink:r=48000:a=0.8,highpass=f=120,lowpass=f=600,afade=t=in:d=0.18:curve=exp,afade=t=out:st=0.18:d=0.32:curve=exp,volume=0.4',
 /** A soft sub thud when a slab lands. */
 THUD: "aevalsrc='0.8*exp(-t*14)*sin(2*PI*(70*t-30*t*t))':s=48000:d=0.4",
 /** A bright stinger for the button beat. */
 STINGER: "aevalsrc='0.3*exp(-t*2.6)*(sin(2*PI*45*t)+0.5*sin(2*PI*90.5*t))':s=48000:d=1.4[b];anoisesrc=d=1.4:c=brown:r=48000:a=0.7,highpass=f=120,lowpass=f=600,afade=t=out:st=0.05:d=1.2:curve=exp,volume=0.3[n];[b][n]amix=inputs=2:normalize=0",
 /** A long reverb-like tail for the end. */
 RING_OUT: "aevalsrc='0.22*exp(-t*0.9)*(sin(2*PI*220*t)+0.6*sin(2*PI*330.3*t)+0.4*sin(2*PI*440.7*t))*(0.7+0.3*sin(2*PI*0.7*t))':s=48000:d=3.2,lowpass=f=2500",
 /** A low tension drone bed for act 1. */
 DRONE: "aevalsrc='0.22*min(1\\,t/1.2)*min(1\\,(6-t)/1.5)*(sin(2*PI*41*t)+0.7*sin(2*PI*61.7*t+0.5*sin(2*PI*0.3*t))+0.25*sin(2*PI*123*t))':s=48000:d=6",
};
const VERSION = 'sfx-v3';
function migrate(store: Store) {store.db.exec('CREATE TABLE IF NOT EXISTS sfx_assets(sound TEXT PRIMARY KEY,json TEXT NOT NULL)');}
const making = new Map<string, Promise<string>>();
async function make(store: Store, sound: string, signal?: AbortSignal) {
 const recipe = RECIPES[sound]; if (!recipe) throw new Error(`Unknown sound effect ${sound}`);
 const t = await tools(), folder = join(store.root, 'staging'); await contained(store.root, folder);
 const path = join(folder, `${randomUUID()}.sfx.wav`);
 await run(t.ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', recipe, '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le', '-f', 'wav', '-n', path], {signal, timeoutMs: 60_000});
 const asset = await commitFile(store, path, 'audio/wav', {kind: 'SYNTH_SOUND_EFFECT', sound, version: VERSION});
 store.db.prepare('INSERT INTO sfx_assets VALUES(?,?) ON CONFLICT(sound) DO UPDATE SET json=excluded.json').run(sound, JSON.stringify({assetId: asset.id, version: VERSION}));
 return asset.id;
}
/** The asset id of each requested sound, synthesized on first use. */
export async function ensureSfx(store: Store, sounds: string[], signal?: AbortSignal): Promise<Record<string, string>> {
 migrate(store); const out: Record<string, string> = {};
 for (const sound of [...new Set(sounds)]) {
  const row = store.db.prepare('SELECT json FROM sfx_assets WHERE sound=?').get(sound) as {json: string} | undefined, kept = row ? JSON.parse(row.json) as {assetId: string; version: string} : null;
  let id = kept && kept.version === VERSION ? kept.assetId : null;
  if (id) {try {store.asset(id);} catch {id = null;}}
  if (!id) {const running = making.get(sound) ?? make(store, sound, signal); making.set(sound, running); try {id = await running;} finally {making.delete(sound);}}
  out[sound] = id;
 }
 return out;
}
export const SFX_LABELS: Record<string, string> = {CLICK: 'Click', WHOOSH: 'Whoosh', POP: 'Pop', DING: 'Ding', RISE: 'Rise', TYPING: 'Typing', SWOOSH_DOWN: 'Swoosh down', IMPACT: 'Impact', RISER: 'Riser', SUCKBACK: 'Suckback', BRAAM: 'Braam', SUB_DROP: 'Sub drop', CHAIN_PULSE: 'Chain pulse', PRESS: 'Soft press', SHIMMER: 'Shimmer', TICK: 'Tick', GLASS_LIFT: 'Glass lift', THUD: 'Thud', STINGER: 'Stinger', RING_OUT: 'Ring-out', DRONE: 'Drone'};
/** Each synthesized sound's length in seconds (so the film can place a riser's peak exactly on its hit). */
export const SFX_SECONDS: Record<string, number> = {CLICK: 0.09, POP: 0.2, DING: 1.3, RISE: 0.85, TYPING: 0.95, WHOOSH: 0.6, SWOOSH_DOWN: 0.45, IMPACT: 0.9, RISER: 2.4, SUCKBACK: 0.6, BRAAM: 2.6, SUB_DROP: 1.2, CHAIN_PULSE: 0.45, PRESS: 0.25, SHIMMER: 1.2, TICK: 0.2, GLASS_LIFT: 0.5, THUD: 0.4, STINGER: 1.4, RING_OUT: 3.2, DRONE: 6};
