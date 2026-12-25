/**
 * Copy and data rules of the film engine, shared by the server and the renderer's assembly.
 * Pure functions: no store, no I/O — each one is unit-tested in tests/photo-film-rules.test.ts.
 */

/** Words compared loosely: lower case, letters and digits only. */
export const norm = (t: string | null | undefined) => (t ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const FILE_EXT = /\.(jpe?g|png|gif|webp|bmp|svg|heic|heif|tiff?|mp4|mov|webm|mkv|avi|mp3|wav|m4a|ogg|pdf|txt|zip|rar|7z|json|js|ts|tsx|csv|docx?|xlsx?|pptx?)$/i;
const GTLD = new Set(['com', 'net', 'org', 'io', 'ai', 'app', 'dev', 'co', 'info', 'biz', 'xyz', 'tech', 'online', 'site', 'store', 'shop', 'pro', 'me', 'tv', 'gg', 'so', 'cloud', 'digital', 'finance', 'money', 'trade', 'trading', 'market', 'exchange', 'capital', 'global', 'world', 'agency', 'studio', 'media', 'news', 'blog', 'page', 'link', 'live', 'life', 'space', 'website', 'software', 'systems', 'solutions', 'network', 'group', 'company', 'inc', 'ltd', 'llc', 'edu', 'gov', 'academy', 'education', 'bot', 'crypto', 'fund', 'investments']);
/**
 * The web address shown under the call to action: a real domain written in the owner's words — never a file name
 * ("132721.JPG", "shot.png"), never an uploaded file's name, and only with a real top-level domain (a 2-letter country
 * code or a known generic one).
 */
export function destinationOf(text: string | null | undefined, fileNames: string[] = []): string | null {
  const files = new Set(fileNames.map(n => n.toLowerCase().trim()));
  for (const m of (text ?? '').matchAll(/\b(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s"'”)]*)?/gi)) {
    const found = m[0].replace(/[.,;:!?]+$/, ''), host = found.replace(/^https?:\/\//i, '').split('/')[0], tld = host.split('.').at(-1)!.toLowerCase();
    if (FILE_EXT.test(host) || FILE_EXT.test(found) || files.has(found.toLowerCase()) || files.has(host.toLowerCase())) continue;
    if (!/[a-z]/i.test(host.split('.')[0])) continue; // "132721.de" is a number, not a name
    if (!(tld.length === 2 || GTLD.has(tld))) continue;
    return found;
  }
  return null;
}

/**
 * On-screen text that is an internal name, never copy ("video-2560x1440-30fps.mp4" was shown as a
 * title): a file name (with or without its extension), an id or hash, a size/fps token, a camera or screenshot name, or the
 * exact name of one of the project's own files. Such text is removed from every title, caption, label and card.
 */
const ID_LIKE = [/\.(jpe?g|png|gif|webp|bmp|svg|heic|heif|tiff?|mp4|mov|webm|mkv|avi|m4v|mp3|wav|m4a|aac|ogg|pdf|txt|json|csv)\b/i, /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
  /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{12,}\b/i, /\b\d{3,5}x\d{3,5}\b/, /\b\d{2,3}\s?fps\b/i, /\b(IMG|VID|DSC|DCIM|PXL|MVIMG|Screenshot|Screen[ _-]?Shot|Capture|Recording|Clip)[ _-]?\d{2,}/i,
  /^[\w]+(?:[-_][\w]+){2,}$/];
export function isInternalName(text: string | null | undefined, fileNames: string[] = []): boolean {
  const t = (text ?? '').trim(); if (!t) return false;
  if (ID_LIKE.some(r => r.test(t))) {
    // A kebab/snake token is a name only with digits or a file-like shape ("video-2560x1440-30fps", "final_cut_v3") — never "step-by-step".
    return !/^[\w]+(?:[-_][\w]+){2,}$/.test(t) || /\d/.test(t) || ID_LIKE.slice(0, -1).some(r => r.test(t));
  }
  const n = norm(t); if (!n) return false;
  return fileNames.some(f => {const base = norm(f.replace(/\.[a-z0-9]{2,5}$/i, '')); return !!base && base.length >= 3 && (n === base || n === norm(f));});
}
/** Removes internal names from a film's composed items (titles, captions, lines, labels, words); other text is kept as is. */
export function scrubInternalText<T>(items: T[], fileNames: string[] = []): T[] {
  const bad = (s: unknown) => typeof s === 'string' && isInternalName(s, fileNames);
  return items.map(item => {
    if (!item || typeof item !== 'object') return item;
    const o = {...(item as Record<string, unknown>)};
    for (const key of ['caption', 'sub', 'label', 'title', 'by', 'tagline', 'pairLabel']) if (bad(o[key])) o[key] = null;
    if (bad(o.text)) o.text = '';
    for (const key of ['lines', 'words', 'swap']) if (Array.isArray(o[key])) o[key] = (o[key] as unknown[]).filter(x => !bad(x));
    if (o.data && typeof o.data === 'object') {const d = {...(o.data as Record<string, unknown>)}; for (const key of ['label', 'pairLabel']) if (bad(d[key])) d[key] = null; o.data = d;}
    if (Array.isArray(o.layers)) o.layers = (o.layers as Array<Record<string, unknown>>).map(l => bad(l?.label) ? {...l, label: null} : l);
    return o as T;
  });
}

/** A line that states a fact (a number, a percentage, money, "live", "real money", a guarantee or a profit) — such a
 * line needs proof on screen; any other line is trailer copy and is kept. */
export const statesFact = (line: string | null | undefined) => /\d|%|[$€£¥₿]|\b(usdt|usd|eur|btc|live|real[- ]money|real funds|guarantee[sd]?|profit(s|able)?)\b/i.test(line ?? '');

const COUNT_WORDS = /\b(config(uration)?s?|tokens?|days?|trades?|items?|steps?|versions?|ids?|orders?|bots?|users?|accounts?|members?|strateg(y|ies)|rules?|signals?|positions?|hours?|minutes?|seconds?|weeks?|months?|years?)\b/i;
/**
 * How strong a number is as a film's proof: a positive % gain 100 > positive money 90 > a win / success rate
 * 70 > another percentage 50 > a plain count 10; -1 (never shown) for negative or zero values and counts of things
 * (configurations, tokens, days, trades, items, steps, versions, ids…).
 */
export function rankNumber(value: string | null | undefined, label?: string | null): number {
  const v = (value ?? '').replace(/\s+/g, ''), l = `${label ?? ''} ${value ?? ''}`.toLowerCase(), n = Number(v.replace(/[^\d.-]/g, ''));
  if (!v || !/\d/.test(v) || !Number.isFinite(n) || n === 0) return -1;
  if (/^[(−–-]|[^\d]-\d|\(\d/.test(v) || n < 0 || /\b(loss|lost|drawdown|down|dd|max dd)\b/.test(l)) return -1;
  // Round 9: a win / success rate under 40 % is not a proof (it reads as losing).
  if (/%/.test(v) && /\b(win|success|accuracy|hit)\b/.test(l) && !/^\+/.test(v) && n < 40) return -1;
  if (COUNT_WORDS.test(l) && !/%|[$€£¥₿]|\b(usdt|usd|eur|btc)\b/i.test(l)) return -1;
  if (/%/.test(v)) return /^\+/.test(v) || /\b(gain|profit|return|roi|growth|pnl|p&l|up|increase|yield)\b/.test(l) ? 100 : /\b(win|success|accuracy|hit)\b/.test(l) ? 70 : 50;
  if (/[$€£¥₿]|\b(usdt|usd|eur|btc|eth)\b/i.test(l)) return 90;
  return 10;
}

/**
 * A value that reads as losing — a negative value ("-12%", "−$340",
 * "(5.2)"), a loss / drawdown / losing label, or a win / success rate under 40 %. A count of things is not a loss.
 */
export function losingFigure(value: string | null | undefined, label?: string | null): boolean {
  const v = (value ?? '').replace(/\s+/g, ''), l = (label ?? '').toLowerCase(), n = Number(v.replace(/[^\d.]/g, ''));
  if (!/\d/.test(v) || !Number.isFinite(n)) return false;
  if (/^[(−–-]|^[$€£¥₿][(−–-]|[^\d.,][−–-]\d|\(\d[\d.,]*\)/.test(v)) return n !== 0;
  if (/\b(loss(es)?|losing|lost|drawdown|draw down|dd|max dd|liquidat\w*|declin\w*)\b/.test(l)) return n !== 0;
  return /%/.test(v) && /\b(win|success|accuracy|hit)\b/.test(l) && !/^\+/.test(v) && n < 40;
}
/** A line of read screen text that shows a losing figure (a negative value, a loss / drawdown label with a number,
 * a win / success rate under 40 %). */
export function losingText(text: string | null | undefined): boolean {
  const t = (text ?? '').replace(/[−–]/g, '-');
  if (/(^|[\s:(])-[$€£¥₿]?\d[\d,]*(\.\d+)?/.test(t) || /[$€£¥₿]\s?-\d/.test(t)) return true;
  if (/\b(loss(es)?|losing|lost|drawdown|draw down|max dd|liquidat\w*)\b[^\n]{0,24}\d/i.test(t)) return true;
  for (const m of t.matchAll(/\b(win|success|hit)\s*(rate|ratio)?[^\d\n]{0,12}(\d{1,3}(?:\.\d+)?)\s?%/gi)) if (Number(m[3]) < 40) return true;
  if (fallingPair(t)) return true;
  return false;
}
/**
 * A pair that FALLS — "27% → 17%", "27 % -> 17 %", "from 27% to 17%", "before 27% after 17%" —
 * reads as a loss, except where lower is better (drawdown, risk, cost, fees, latency, errors, slippage).
 */
export function fallingPair(text: string | null | undefined): boolean {
  const t = (text ?? '').replace(/[−–]/g, '-').replace(/,/g, '');
  if (/\b(drawdown|draw down|max dd|risk|cost|fees?|latency|errors?|slippage|spread|churn|bounce)\b/i.test(t)) return false;
  const num = String.raw`(-?\d+(?:\.\d+)?)\s?%?`;
  for (const re of [new RegExp(`${num}\\s*(?:→|->|➜|⟶|⇒|=>|\\bto\\b)\\s*${num}`, 'gi'), new RegExp(`\\bbefore\\b[^\\d\\n]{0,16}${num}[^\\d\\n]{0,24}\\bafter\\b[^\\d\\n]{0,16}${num}`, 'gi')])
    for (const m of t.matchAll(re)) {const a = Number(m[1]), b = Number(m[2]); if (Number.isFinite(a) && Number.isFinite(b) && b < a) return true;}
  return false;
}

/** Short lines (≤ 3 words) that only repeat a label of the screens (a heading, a button, a tab) instead of trailer copy. */
export function copiedLabels(lines: Array<string | null | undefined>, labels: Iterable<string>): string[] {
  const known = new Set([...labels].map(norm).filter(Boolean));
  return [...new Set(lines.filter((l): l is string => !!l && norm(l).split(' ').length <= 3 && known.has(norm(l))))];
}

/** Two texts say the same words (one contains the other) — e.g. a button word and the call to action. */
export const sameWords = (a: string | null | undefined, b: string | null | undefined) => {const x = norm(a), y = norm(b); return !!x && !!y && (x.includes(y) || y.includes(x));};

/**
 * Words a backtest / paper / simulated result must never carry. `paperSafe` removes them
 * from a line (and the words they bind: "live trading" → "trading", "real-money" → ""), returning the cleaned line and
 * whether anything changed; null when too little is left to read as a line.
 */
export const PAPER_FORBIDDEN = /\b(live(?=\s|$|[.,!?])|real[- ]money|real funds|guaranteed?|guarantees|risk[- ]free)\b/gi;
export function paperSafe(text: string | null | undefined): {text: string | null; changed: boolean} {
  if (!text) return {text: text ?? null, changed: false};
  const cleaned = text.replace(/\b(in|with|on)\s+(real[- ]money|real funds)\b/gi, '').replace(PAPER_FORBIDDEN, '').replace(/\s+([.,!?])/g, '$1').replace(/\s{2,}/g, ' ').replace(/^[\s,.;:–—-]+|[\s,;:–—-]+$/g, '').trim();
  if (cleaned === text.trim()) return {text, changed: false};
  return {text: cleaned.split(/\s+/).filter(w => /\p{L}/u.test(w)).length >= 2 ? cleaned : null, changed: true};
}
/** The fine print a film showing backtest / paper trading results carries on its end card (the owner can switch it off). */
export const FINE_PRINT = 'Backtest and paper results. Not financial advice.';

/**
 * How long a caption or type line must be on screen to be read — at least 1.8 s, and 0.3 s per
 * word plus 0.8 s for longer lines.
 */
export const readingSeconds = (text: string | null | undefined) => {const n = (text ?? '').trim().split(/\s+/).filter(Boolean).length; return n ? Math.max(1.8, n * 0.3 + 0.8) : 0;};
