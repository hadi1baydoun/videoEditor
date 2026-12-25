import {z} from 'zod';

/**
 * Every Director answer (plan, patch, review,
 * ranking, analysis…) is read leniently against the JSON form its Zod schema describes: arrays are cut to their caps,
 * strings to their limits (on a word boundary), unknown fields and ids are dropped, near-miss ids are mapped to the closest
 * catalogue id and missing fields get safe defaults. Every change is written down as a plain note ("techniques: 22 items;
 * the limit is 16 — trimmed"). The strict schema still runs afterwards; whatever is still wrong is listed as issues (path +
 * message) for one exact repair ask.
 */
type Json = {type?: string | string[]; anyOf?: Json[]; oneOf?: Json[]; enum?: unknown[]; const?: unknown; properties?: Record<string, Json>; required?: string[]; additionalProperties?: boolean | Json;
  items?: Json; maxItems?: number; minItems?: number; maxLength?: number; minLength?: number; minimum?: number; maximum?: number; exclusiveMinimum?: number; exclusiveMaximum?: number; pattern?: string; $ref?: string; $defs?: Record<string, Json>; definitions?: Record<string, Json>};

/** The JSON object inside a model's answer: plain JSON, a ```json fence, or the first {…} block in prose. */
export function extractJson(text: string): unknown {
  const t = text.trim();
  try {return JSON.parse(t);} catch {/* not plain JSON */}
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (fence) {try {return JSON.parse(fence[1]);} catch {/* next */}}
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) {try {return JSON.parse(t.slice(a, b + 1));} catch {/* not JSON */}}
  return undefined;
}

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const label = (path: string) => path.replace(/^variants\[\d+\]\.?/, '') || 'the answer';
const key = (s: string) => s.toUpperCase().replace(/[\s-]+/g, '_').replace(/[^A-Z0-9_]/g, '');
/** Edit distance (small strings only). */
function distance(a: string, b: string) {
  const d = Array.from({length: a.length + 1}, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
/** The catalogue id a near-miss id means ("PUSH IN 3D" → PUSH_3D, "Dolly-In" → DOLLY_IN), or null when none is close. */
export function closestId(value: string, ids: readonly string[]): string | null {
  if (ids.includes(value)) return value;
  const k = key(value); if (!k) return null;
  const exact = ids.find(id => key(id) === k); if (exact) return exact;
  const pre = ids.filter(id => key(id).startsWith(k) || k.startsWith(key(id))).sort((m, n) => Math.abs(m.length - k.length) - Math.abs(n.length - k.length))[0]; if (pre && Math.min(pre.length, k.length) >= 3) return pre;
  const best = ids.map(id => ({id, d: distance(key(id), k)})).sort((m, n) => m.d - n.d)[0];
  return best && best.d <= Math.max(1, Math.floor(k.length / 4)) ? best.id : null;
}
/** A string cut to its limit on a word boundary (never mid-word when a space is near). */
export function cutWords(text: string, max: number) {
  if (text.length <= max) return text;
  const head = text.slice(0, max), space = head.lastIndexOf(' ');
  return (space >= max * 0.6 ? head.slice(0, space) : head).replace(/[\s,;:–—-]+$/, '');
}

class Reader {
  notes: string[] = [];
  constructor(private root: Json) {}
  private resolve(s: Json): Json {let x = s; for (let i = 0; i < 8 && x.$ref; i++) {const name = x.$ref.split('/').at(-1)!; x = this.root.$defs?.[name] ?? this.root.definitions?.[name] ?? {};} return x;}
  private typeOf(s: Json) {return Array.isArray(s.type) ? s.type.find(t => t !== 'null') : s.type;}
  /** The value a missing field gets. */
  fallback(s0: Json, path: string): unknown {
    const s = this.resolve(s0), branches = s.anyOf ?? s.oneOf;
    if (branches) {if (branches.some(b => this.resolve(b).type === 'null')) return null; return this.fallback(branches[0], path);}
    if (s.enum) return s.enum[0];
    if (s.const !== undefined) return s.const;
    switch (this.typeOf(s)) {
      case 'object': return this.read({}, s, path, true);
      case 'array': return [];
      case 'string': return s.pattern && /0-9a-fA-F\]\{6\}/.test(s.pattern) ? '#36e0ff' : '';
      case 'integer': case 'number': return s.minimum ?? (s.exclusiveMinimum != null ? s.exclusiveMinimum + 1 : 0);
      case 'boolean': return false;
      default: return null;
    }
  }
  read(v: unknown, s0: Json, path: string, quiet = false): unknown {
    const s = this.resolve(s0), branches = s.anyOf ?? s.oneOf;
    if (branches) {
      const nullable = branches.some(b => this.resolve(b).type === 'null'), rest = branches.filter(b => this.resolve(b).type !== 'null');
      if (v === null || v === undefined) return nullable ? null : this.fallback(rest[0] ?? {}, path);
      // The branch whose type matches the value, else the first one.
      const kind = Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v === 'object' ? 'object' : typeof v === 'number' ? 'number' : typeof v;
      const pick = rest.find(b => {const t = this.typeOf(this.resolve(b)); return t === kind || (kind === 'number' && t === 'integer');}) ?? rest[0];
      return pick ? this.read(v, pick, path, quiet) : null;
    }
    if (s.enum) {
      const ids = s.enum.filter((x): x is string => typeof x === 'string');
      if (typeof v === 'string' && ids.includes(v)) return v;
      const mapped = typeof v === 'string' ? closestId(v, ids) : null;
      if (mapped) {this.notes.push(`${label(path)}: "${String(v).slice(0, 30)}" is not a catalogue id — read as ${mapped}`); return mapped;}
      if (v !== undefined && v !== null && !quiet) this.notes.push(`${label(path)}: unknown id "${String(v).slice(0, 30)}" — ${String(s.enum[0])} used`);
      return s.enum[0];
    }
    switch (this.typeOf(s)) {
      case 'object': {
        const src = plain(v) ? v : {}, out: Record<string, unknown> = {}, props = s.properties ?? {};
        if (v !== undefined && !plain(v) && !quiet) this.notes.push(`${label(path)}: not an object — rebuilt from defaults`);
        for (const [k, ps] of Object.entries(props)) {
          const here = path ? `${path}.${k}` : k;
          if (k in src && src[k] !== undefined) out[k] = this.read(src[k], ps, here);
          else {out[k] = this.fallback(ps, here); if ((s.required ?? []).includes(k) && out[k] !== null && !quiet && !Array.isArray(out[k])) this.notes.push(`${label(here)}: missing — filled with a default`);}
        }
        const extra = Object.keys(src).filter(k => !(k in props));
        if (extra.length && s.additionalProperties === false) {if (!quiet) this.notes.push(`${label(path)}: dropped unknown field${extra.length > 1 ? 's' : ''} ${extra.slice(0, 4).join(', ')}`);}
        else for (const k of extra) out[k] = src[k];
        return out;
      }
      case 'array': {
        if (!Array.isArray(v)) {if (v !== undefined && v !== null && !quiet) this.notes.push(`${label(path)}: not a list — read as an empty list`); return [];}
        const item = this.resolve(s.items ?? {}), ids = item.enum?.filter((x): x is string => typeof x === 'string');
        let list: unknown[];
        if (ids) {
          const mapped = v.map(x => typeof x === 'string' ? closestId(x, ids) : null), bad = v.filter((_, i) => !mapped[i]);
          if (bad.length) this.notes.push(`${label(path)}: dropped unknown id${bad.length > 1 ? 's' : ''} ${bad.slice(0, 4).map(x => String(x).slice(0, 24)).join(', ')}`);
          list = [...new Set(mapped.filter((x): x is string => !!x))];
        } else if (this.typeOf(item) === 'object') {
          const objects = v.filter(plain); if (objects.length < v.length) this.notes.push(`${label(path)}: dropped ${v.length - objects.length} entr${v.length - objects.length > 1 ? 'ies' : 'y'} that were not objects`);
          list = objects.map((x, i) => this.read(x, item, `${path}[${i}]`));
        } else list = v.map((x, i) => this.read(x, item, `${path}[${i}]`));
        if (s.maxItems != null && list.length > s.maxItems) {this.notes.push(`${label(path)}: ${list.length} items; the limit is ${s.maxItems} — trimmed`); list = list.slice(0, s.maxItems);}
        return list;
      }
      case 'string': {
        if (v === undefined || v === null) return this.fallback(s, path);
        let t = typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : Array.isArray(v) ? v.filter(x => typeof x === 'string').join(' ') : '';
        t = t.trim();
        if (s.maxLength != null && t.length > s.maxLength) {const before = t.length; t = cutWords(t, s.maxLength); this.notes.push(`${label(path)}: ${before} characters; the limit is ${s.maxLength} — cut to "${t.slice(0, 40)}${t.length > 40 ? '…' : ''}"`);}
        if (s.pattern && !new RegExp(s.pattern).test(t)) {
          const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(t);
          if (hex && /0-9a-fA-F\]\{6\}/.test(s.pattern)) t = `#${hex[1].length === 3 ? [...hex[1]].map(c => c + c).join('') : hex[1]}`;
          else {const d = this.fallback({...s, pattern: s.pattern}, path); if (typeof d === 'string' && new RegExp(s.pattern).test(d)) {this.notes.push(`${label(path)}: "${t.slice(0, 20)}" has the wrong form — ${d} used`); t = d;}}
        }
        return t;
      }
      case 'integer': case 'number': {
        let n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/[^\d.eE+-]/g, '')) : NaN;
        if (!Number.isFinite(n)) {n = Number(this.fallback(s, path)); if (v !== undefined && v !== null && !quiet) this.notes.push(`${label(path)}: not a number — ${n} used`);}
        if (this.typeOf(s) === 'integer') n = Math.round(n);
        const lo = s.minimum ?? (s.exclusiveMinimum != null ? s.exclusiveMinimum + (this.typeOf(s) === 'integer' ? 1 : 1e-6) : -Infinity), hi = s.maximum ?? (s.exclusiveMaximum != null ? s.exclusiveMaximum - (this.typeOf(s) === 'integer' ? 1 : 1e-6) : Infinity);
        if (n < lo || n > hi) {const c = Math.min(hi, Math.max(lo, n)); this.notes.push(`${label(path)}: ${n} is outside ${lo}-${hi} — ${c} used`); n = c;}
        return n;
      }
      case 'boolean': return v === true || v === 'true' || v === 1;
      case 'null': return null;
      default: return v;
    }
  }
}

/** Zod issues as short plain lines (path: message), at most `n`. */
export const issueLines = (error: z.ZodError, n = 5) => error.issues.slice(0, n).map(i => `${label(i.path.map((p, k) => typeof p === 'number' ? `[${p}]` : `${k ? '.' : ''}${String(p)}`).join('')) || 'the answer'}: ${i.message}`);

/**
 * Reads a model answer against a schema: strict first; else the lenient repair of its JSON (with notes); else the issues of
 * the repaired form (for one exact repair ask). `data` is null only when nothing usable could be read.
 */
/** Every enum string value a JSON form lists (catalogue ids, kinds, actions…). */
function enumValues(form: Json): string[] {
  const out = new Set<string>(), seen = new Set<Json>();
  const walk = (s: unknown) => {if (!s || typeof s !== 'object' || seen.has(s as Json)) return; seen.add(s as Json); const j = s as Json;
    for (const v of j.enum ?? []) if (typeof v === 'string') out.add(v); if (typeof j.const === 'string') out.add(j.const);
    for (const v of Object.values(j)) if (v && typeof v === 'object') Array.isArray(v) ? v.forEach(walk) : walk(v);};
  walk(form); return [...out];
}
/**
 * Bare words outside strings are
 * quoted before parsing — mapped to the nearest listed id when one is close — so one missing quote never costs a repair ask.
 * true / false / null and numbers are left alone.
 */
export function quoteBareWords(text: string, ids: readonly string[]): string {
  let out = '', inString = false, escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {out += c; if (escaped) escaped = false; else if (c === '\\') escaped = true; else if (c === '"') inString = false; continue;}
    if (c === '"') {inString = true; out += c; continue;}
    if (/[A-Za-z_]/.test(c)) {
      let j = i; while (j < text.length && /[A-Za-z0-9_\-]/.test(text[j])) j++;
      const word = text.slice(i, j), after = text.slice(j).match(/^\s*(.)/)?.[1] ?? '';
      // A bare word in a value position (followed by , } ] or a newline-ended list) — a key would be followed by ':'.
      if (['true', 'false', 'null'].includes(word) || after === ':') out += after === ':' ? `"${word}"` : word;
      else out += JSON.stringify(closestId(word, ids) ?? word);
      i = j - 1; continue;
    }
    out += c;
  }
  return out;
}
export function lenientParse<T>(schema: z.ZodType<T>, text: string): {data: T | null; strict: boolean; notes: string[]; issues: string[]} {
  const form = z.toJSONSchema(schema, {unrepresentable: 'any'}) as Json;
  let raw = extractJson(text), quoted = false;
  if (raw === undefined) {raw = extractJson(quoteBareWords(text, enumValues(form))); quoted = raw !== undefined;}
  if (raw === undefined) return {data: null, strict: false, notes: [], issues: ['the answer: it was not a JSON object']};
  const first = schema.safeParse(raw);
  if (first.success) return {data: first.data, strict: !quoted, notes: quoted ? ['unquoted words in the answer were quoted'] : [], issues: []};
  const reader = new Reader(form), fixed = reader.read(raw, form, ''), again = schema.safeParse(fixed);
  if (quoted) reader.notes.unshift('unquoted words in the answer were quoted');
  if (again.success) return {data: again.data, strict: false, notes: reader.notes, issues: issueLines(first.error)};
  return {data: null, strict: false, notes: reader.notes, issues: issueLines(again.error)};
}
