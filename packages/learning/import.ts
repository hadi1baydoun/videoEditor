import { AppError } from '../core/contracts.js';
import { hashJson } from '../core/store.js';
import { metricNames, observationInput, type ObservationInput, type Publication } from './contracts.js';

export const canonicalColumns = ['schemaVersion', 'platform', 'postId', 'publicationId', 'exportId', 'exportHash', 'versionId', 'publishedAt', 'windowStart', 'windowEnd', 'observedAt', 'sourceReport', ...metricNames, 'definitions', 'denominators', 'retentionPoints', 'retentionDefinition'];
export function stableHash(value: unknown): string {
  const ordered = (item: unknown): unknown => Array.isArray(item) ? item.map(ordered) : item && typeof item === 'object' ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, ordered(value)])) : item;
  return hashJson(ordered(value));
}
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false, closed = false;
  const pushCell = () => { row.push(cell); cell = ''; closed = false; };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) { if (char === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else { quoted = false; closed = true; } } else cell += char; continue; }
    if (char === '"') { if (cell || closed) throw new AppError('INVALID_CSV', 'A quote appears inside an unquoted CSV field.'); quoted = true; }
    else if (char === ',') pushCell();
    else if (char === '\n' || char === '\r') { if (char === '\r' && text[i + 1] === '\n') i++; pushCell(); if (row.some(value => value !== '')) rows.push(row); row = []; if (rows.length > 501) throw new AppError('IMPORT_TOO_MANY_ROWS', 'Import at most 500 observations at once.'); }
    else { if (closed) throw new AppError('INVALID_CSV', 'Unexpected characters after a quoted CSV field.'); cell += char; }
  }
  if (quoted) throw new AppError('INVALID_CSV', 'A quoted CSV field was not closed.');
  if (cell || row.length || closed) { pushCell(); rows.push(row); }
  return rows;
}
export function parseImport(format: 'CSV' | 'JSON', content: string): ObservationInput[] {
  if (Buffer.byteLength(content) > 900_000) throw new AppError('IMPORT_TOO_LARGE', 'Import files must be smaller than 900 KB.');
  const clean = content.replace(/^\uFEFF/, ''); let rows: unknown;
  try {
    if (format === 'JSON') rows = JSON.parse(clean);
    else {
      const [header, ...values] = parseCsv(clean);
      if (!header || new Set(header).size !== header.length || header.length !== canonicalColumns.length || header.some(value => !canonicalColumns.includes(value))) throw new AppError('INVALID_CSV_HEADER', 'Use the canonical CSV headers, each exactly once. Download a template for the linked publication.');
      rows = values.map((values, index) => {
        if (values.length !== header.length) throw new AppError('INVALID_CSV_ROW', `CSV row ${index + 2} has the wrong number of fields.`);
        const row = Object.fromEntries(header.map((key, column) => [key, values[column]])) as Record<string, unknown>;
        for (const metric of metricNames) { const value = String(row[metric]).trim(); if (value === '' || value === 'null') row[metric] = null; else { if (!/^(?:\d+(?:\.\d+)?)(?:[eE][+-]?\d+)?$/.test(value)) throw new AppError('INVALID_METRIC', `CSV row ${index + 2}: ${metric} must be a nonnegative number or blank.`); row[metric] = Number(value); } }
        for (const key of ['definitions', 'denominators', 'retentionPoints', 'retentionDefinition']) { const value = String(row[key]).trim(); row[key] = value ? JSON.parse(value) : key === 'retentionDefinition' ? null : key === 'retentionPoints' ? [] : {}; }
        return row;
      });
    }
  } catch (error) { if (error instanceof AppError) throw error; throw new AppError('INVALID_IMPORT', 'The import is not valid canonical JSON/CSV. Check quoted JSON fields and delimiters.'); }
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 500) throw new AppError('IMPORT_ROW_LIMIT', 'Supply an array of 1–500 observations.');
  return rows.map((row, index) => { const result = observationInput.safeParse(row); if (!result.success) throw new AppError('INVALID_OBSERVATION', `Observation ${index + 1}: ${result.error.issues[0]?.message ?? 'invalid canonical record'}.`); return result.data; });
}
export function template(publication: Publication, format: 'CSV' | 'JSON') {
  // Null metrics and empty definitions are intentional. A template is not data.
  const value = { schemaVersion: '1.0', platform: publication.platform, postId: publication.postId, publicationId: publication.id, exportId: publication.exportId, exportHash: publication.exportHash, versionId: publication.versionId, publishedAt: publication.publishedAt,
    windowStart: '', windowEnd: '', observedAt: '', sourceReport: '', ...Object.fromEntries(metricNames.map(metric => [metric, null])), definitions: {}, denominators: {}, retentionPoints: [], retentionDefinition: null };
  if (format === 'JSON') return JSON.stringify([value], null, 2);
  const cell = (value: unknown) => { const text = value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value); return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text; };
  return `${canonicalColumns.join(',')}\r\n${canonicalColumns.map(key => cell(value[key as keyof typeof value])).join(',')}\r\n`;
}
