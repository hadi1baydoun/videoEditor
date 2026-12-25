import {test} from 'node:test';
import assert from 'node:assert/strict';
import {z} from 'zod';
import {DEFAULT_TUNE, TECHNIQUE_IDS, knownTechniques, droppedTechniques, matchBrief, rankRequested} from '../packages/photofilm/catalog.js';
import {FINE_PRINT, paperSafe, readingSeconds} from '../packages/photofilm/rules.js';
import {assemble} from '../packages/photofilm/assemble.js';
import type {FilmItem, FilmProps} from '../packages/photofilm/types.js';
import {conceptSchema, enforceStory, paperCopy, stripForbidden, type Read} from '../apps/server/photo-film-plan.js';
import {profileOf} from '../apps/server/photo-film-story.js';
import {closestId, cutWords, extractJson, lenientParse} from '../apps/server/photo-film-lenient.js';
import {briefOrder, fallbackConcept, quotedLines} from '../apps/server/photo-film-fallback.js';
import {assignSamples, moodFit, moodOfWords, musicScore, ownerMusicWords, sampleAllowed, titleFit, weightOf} from '../apps/server/photo-film-sound.js';
import {readingDeficits, selfCheck} from '../apps/server/photo-film-selfcheck.js';
import type {FilmBrief} from '../apps/server/photo-film-media.js';

const finance = profileOf('FINANCE');
const planSchema = z.object({variants: z.array(conceptSchema(finance)).min(1).max(1)}).strict();
const read = (photo: number, stage: string, step: number, numbers: Array<{element: number; value: string; label: string}> = [], mode: 'LIVE' | 'PAPER' | 'OTHER' = 'PAPER'): Read =>
  ({photo, kind: 'SCREEN', shows: `screen ${photo}`, role: `role ${photo}`, step, mode, stage, use: 'KEY', facts: {labels: [`Label ${photo}`], numbers, rules: [], pairs: [], domain: ''}, subjects: []});
const brief = (over: Partial<FilmBrief> = {}): FilmBrief => ({id: 'b', projectId: 'p', createdAt: '', preflightId: 'q', analysisKey: '', contentType: 'FINANCE', goal: 'Build your own edge', audience: 'traders', seconds: 33,
  story: {shape: 'TRAILER_5', hookId: 'CAPABILITY_LINE', hook: 'White type on black: "Your edge. Engineered."', order: 'Hook type, then 3 dashboard header, 1 rule builder, 2 backtest result, then title and CTA.'},
  style: {archetype: 'APPLE', look: 'dark glass'}, brand: null, cta: 'Build your edge today.', required: [], preserve: ['ALGONNEY name', 'Greatness looms ahead', '+108.1%'],
  ownerWords: ['BUILD: Copy idea: "Write your rules." TEST: Copy idea: "Prove them on years of data."'], versions: 1, ...over});
const pictures = [1, 2, 3].map(() => ({width: 1920, height: 1080, elements: [{x: 0.1, y: 0.1, w: 0.3, h: 0.2}, {x: 0.5, y: 0.5, w: 0.25, h: 0.2}], losses: [{x: 0.8, y: 0.8, w: 0.1, h: 0.05}]}));
const reads = [read(1, 'RULES', 2), read(2, 'RESULTS', 3, [{element: 2, value: '+108.1%', label: 'Improvement'}]), read(3, 'OVERVIEW', 1)];
const auto = () => fallbackConcept({pictures, reads, brief: brief(), profile: finance, arch: 'APPLE', title: 'ALGONNEY', ownerWords: brief().ownerWords.join('\n'), accent: '#00f0ff', musicQuery: 'epic motivational'});

// ── 1. A plan never fails on form ──────────────────────────────────────────────────────────────────────────────────
test('lenient plan: a 35-technique answer with over-long text and unknown fields is accepted with every trim noted', () => {
  const c = JSON.parse(JSON.stringify(auto().concept)) as Record<string, unknown> & {shots: Array<Record<string, unknown>>};
  delete c.shots[0].id; for (const s of c.shots) delete s.id;
  const ids = TECHNIQUE_IDS.slice(0, 35), answer = {variants: [{...c, techniques: ids, notPlaced: ids.slice(0, 20).map(id => ({id, reason: 'n/a'})), concept: 'A very long concept name that runs well beyond the forty-eight character limit',
    extraField: 'not in the form', shots: c.shots.map((s, i) => i === 1 ? {...s, camera: 'push 3d', caption: 'This caption is written far too long for the plan form and keeps going on and on past every reasonable limit'} : s)}]};
  assert.equal(planSchema.safeParse(answer).success, false, 'the strict form rejects it');
  const r = lenientParse(planSchema, `Here is the plan:\n\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``);
  assert.ok(r.data, `read leniently: ${r.issues.join('; ')}`);
  const v = r.data!.variants[0];
  assert.equal(v.techniques.length, 16); assert.equal(v.notPlaced.length, 12);
  assert.equal(v.shots[1].camera, 'PUSH_3D', 'a near-miss id is mapped');
  assert.ok(v.concept.length <= 48 && !/\s$/.test(v.concept));
  assert.ok((v.shots[1].caption ?? '').length <= 64 && /limit|past|going|on|reasonable|every|and/.test(v.shots[1].caption ?? ''), 'cut on a word boundary, not rejected');
  assert.ok(r.notes.some(n => n === 'techniques: 35 items; the limit is 16 — trimmed'), r.notes.join('\n'));
  assert.ok(r.notes.some(n => /dropped unknown field extraField/.test(n)));
  assert.ok(r.notes.some(n => /"push 3d" is not a catalogue id — read as PUSH_3D/.test(n)));
});
test('lenient reader: JSON in prose, word-boundary cuts, closest ids; issues listed when nothing fits', () => {
  assert.deepEqual(extractJson('Sure! {"a": 1} hope it helps'), {a: 1});
  assert.equal(extractJson('no json here'), undefined);
  assert.equal(cutWords('Prove them on years of data', 14), 'Prove them on');
  assert.equal(closestId('Dolly-In', ['DOLLY_IN', 'PUSH_3D']), 'DOLLY_IN');
  assert.equal(closestId('zzz', ['DOLLY_IN', 'PUSH_3D']), null);
  const r = lenientParse(z.object({n: z.number().int().min(1)}).strict(), 'not json');
  assert.equal(r.data, null); assert.match(r.issues[0], /not a JSON object/);
});
test('fallback plan: a valid film from the brief and the analysis (order, hook, copy ideas, verified number)', () => {
  const {concept, notes} = auto();
  assert.equal(conceptSchema(finance).safeParse({...concept, shots: concept.shots.map(({id: _i, ...s}) => s)}).success, true);
  assert.equal(concept.shots[0].scene, 'TYPE'); assert.deepEqual(concept.shots[0].text, ['Your edge.', 'Engineered.']);
  assert.deepEqual(concept.shots.filter(s => s.scene === 'FLY').map(s => s.photo), [3, 1, 2], "the brief's picture order");
  assert.deepEqual(concept.shots.filter(s => s.caption).map(s => s.caption), ['Write your rules.', 'Prove them on years of data.']);
  const num = concept.shots.find(s => s.scene === 'NUMBER'); assert.equal(num?.highlights[0].value, '+108.1%');
  assert.equal(concept.title, 'ALGONNEY'); assert.equal(concept.tagline, 'Greatness looms ahead'); assert.equal(concept.cta, 'Build your edge today.');
  assert.ok(notes.some(n => /brief's order \(3, 1, 2\)/.test(n)));
  // The story rules keep the owner's order behind the opening type line.
  const kept = enforceStory(concept, 3, 'TRAILER', finance, new Map(reads.map(q => [q.photo, q])), briefOrder(brief().story.order, 3));
  assert.deepEqual(kept.shots.filter(s => s.scene === 'FLY').map(s => s.photo), [3, 1, 2]);
  assert.deepEqual(briefOrder('Hook type, then 4 Command header, 5 rule builder, 1 backtest result, 2 Strategy Boost climax, 3 BYTest bot', 5), [4, 5, 1, 2, 3]);
  assert.deepEqual(quotedLines('say "Hello there" and “Go now.”'), ['Hello there', 'Go now.']);
});

// ── 2. Brief words: negation and the forbidden set ────────────────────────────────────────────────────────────────
test('brief words: "No cursor arrow, no neon glow, no narration" forbids CURSOR, NEON_FLICKER and VOICE_OVER', () => {
  const m = matchBrief('No cursor arrow, no neon glow, no narration. Show button presses with a soft press and glow only.');
  for (const id of ['CURSOR', 'NEON_FLICKER', 'VOICE_OVER']) assert.ok(m.forbidden.includes(id), id);
  for (const id of ['CURSOR', 'NEON_FLICKER', 'VOICE_OVER']) assert.ok(!m.wanted.includes(id), `${id} is never wanted`);
  assert.ok(m.wanted.includes('GLOW_UP'), '"neon glow" forbids neon, not the glow the owner asks for');
  assert.deepEqual(matchBrief('no shake or glitch please').forbidden.sort(), ['GLITCH', 'SHAKE']);
  assert.deepEqual(matchBrief('Use a dolly zoom. No letterbox.'), {wanted: ['DOLLY_ZOOM'], forbidden: ['LETTERBOX']});
  assert.deepEqual(knownTechniques(['DRONE_BED', 'RISER', 'nope']), ['RISER'], 'retired and unknown ids are dropped');
  assert.deepEqual(droppedTechniques(['DRONE_BED', 'RISER']), ['DRONE_BED']);
});
test('forbidden ids are never placed, even when the Director asks for them', () => {
  const c = auto().concept, notes: string[] = [];
  const asked = {...c, textStyle: 'NEON_FLICKER', techniques: ['VOICE_OVER', 'BLOOM'], shots: c.shots.map((s, i) => i === 1 ? {...s, scene: 'CURSOR', textStyle: 'NEON_FLICKER', techniques: ['CURSOR_PRESS']} : s)} as typeof c;
  const out = stripForbidden(asked, new Set(['CURSOR', 'NEON_FLICKER', 'VOICE_OVER']), notes);
  assert.equal(out.textStyle, 'ARRIVE'); assert.deepEqual(out.techniques, ['BLOOM']);
  assert.equal(out.shots[1].scene, 'FLY'); assert.equal(out.shots[1].textStyle, null);
  assert.match(notes[0], /CURSOR/); assert.match(notes[0], /NEON_FLICKER/); assert.match(notes[0], /VOICE_OVER/);
});
test('ranking: at most 12 ids go to the Director; always-on rules never take a place', () => {
  const ids = ['MUSIC_SNAP', 'LOUDNESS', 'READING_HOLDS', ...TECHNIQUE_IDS.filter(id => !['MUSIC_SNAP', 'LOUDNESS', 'READING_HOLDS'].includes(id)).slice(0, 30)];
  const r = rankRequested(ids, 'I want a dolly zoom', 12);
  assert.equal(r.sent.length, 12); assert.ok(!r.sent.includes('MUSIC_SNAP')); assert.equal(r.sent.length + r.held.length, new Set(ids).size);
  assert.equal(rankRequested([...ids, 'DOLLY_ZOOM'], 'I want a dolly zoom', 12).sent[0], 'DOLLY_ZOOM', "the owner's own words rank first");
});

// ── 3/4. Music follows the brief; sound rules ────────────────────────────────────────────────────────────────────
test('music: an upload whose mood does not fit loses to a pack track that fits; the owner\'s music words come first', () => {
  const wanted = ['epic', 'motivational-tech'], table: Array<[string, RegExp]> = [['epic', /\b(epic|cinematic)/i], ['calm-corporate', /\b(calm|piano)/i]];
  const uploadMood = moodOfWords('calm piano lullaby', wanted, table);
  assert.equal(uploadMood, null);
  const upload = musicScore({moodFit: moodFit(uploadMood, wanted), listen: 0.9, titleFit: 1, upload: true}), pack = musicScore({moodFit: moodFit('epic', wanted), listen: 0.6, titleFit: 1, upload: false});
  assert.ok(pack > upload, `pack ${pack} > upload ${upload}`);
  assert.ok(musicScore({moodFit: 1, listen: 0.6, titleFit: 1, upload: true}) > pack, 'a fitting upload still gets its bonus');
  assert.equal(ownerMusicWords('Music: real epic motivational cinematic music (no synth beeps or sirens). Never say live.'), 'epic motivational cinematic');
  assert.equal(titleFit([10, 50], 120, 30, 33), 1); assert.equal(titleFit([10], 120, 30, 33), 0);
});
test('sound: hits are never light, a file never plays twice in a row, at most twice per film; ticks are single short ticks', () => {
  assert.equal(weightOf(0.21), 'light'); assert.equal(weightOf(0.85), 'medium'); assert.equal(weightOf(2.9), 'heavy');
  const samples = {IMPACT: [{key: 'wood', seconds: 0.21}, {key: 'epic', seconds: 2.94}], WHOOSH: [{key: 'w1', seconds: 1.2}, {key: 'w2', seconds: 0.3}]};
  const title = assignSamples([{at: 900, sound: 'IMPACT', hit: true}], samples, 0);
  assert.equal(title[0].sample?.key, 'epic', 'the title impact is a heavy cinematic impact, never the wood hit');
  const run = assignSamples([0, 60, 120, 180, 240].map(at => ({at, sound: 'WHOOSH'})), samples, 0).map(q => q.sample?.key ?? null);
  for (let i = 1; i < run.length; i++) if (run[i]) assert.notEqual(run[i], run[i - 1]);
  assert.ok(run.filter(k => k === 'w1').length <= 2 && run.filter(k => k === 'w2').length <= 2); assert.equal(run[4], null, 'no repeat beyond two uses');
  assert.equal(sampleAllowed('tick', {seconds: 2.16, title: 'Fast wall clock ticking'}), false);
  assert.equal(sampleAllowed('tick', {seconds: 0.48, title: 'Clock ticker single'}), true);
});

// ── 5/6. Reading time, paper safety, fine print ──────────────────────────────────────────────────────────────────
test('reading time and finance copy safety', () => {
  assert.equal(readingSeconds('Write your rules.'), 1.8); assert.equal(readingSeconds('Prove them on years of real data'), 0.3 * 7 + 0.8);
  assert.deepEqual(paperSafe('Go live today'), {text: 'Go today', changed: true});
  assert.deepEqual(paperSafe('Live.'), {text: null, changed: true});
  assert.equal(paperSafe('Guaranteed results with real money').text, null, 'one word left is not a line');
  assert.deepEqual(paperSafe('And let it run.'), {text: 'And let it run.', changed: false});
  const notes: string[] = [], c = auto().concept, out = paperCopy({...c, tagline: 'Trade live and win, risk-free', shots: c.shots.map((s, i) => i === 1 ? {...s, caption: 'Run it live'} : s)}, notes);
  assert.equal(out.tagline, 'Trade and win'); assert.equal(out.shots[1].caption, 'Run it'); assert.ok(/never called live/.test(notes[0]));
  const a = assemble({purpose: 'TRAILER', fps: 30, tune: DEFAULT_TUNE, scenes: [], arch: null, beats: [], transition: 'FADE', title: 'ALGONNEY', tagline: null, intro: null, cta: 'Build your edge today.', destination: null, finePrint: FINE_PRINT});
  const cta = a.items.find(x => x.kind === 'CARD' && x.style === 'CTA') as Extract<FilmItem, {kind: 'CARD'}>;
  assert.equal(cta.disclosure, FINE_PRINT, 'the fine print sits on the last card');
});

// ── 7. The built-in self-check ───────────────────────────────────────────────────────────────────────────────────
test('self-check: a pointer while the cursor is forbidden, a short caption and a loud peak are FAILs; a clean film passes', () => {
  const style = {transition: 'FADE', textStyle: 'ARRIVE'} as unknown as FilmProps['style'];
  const shot = (over: Record<string, unknown>) => ({kind: 'SHOT', id: 's1', photoId: 'p1', from: 0, frames: 120, move: 'PUSH_3D', camera: 'PUSH_3D', caption: 'Write your rules.', view: {x: 0.1, y: 0.1, w: 0.5, h: 0.5}, pops: [{x: 0.15, y: 0.15, w: 0.3, h: 0.2, kind: 'CARD', label: null}], tin: 'CUT', ...over});
  const props = (items: unknown[]) => ({fps: 30, frames: 1000, items, style, tune: {}, beats: []} as unknown as FilmProps);
  const base = {seconds: 33, order: [], photoIds: ['p1'], minSeconds: 28, maxSeconds: 38, forbidden: new Set(['CURSOR']), used: [], pictures: new Map([['p1', {labels: [], losses: [], minW: 0.3}]]), destination: null, title: 'ALGONNEY', cta: 'Build your edge today.',
    music: {mood: 'epic', wanted: ['epic'], titleHitMs: 3, upload: false}, sounds: [], loudness: {integratedLufs: -14.1, truePeakDbtp: -1.7}};
  const ok = selfCheck({...base, props: props([shot({}), {kind: 'CARD', id: 'title', style: 'TITLE', text: 'ALGONNEY', sub: null, from: 120, frames: 60}])});
  assert.equal(ok.fail, 0, JSON.stringify(ok.items.filter(q => q.status === 'FAIL')));
  const bad = selfCheck({...base, props: props([shot({pointer: true, cursor: 0, frames: 40})]), loudness: {integratedLufs: -14, truePeakDbtp: -1.2}});
  const failed = new Set(bad.items.filter(q => q.status === 'FAIL').map(q => q.id));
  for (const id of ['POINTER', 'READING', 'LOUDNESS']) assert.ok(failed.has(id), id);
  assert.equal(bad.items.find(q => q.id === 'POINTER')!.severity, 'MAJOR');
  assert.equal(readingDeficits(props([shot({frames: 40})]))[0].text, 'Write your rules.');
  const wide = selfCheck({...base, props: props([shot({view: {x: 0, y: 0, w: 0.95, h: 0.9}, pops: [{x: 0.1, y: 0.1, w: 0.2, h: 0.2, kind: 'CARD', label: null}]})])});
  assert.equal(wide.items.find(q => q.id === 'ZOOM')!.status, 'FAIL', 'a hero at 21 % of the frame is too small to read');
});

// Live run 2026-10-15: review patches put numbers on the picture next to theirs — the grounding repair moves them back.
test('grounding: a scene whose numbers are on another picture moves to that picture; the self-check flags unseen required content', async () => {
  const {groundShots} = await import('../apps/server/photo-film-plan.js');
  const c = auto().concept, notes: string[] = [];
  const wrong = {...c, shots: c.shots.map(s => s.scene === 'NUMBER' ? {...s, photo: 3, highlights: s.highlights.map(h => ({...h, element: 9}))} : s)};
  const fixed = groundShots(wrong, new Map(reads.map(q => [q.photo, q])), () => pictures[0].elements, notes);
  const num = fixed.shots.find(s => s.scene === 'NUMBER')!;
  assert.equal(num.photo, 2); assert.equal(num.highlights[0].element, 2); assert.match(notes[0], /\+108\.1% is on picture 2, not 3/);
  assert.equal(groundShots(c, new Map(reads.map(q => [q.photo, q])), () => pictures[0].elements, []).shots.find(s => s.scene === 'NUMBER')!.photo, 2, 'a grounded scene is left alone');
  const style = {transition: 'FADE', textStyle: 'ARRIVE'} as unknown as FilmProps['style'];
  const p = {fps: 30, frames: 300, items: [{kind: 'SHOT', id: 's1', photoId: 'p1', from: 0, frames: 120, move: 'PUSH_3D', camera: 'PUSH_3D', caption: null, view: {x: 0.1, y: 0.1, w: 0.5, h: 0.5}, pops: [], tin: 'CUT'}], style, tune: {}, beats: []} as unknown as FilmProps;
  const check = selfCheck({props: p, seconds: 10, order: [1, 2], photoIds: ['p1', 'p2'], minSeconds: null, maxSeconds: null, forbidden: new Set(), used: [], pictures: new Map(), destination: null, title: null, cta: null, music: null, sounds: [], loudness: null, missing: ['+$769.66 and the equity curve']});
  assert.equal(check.items.find(q => q.id === 'REQUIRED')!.status, 'FAIL');
  const order = check.items.find(q => q.id === 'ORDER')!; assert.equal(order.status, 'FAIL'); assert.equal(order.severity, 'MAJOR'); assert.match(order.detail, /picture 2 never shown/);
});
test('self-check order: a picture shown as a widget or number counts as shown', () => {
  const style = {transition: 'FADE', textStyle: 'ARRIVE'} as unknown as FilmProps['style'];
  const p = {fps: 30, frames: 300, style, tune: {}, beats: [], items: [
    {kind: 'SHOT', id: 's1', photoId: 'p2', from: 0, frames: 120, move: 'PUSH_3D', camera: 'PUSH_3D', caption: null, view: {x: 0.1, y: 0.1, w: 0.5, h: 0.5}, pops: [], tin: 'CUT'},
    {kind: 'WIDGET', id: 's2', photoId: 'p1', from: 120, frames: 90, widget: 'RULE_PILLS', box: {x: 0, y: 0, w: 1, h: 1}, data: {rules: [['A', 'B']]}, caption: null}]} as unknown as FilmProps;
  const check = selfCheck({props: p, seconds: 10, order: [2, 1], photoIds: ['p1', 'p2'], minSeconds: null, maxSeconds: null, forbidden: new Set(), used: [], pictures: new Map(), destination: null, title: null, cta: null, music: null, sounds: [], loudness: null});
  assert.equal(check.items.find(q => q.id === 'ORDER')!.status, 'PASS');
});
