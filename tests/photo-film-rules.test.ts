import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copiedLabels, destinationOf, rankNumber, sameWords, statesFact} from '../packages/photofilm/rules.js';
import {assemble} from '../packages/photofilm/assemble.js';
import {DEFAULT_TUNE} from '../packages/photofilm/catalog.js';
import type {FilmItem} from '../packages/photofilm/types.js';
import {lintPlan, normalizeConcept} from '../apps/server/photo-film-plan.js';
import {profileOf} from '../apps/server/photo-film-story.js';

// Item 1: the CTA sub-label is a real domain, never a file name.
test('destination: file names are never a web address; a real domain is', () => {
  assert.equal(destinationOf('see 132721.JPG and shot.png'), null);
  assert.equal(destinationOf('visit algonney.com'), 'algonney.com');
  assert.equal(destinationOf('logo from brand.webp, site https://algonney.io/start.'), 'https://algonney.io/start');
  assert.equal(destinationOf('use promo.mov then go to algonney.ai'), 'algonney.ai');
  assert.equal(destinationOf('the picture algonney.trailer'), null, 'an unknown top-level domain is not a web address');
  assert.equal(destinationOf('see algonney.shop', ['algonney.shop']), null, 'an uploaded file name is not a web address');
});

// Item 2: only a line that states a fact needs proof; plain copy is kept, and lint keeps a repeated pattern.
test('captions: facts need proof, copy is kept; lint never deletes a caption', () => {
  for (const fact of ['Up 42% this month', '$1,625 profit', 'Trading live now', 'Real money, real results', 'Guaranteed returns']) assert.equal(statesFact(fact), true, fact);
  for (const copy of ['Test it before you trust it.', 'Build the rule.', 'Your edge, automated']) assert.equal(statesFact(copy), false, copy);
  const c = normalizeConcept({shots: [{photo: 1, scene: 'FLY', caption: 'Build the rule.'}, {photo: 1, scene: 'FLY', caption: 'Prove the edge.'}]});
  const out = lintPlan(c, {arch: null, portrait: false, requested: [], profile: profileOf(undefined)});
  assert.deepEqual(out.concept.shots.map(s => s.caption), ['Build the rule.', 'Prove the edge.']);
  assert.ok(out.notes.some(n => /kept/.test(n)));
});

// Item 4: the hero number is a gain, then money, then a rate; counts of things, losses and zero never are.
test('number ranking: % gain > money > win rate > other % > count; counts, losses and zero are never used', () => {
  assert.equal(rankNumber('+12.4%', 'Total return'), 100);
  assert.equal(rankNumber('1,625.95 USDT', 'Balance'), 90);
  assert.equal(rankNumber('$480', null), 90);
  assert.equal(rankNumber('68%', 'Win rate'), 70);
  assert.equal(rankNumber('35%', 'Allocation'), 50);
  assert.equal(rankNumber('1250', 'Score'), 10);
  for (const [v, l] of [['40', 'Configurations'], ['12', 'Active bots'], ['30', 'days'], ['-3.2%', 'PnL'], ['0', 'Profit'], ['$0.00', 'Balance'], ['(120)', 'Net']] as const) assert.equal(rankNumber(v, l), -1, `${v} ${l}`);
  const pick = ['40', '+8.1%', '$250'].map(v => ({v, r: rankNumber(v, v === '40' ? 'Configurations' : 'Profit')})).sort((a, b) => b.r - a.r)[0];
  assert.equal(pick.v, '+8.1%');
});

// Item 3 guard: short lines equal to a screen label are found (case and punctuation ignored).
test('copied labels: short lines that only repeat a UI label are found', () => {
  assert.deepEqual(copiedLabels(['ENTRY LONG', 'Test it before you trust it.', 'Completed.', null], ['Entry long', 'Completed', 'Trading bots']), ['ENTRY LONG', 'Completed.']);
});

// Item 6: last shot → TITLE → CTA, each exactly once; the button keeps its press but not the CTA's words.
test('ending: title and call to action appear exactly once, last, and the button word never repeats them', () => {
  const shot = (id: string): FilmItem => ({kind: 'SHOT', id, photoId: 'p', from: 0, frames: 60, move: 'PUSH_3D', caption: null, view: {x: 0.1, y: 0.1, w: 0.6, h: 0.6}, pops: []}) as FilmItem;
  const type = (id: string, lines: string[]): FilmItem => ({kind: 'TYPE', id, from: 0, frames: 45, lines, key: null, textStyle: 'SLAM'}) as FilmItem;
  const button = {...shot('button'), scene: 'BUTTON', punch: true, word: 'START NOW'} as FilmItem;
  const out = assemble({purpose: 'TRAILER', fps: 30, tune: DEFAULT_TUNE, arch: null, beats: [], transition: 'FADE', title: 'Algonney', tagline: null, intro: null, cta: 'Start now', destination: 'algonney.com',
    scenes: [type('t1', ['Build the rule.']), shot('s1'), shot('s2'), type('t2', ['Start now']), shot('s3')], button});
  const cards = out.items.filter(i => i.kind === 'CARD') as Array<FilmItem & {style: string; sub: string | null}>;
  assert.deepEqual(cards.map(c => c.style), ['TITLE', 'CTA']);
  assert.equal(out.items.at(-1)!.kind, 'CARD');
  assert.equal((out.items.at(-1) as {style: string}).style, 'CTA');
  assert.equal((out.items.at(-1) as {sub: string}).sub, 'algonney.com');
  const lastShot = out.items.findLastIndex(i => i.kind === 'SHOT' && i.id !== 'button'), title = out.items.findIndex(i => i.kind === 'CARD' && (i as {style: string}).style === 'TITLE');
  assert.ok(lastShot < title, 'the title comes after the last shot');
  assert.ok(!out.items.some(i => i.kind === 'TYPE' && i.lines.join(' ') === 'Start now'), 'a type scene repeating the CTA goes');
  assert.equal((out.items.find(i => i.id === 'button') as {word?: string | null}).word, null);
  assert.equal(sameWords('START NOW', 'Start now.'), true);
});
