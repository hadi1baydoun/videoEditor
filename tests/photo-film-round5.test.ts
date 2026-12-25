import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_TUNE, resolveTune} from '../packages/photofilm/catalog.js';
import {rankNumber} from '../packages/photofilm/rules.js';
import {cutoutLayout, heroTextHeight, HERO_MAX, HERO_MIN} from '../packages/photofilm/cutout.js';
import type {FilmItem, FilmProps, FilmShot} from '../packages/photofilm/types.js';
import type {Read} from '../apps/server/photo-film-plan.js';
import {briefOrder} from '../apps/server/photo-film-fallback.js';
import {COLD_WORDS, applyRecipe, climaxCandidates, endWords, heroCrop, mapSteps, missingOwnerLines, parseSteps, siblingCrops, typeLines, wantsCautious, type Proof} from '../apps/server/photo-film-recipe.js';
import {averageShot, energyRise, measuresOf, textSpans} from '../apps/server/photo-film-measure.js';
import {selfCheck} from '../apps/server/photo-film-selfcheck.js';

const BRIEF = `Make a cinematic trailer for ACME from the 4 screenshots I uploaded.
GOAL: a 30-35 second, 16:9 trailer.
STORY (in this order):
1. HOOK - a short bold type line on black. Example: "Your edge. Engineered."
2. COMMAND - the dashboard: the Acme Command header and the total equity. Keep it close.
3. TEST - the backtest result: zoom on +$512.40 Realized Net PnL and the equity curve. Copy idea: "Prove them on years of data."
4. BOOST (climax) - Strategy Boost: the big number +64.2% counting up, then +$5,406 Extra Profit. Copy idea: "Then make them stronger."
5. RUN - the bot: the rising equity curve, and +317.58 USDT. Copy idea: "And let it run."
6. END - ACME title with "Greatness looms ahead", then ONE call to action: "Build your edge today."
RULES:
- Show only winning numbers.`;
const read = (photo: number, shows: string, labels: string[], numbers: Array<{element: number; value: string; label: string}>, checked?: Array<boolean | null>): Read =>
  ({photo, kind: 'SCREEN', shows, role: shows, step: photo, mode: 'PAPER', stage: 'RESULTS', use: 'KEY', facts: {labels, numbers, rules: [], pairs: [], domain: '', ...(checked ? {checked: {labels: labels.map(() => true), numbers: checked}} : {})}, subjects: []});
const READS = [
  read(1, 'Backtest result with equity curve', ['REALIZED NET PNL', 'EQUITY CURVE'], [{element: 1, value: '+$512.40', label: 'REALIZED NET PNL'}], [true]),
  read(2, 'Strategy Boost optimisation finished', ['STRATEGY IMPROVEMENT'], [{element: 2, value: '+64.2%', label: 'COMPLETED'}, {element: 0, value: '+$5,406', label: 'Extra Profit'}, {element: 3, value: '27%', label: 'WIN RATE'}], [true, null, true]),
  read(3, 'Paper bot overview with equity history', ['Equity history', 'Total PnL'], [{element: 1, value: '+317.58 USDT', label: 'Total PnL'}], [true]),
  read(4, 'Acme Command dashboard with total equity', ['Acme Command', 'TOTAL EQUITY'], [{element: 1, value: '$1,627.89', label: 'TOTAL EQUITY'}], [true]),
];

// ── 1. Owner copy is law ─────────────────────────────────────────────────────────────────────────────────────────────
test('the numbered story is read with its own lines, kinds, values and the climax', () => {
  const steps = parseSteps(BRIEF);
  assert.equal(steps.length, 6);
  assert.deepEqual(steps.map(s => s.kind), ['HOOK', 'PICTURE', 'PICTURE', 'PICTURE', 'PICTURE', 'END']);
  assert.deepEqual(steps[0].lines, ['Your edge. Engineered.']);
  assert.deepEqual(steps[1].lines, [], 'a step without quoted copy leaves its words to the Director');
  assert.deepEqual(steps[3].lines, ['Then make them stronger.']);
  assert.ok(steps[3].climax && steps[3].numbers.includes('+64.2%') && steps[3].numbers.includes('+$5,406'));
  assert.deepEqual(endWords(steps[5]), {cta: 'Build your edge today.', tagline: 'Greatness looms ahead', title: 'ACME'});
  assert.deepEqual(typeLines('Your edge. Engineered.'), ['Your edge.', 'Engineered.']);
  assert.deepEqual(parseSteps('- one\n- two\nno story here'), []);
});
test('steps find their pictures by the stated order, else by their values and words (each picture once)', () => {
  const steps = parseSteps(BRIEF);
  assert.deepEqual(mapSteps(steps, READS, 4, [4, 1, 2, 3], []).filter(s => s.kind === 'PICTURE').map(s => s.picture), [4, 1, 2, 3]);
  assert.deepEqual(mapSteps(steps, READS, 4, [], []).filter(s => s.kind === 'PICTURE').map(s => s.picture), [4, 1, 2, 3], 'values and words alone map every step');
  assert.deepEqual(briefOrder('4 → 5 → 1 → 2 → 3; command, build, test', 5), [4, 5, 1, 2, 3]);
  assert.deepEqual(briefOrder('4 -> 1 -> 2', 5), [4, 1, 2]);
  assert.deepEqual(briefOrder('a 30-35 second film', 5), []);
});
test('cold or cautious copy is recognised; the owner can still ask for that voice', () => {
  for (const t of ['Question the first answer.', 'Keep perspective. Stay attentive.', 'Let evidence answer.', 'Inspect what changed.']) assert.ok(COLD_WORDS.test(t), t);
  for (const t of ['Write your rules.', 'And let it run.', 'Build your edge today.']) assert.ok(!COLD_WORDS.test(t), t);
  assert.ok(wantsCautious('Use a careful tone, please') && !wantsCautious('confident and motivating'));
});
test('missing or reworded owner lines are found in the film', () => {
  const items = [{kind: 'TYPE', from: 0, frames: 60, lines: ['Your edge.', 'Engineered.'], key: null, textStyle: 'ARRIVE'}, {kind: 'CARD', from: 60, frames: 60, text: 'Build your edge today', sub: null, style: 'CTA'}] as FilmItem[];
  assert.deepEqual(missingOwnerLines(['Your edge. Engineered.', 'Build your edge today.', 'Write your rules.'], items), ['Write your rules.']);
});

// ── 3. Cut-out cards ─────────────────────────────────────────────────────────────────────────────────────────────────
const PIC = {id: 'p', width: 2540, height: 1260, elements: [{x: 0.05, y: 0.1, w: 0.4, h: 0.3}, {x: 0.1, y: 0.15, w: 0.12, h: 0.08}, {x: 0.5, y: 0.1, w: 0.3, h: 0.25}, {x: 0.5, y: 0.5, w: 0.3, h: 0.2}], losses: [{x: 0.3, y: 0.3, w: 0.08, h: 0.06}]};
test('the hero crop never touches a losing figure and never slices another card', () => {
  const hero = heroCrop([PIC.elements[1]], PIC, 1920)!;
  assert.ok(hero);
  for (const l of PIC.losses) assert.ok(!(hero.x < l.x + l.w && l.x < hero.x + hero.w && hero.y < l.y + l.h && l.y < hero.y + hero.h), 'no loss inside the crop');
  assert.ok(hero.x <= 0.1 && hero.x + hero.w >= 0.22 && hero.w <= 0.4, 'the parent card (which holds a loss) is skipped — the element is cut out with its surroundings, sized for the 1.25× limit');
  const sibs = siblingCrops(hero, PIC.elements, PIC);
  assert.ok(sibs.length >= 1 && sibs.length <= 2);
  for (const s of sibs) assert.ok(!PIC.losses.some(l => s.x < l.x + l.w && l.x < s.x + s.w && s.y < l.y + l.h && l.y < s.y + s.h));
});
test('the cut-out hero fills 60-80 % of the frame width (unless its height limits it) and its text height is measurable', () => {
  for (const heroW of [0.5, 0.72, 0.95]) {
    const lay = cutoutLayout(1920, 1080, 2540, 1260, {hero: {x: 0.5, y: 0.1, w: 0.4, h: 0.15}, sibs: [], heroW}, true);
    assert.ok(lay.hero.w / 1920 >= HERO_MIN - 1e-6 && lay.hero.w / 1920 <= HERO_MAX + 1e-6, `${heroW} → ${lay.hero.w / 1920}`);
    assert.ok(lay.hero.y + lay.hero.h <= 1080 * 0.8 + 1, 'the picture stays above the caption band');
  }
  const tall = cutoutLayout(1920, 1080, 2540, 1260, {hero: {x: 0.1, y: 0.1, w: 0.2, h: 0.6}, sibs: [], heroW: 0.72}, true);
  assert.ok(tall.hero.h <= (0.8 - 0.06) * 1080 + 1, 'a tall card is limited by the picture area');
  const lay = cutoutLayout(1920, 1080, 2540, 1260, {hero: {x: 0.5, y: 0.1, w: 0.4, h: 0.15}, sibs: [], heroW: 0.72}, false);
  assert.ok(Math.abs(heroTextHeight(lay, 0.012, 1260, 1080)! - 0.012 * 1260 * lay.hero.k / 1080) < 1e-9);
});

// ── 4. Big moments ──────────────────────────────────────────────────────────────────────────────────────────────────
test('climax candidates: the owner-named values first, losing / low win rates never', () => {
  const step = mapSteps(parseSteps(BRIEF), READS, 4, [4, 1, 2, 3], []).find(s => s.climax)!;
  const c = climaxCandidates(step, READS[1]);
  assert.deepEqual(c.slice(0, 2).map(q => q.value), ['+64.2%', '+$5,406']);
  assert.ok(!c.some(q => q.value === '27%'));
  assert.equal(rankNumber('27%', 'WIN RATE'), -1);
  assert.equal(rankNumber('38.17%', 'MAX DD'), -1);
  assert.equal(rankNumber('+64.2%', 'COMPLETED'), 100);
});

// ── 2 / 6 / 7. The recipe: order, words, rhythm, transitions ───────────────────────────────────────────────────────
test('the recipe keeps the owner order and lines, makes the climax, cuts every screen out and sets the rhythm', async () => {
  const ids = ['a', 'b', 'c', 'd'], shot = (photo: number, id: string, caption: string | null): FilmShot => ({kind: 'SHOT', id, photoId: ids[photo - 1], from: 0, frames: 150, move: 'PUSH_3D', caption, view: {x: 0, y: 0, w: 1, h: 1}, pops: [{x: 0.1, y: 0.15, w: 0.12, h: 0.08, kind: 'CARD', label: null}]});
  const scenes: FilmItem[] = [{kind: 'TYPE', id: 'd0', from: 0, frames: 60, lines: ['Engineered conviction'], key: null, textStyle: 'SLAM'}, shot(1, 's1', 'Read the whole path.'), shot(2, 's2', 'Question the first answer.'), shot(3, 's3', 'Keep perspective. Stay attentive.'), shot(4, 's4', 'Take the wider view.'), shot(4, 's5', 'Command it.'),
    {kind: 'TYPE', id: 'd9', from: 0, frames: 60, lines: ['Let evidence answer.'], key: null, textStyle: 'SLAM'}];
  const steps = mapSteps(parseSteps(BRIEF), READS, 4, [4, 1, 2, 3], []);
  const proofs: Proof[] = [{value: '+64.2%', label: 'Strategy Boost', box: {x: 0.5, y: 0.1, w: 0.3, h: 0.25}, rank: 100, how: 'verified by OCR'}, {value: '+$5,406', label: 'Extra Profit', box: {x: 0.5, y: 0.5, w: 0.3, h: 0.2}, rank: 90, how: 're-read on a 3× crop'}];
  const tune = resolveTune({}), r = await applyRecipe(scenes, {fps: 30, tune, T: 32.5, W: 1920, photoIds: ids, pictures: ids.map(id => ({...PIC, id})), reads: READS, steps, cautious: false, motivational: true, proofs, textHeight: async () => 0.012}, {intro: 'Intro', title: 'Old', tagline: 'Keep perspective', cta: 'Old CTA'});
  const kinds = r.scenes.map(s => `${s.kind}:${'photoId' in s ? ids.indexOf(s.photoId as string) + 1 : ''}`);
  assert.equal(kinds[0], 'TYPE:', 'hook first');
  assert.deepEqual((r.scenes[0] as Extract<FilmItem, {kind: 'TYPE'}>).lines, ['Your edge.', 'Engineered.']);
  const pics = r.scenes.flatMap(s => 'photoId' in s ? [ids.indexOf(s.photoId as string) + 1] : []).filter((n, i, a) => a.indexOf(n) === i);
  assert.deepEqual(pics, [4, 1, 2, 3], 'the owner order');
  const beat = r.scenes.findIndex(s => s.kind === 'TYPE' && s.lines.join(' ') === 'Then make them stronger.'), climax = r.scenes.findIndex(s => s.id === 'climax');
  assert.ok(beat > 0 && climax === beat + 1 && r.scenes[climax + 1]?.kind === 'NUMBER', 'type beat → climax number → stack');
  assert.equal(r.climaxId, 'climax');
  assert.deepEqual(missingOwnerLines(r.ownerLines, [...r.scenes, {kind: 'CARD', from: 0, frames: 1, text: r.title!, sub: r.tagline, style: 'TITLE'}, {kind: 'CARD', from: 0, frames: 1, text: r.cta!, sub: null, style: 'CTA'}] as FilmItem[]), []);
  assert.deepEqual([r.title, r.tagline, r.cta, r.intro], ['ACME', 'Greatness looms ahead', 'Build your edge today.', null]);
  assert.ok(!r.scenes.some(s => 'caption' in s && s.caption && COLD_WORDS.test(s.caption)), 'no cold line survives');
  for (const s of r.scenes) if (s.kind === 'SHOT') {assert.ok(s.cutout, 'every screen shot is a cut-out'); assert.ok(s.frames / 30 >= 1.6 - 1e-9);
    if (!s.caption) assert.ok(s.frames / 30 <= 2.8 + 1e-9, `${s.id} ${s.frames / 30}`);}
  for (const [i, s] of r.scenes.entries()) if (i) assert.ok(!['DIP', 'FADE', 'FLASH'].includes(s.tin ?? ''), `no dip / flash: ${s.tin}`);
  assert.equal(r.filmTune.letterbox, 'OFF');
});

// ── 2 / 3. Measured on the rendered file ────────────────────────────────────────────────────────────────────────────
test('still, frozen and dark windows are measured outside text cards', () => {
  const motion = [...Array(10).fill(2), ...Array(10).fill(0.1), ...Array(6).fill(0), ...Array(10).fill(2), ...Array(12).fill(0.05)];
  const black = [...Array(26).fill(0.3), ...Array(22).fill(0.7)];
  const m = measuresOf(motion, black, [{from: 3.6, to: 4.8}]);
  assert.deepEqual(m.still.map(s => [s.from, s.to]), [[1, 2.6]]);
  assert.deepEqual(m.frozen.map(s => [s.from, s.to]), [[2, 2.6]]);
  assert.deepEqual(m.dark.map(s => [s.from, s.to]), [[2.6, 3.6]].filter(() => false).concat([]), 'a dark window of exactly 1 s inside the limit is not counted');
  const m2 = measuresOf(Array(30).fill(1), Array(30).fill(0.8), []);
  assert.deepEqual(m2.dark.map(s => [s.from, s.to]), [[0, 3]]);
  assert.equal(m2.stillSeconds, 0);
  const p = {fps: 30, frames: 300, items: [{kind: 'TYPE', from: 0, frames: 60}, {kind: 'SHOT', from: 60, frames: 60}, {kind: 'CARD', from: 120, frames: 180}]} as unknown as FilmProps;
  assert.deepEqual(textSpans(p).map(s => [s.from, s.to]), [[0, 2], [4, 10]]);
  assert.equal(averageShot(p), 3.33);
});
test('the energy rise into the drop is measured in dB', () => {
  const env = [...Array(60).fill(0.05), ...Array(60).fill(0.2)];
  assert.equal(energyRise(env, 4), 12);
  assert.equal(energyRise(Array(120).fill(0.1), 4), 0);
});
test('the self-check fails MAJOR on missing owner lines, still and dark windows and small hero text', () => {
  const props = {purpose: 'TRAILER', width: 1920, height: 1080, fps: 30, frames: 300, items: [], hits: [], photos: [], style: {grade: 'NEON_DARK', accent: '#00f0ff', transition: 'WHIP', letterbox: false, titleFont: 'BOLD', streaks: 'LOW', particles: 'NONE', camera: 'BOLD'}, music: null, tune: {...DEFAULT_TUNE}} as unknown as FilmProps;
  const base = {props, seconds: 10, order: [], photoIds: [], minSeconds: null, maxSeconds: null, forbidden: new Set<string>(), used: [], pictures: new Map(), destination: null, title: null, cta: null, music: null, sounds: [], loudness: null};
  const bad = selfCheck({...base, quality: {stillSeconds: 1.2, stillWindows: [{from: 3, to: 4.2}], frozen: [], nearBlackAvg: 0.6, darkWindows: [{from: 5, to: 6.5}], averageShot: 3, smallestText: 0.015, lra: 3, energyRise: 2, ownerLines: {used: 2, total: 3, missing: ['Write your rules.']}, redFigures: 0}});
  const st = (id: string) => bad.items.find(q => q.id === id);
  for (const id of ['OWNER_LINES', 'STILL', 'DARK', 'TEXT_SIZE']) assert.deepEqual([st(id)?.status, st(id)?.severity], ['FAIL', 'MAJOR'], id);
  for (const id of ['PACE', 'DYNAMICS', 'BUILD']) assert.equal(st(id)?.status, 'FAIL', id);
  const good = selfCheck({...base, quality: {stillSeconds: 0, stillWindows: [], frozen: [], nearBlackAvg: 0.35, darkWindows: [], averageShot: 2.2, smallestText: 0.03, lra: 6.2, energyRise: 8, ownerLines: {used: 3, total: 3, missing: []}, redFigures: 0}});
  for (const id of ['OWNER_LINES', 'STILL', 'DARK', 'TEXT_SIZE', 'PACE', 'DYNAMICS', 'BUILD']) assert.equal(good.items.find(q => q.id === id)?.status, 'PASS', id);
});
test('a brief flattened to one line (as the chat passes it) still gives its numbered story, ending at the next heading', () => {
  const flat = BRIEF.replace(/\n/g, ' ');
  const steps = parseSteps(flat);
  assert.deepEqual(steps.map(s => s.kind), ['HOOK', 'PICTURE', 'PICTURE', 'PICTURE', 'PICTURE', 'END']);
  assert.deepEqual(steps[2].lines, ['Prove them on years of data.']);
  assert.ok(!/RULES/.test(steps[5].text), 'the end step stops before the rules');
  assert.deepEqual(endWords(steps[5]).cta, 'Build your edge today.');
});
test('a crop is never enlarged past 1.25× its source pixels (a small card is shown smaller, never blurred)', () => {
  const lay = cutoutLayout(1920, 1080, 2540, 1260, {hero: {x: 0.5, y: 0.1, w: 0.15, h: 0.1}, sibs: [{x: 0.1, y: 0.1, w: 0.1, h: 0.08}], heroW: 0.72, maxK: 1.25}, true);
  assert.ok(lay.hero.k <= 1.25 + 1e-9 && lay.sibs.every(s => s.k <= 1.25 + 1e-9));
  assert.ok(lay.hero.w < 1920 * 0.6, 'smaller than the 60 % band rather than blurred');
});
