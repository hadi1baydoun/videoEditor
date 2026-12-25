import {createWriteStream} from 'node:fs';
import {readFile, writeFile} from 'node:fs/promises';
import {extname} from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import type {CallContext, KeyCheck} from './types.js';

/** Small shared helpers for adapters. None of them ever puts a key into a message. */
export class ProviderError extends Error {
  constructor(message: string, readonly status: number | null = null, readonly notCharged = false) {super(message);}
}
/** JSON request; a non-2xx answer becomes a ProviderError with the provider's own message (keys are stripped). */
export async function jsonCall<T = any>(ctx: CallContext, url: string, init: RequestInit & {timeoutMs?: number} = {}): Promise<T> {
  const response = await ctx.http(url, {...init, headers: {accept: 'application/json', ...(init.body && typeof init.body === 'string' ? {'content-type': 'application/json'} : {}), ...(init.headers ?? {})}});
  const text = await response.text();
  let body: any = null; try {body = text ? JSON.parse(text) : null;} catch {body = null;}
  if (!response.ok) throw new ProviderError(scrub(ctx, providerMessage(body) ?? `${response.status} ${response.statusText}`.trim()), response.status);
  return (body ?? {}) as T;
}
/** The provider's own error text from the common error shapes. */
export function providerMessage(body: any): string | null {
  const m = body?.error?.message ?? body?.error?.msg ?? (typeof body?.error === 'string' ? body.error : null) ?? body?.message ?? body?.msg ?? body?.detail?.[0]?.msg ?? (typeof body?.detail === 'string' ? body.detail : null) ?? body?.base_resp?.status_msg ?? null;
  return m ? String(m).slice(0, 300) : null;
}
/** Removes the key (and secret) from any text before it is shown or stored. */
export const scrub = (ctx: CallContext, text: string) => [ctx.key, ctx.secret].filter((k): k is string => !!k && k.length >= 6).reduce((t, k) => t.split(k).join('•••'), text);
/** The usual mapping of an HTTP status to a key-check state. */
export function keyCheckFrom(error: unknown): KeyCheck {
  const status = error instanceof ProviderError ? error.status : null, detail = error instanceof Error ? error.message : 'The provider could not be reached.';
  if (status === 401 || status === 403) return {state: 'INVALID_KEY', detail};
  if (status === 402) return {state: 'NO_CREDIT', detail};
  return {state: 'UNREACHABLE', detail};
}
/** Streams a URL to a file. */
export async function downloadTo(ctx: CallContext, url: string, dest: string, headers: Record<string, string> = {}): Promise<{path: string; mime: string}> {
  const response = await ctx.http(url, {headers, timeoutMs: 600_000});
  if (!response.ok || !response.body) throw new ProviderError(`The result could not be downloaded (${response.status}).`, response.status);
  await pipeline(Readable.fromWeb(response.body as any), createWriteStream(dest));
  return {path: dest, mime: response.headers.get('content-type')?.split(';')[0] ?? mimeOf(dest)};
}
export async function saveBase64(b64: string, dest: string, mime: string) {await writeFile(dest, Buffer.from(b64, 'base64')); return {path: dest, mime};}
/** A local image as a data URL (APIs that take inline first frames). */
export async function dataUrl(path: string) {const ext = extname(path).toLowerCase(), mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'; return `data:${mime};base64,${(await readFile(path)).toString('base64')}`;}
export const mimeOf = (path: string) => ({'.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.wav': 'audio/wav'} as Record<string, string>)[extname(path).toLowerCase()] ?? 'application/octet-stream';
