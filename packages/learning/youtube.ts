import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { z } from 'zod';
import { AppError } from '../core/contracts.js';
import { metricNames, observationInput, type MetricDefinition, type ObservationInput, type Publication } from './contracts.js';

// Official contracts reviewed 2026-09-26. See README for sources and limits.
export const youtubeReadScope = 'https://www.googleapis.com/auth/yt-analytics.readonly';
const metrics = ['views', 'estimatedMinutesWatched', 'averageViewDuration', 'likes', 'comments', 'shares'] as const;
const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value);
export const youtubeReadRequest = z.object({ publicationId: z.string().uuid(), startDate: daySchema, endDate: daySchema, action: z.literal('READ_YOUTUBE_ANALYTICS') }).strict();
export const youtubeScheduleRequest = z.object({ enabled: z.boolean(), publicationId: z.string().uuid(), intervalMinutes: z.number().int().min(60).max(1440), lookbackDays: z.number().int().min(1).max(90), action: z.literal('SET_READ_ONLY_REFRESH') }).strict();
const tokenResponse = z.object({ access_token: z.string().min(10).max(8192), token_type: z.literal('Bearer'), expires_in: z.number().int().positive().max(86400), scope: z.string().min(1).max(2000), refresh_token: z.string().min(10).max(8192).optional() });
const reportSchema = z.object({ columnHeaders: z.array(z.object({ name: z.string(), columnType: z.enum(['DIMENSION', 'METRIC']), dataType: z.enum(['STRING', 'INTEGER', 'FLOAT']) })).length(7), rows: z.array(z.array(z.union([z.string(), z.number().finite().nonnegative()])).length(7)).max(91).optional() });
const equal = (a: string, b: string) => Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const dateInPacific = (value: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(value);
const nextDay = (day: string, offset = 1) => new Date(Date.parse(`${day}T00:00:00Z`) + offset * 86400_000).toISOString().slice(0, 10);
export function pacificDayStart(day: string): string {
  daySchema.parse(day); const target = Date.parse(`${day}T00:00:00Z`); let guess = target + 8 * 3600_000;
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  for (let pass = 0; pass < 3; pass++) { const parts = Object.fromEntries(formatter.formatToParts(new Date(guess)).map(part => [part.type, part.value])); const local = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second)); guess += target - local; }
  return new Date(guess).toISOString();
}
const source = 'https://developers.google.com/youtube/analytics/metrics';
const definition = (id: string, description: string, unit: MetricDefinition['unit'], denominator: string | null = null): MetricDefinition => ({ id: `youtube.video-day.${id}`, version: 'reviewed-2026-09-26', description, unit, denominator, source });
const definitions = {
  views: definition('views', 'YouTube views in this channel-owned video day report. Report-specific counting is retained; this is not equivalent to another platform’s view.', 'COUNT'),
  watchTimeSeconds: definition('estimatedMinutesWatched', 'YouTube estimated video watch minutes converted to seconds by multiplying the returned value by 60.', 'SECONDS'),
  averageViewDurationSeconds: definition('averageViewDuration', 'YouTube average playback duration in seconds for this video report; looping-clip traffic is excluded by the documented definition.', 'SECONDS', 'Eligible YouTube video playbacks; denominator count is not supplied by this query'),
  likes: definition('likes', 'Positive video ratings reported by YouTube for the requested day.', 'COUNT'),
  comments: definition('comments', 'Video comment events reported by YouTube for the requested day.', 'COUNT'),
  shares: definition('shares', 'YouTube Share-button events for the requested video and day.', 'COUNT'),
};
export interface YouTubeOptions {
  clientId?: string; clientSecret?: string; clock?: () => Date;
  publication: (projectId: string, publicationId: string) => Publication;
  persist: (projectId: string, rows: ObservationInput[]) => Promise<unknown>;
  /** Explicit test protocol transport. Never supplied by an HTTP request. */
  testTransport?: typeof fetch;
}
export interface YouTubeStatus {
  status: 'NOT_CONNECTED' | 'AWAITING_CONSENT' | 'CONNECTED' | 'REAUTH_REQUIRED'; configured: boolean; adapterStatus: 'IMPLEMENTED';
  scopes: string[]; scheduledRefresh: boolean; schedule: { projectId: string; publicationId: string; intervalMinutes: number; lookbackDays: number } | null;
  lastReadAt: string | null; lastError: string | null; tokenStorage: 'MEMORY_ONLY'; detail: string;
}
/** Official read-only adapter. Tokens never enter app JSON, logs, SQLite or disk. */
export class YouTubeAnalytics {
  #token: { access: string; refresh: string | null; expiresAt: number } | null = null;
  #pending: { server: Server; state: string; verifier: string; redirectUri: string; timer: NodeJS.Timeout; epoch: number } | null = null;
  #schedule: YouTubeStatus['schedule'] = null;
  #timer: NodeJS.Timeout | null = null;
  #epoch = 0; #reading = false; #lastReadAt: string | null = null; #lastError: string | null = null; #needsConsent = false;
  constructor(private options: YouTubeOptions) {}
  private clock() { return this.options.clock?.() ?? new Date(); }
  private configured() { return Boolean(this.options.clientId && /^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(this.options.clientId)); }
  status(): YouTubeStatus {
    const expired = Boolean(this.#token && this.#token.expiresAt <= this.clock().getTime() && !this.#token.refresh);
    return { status: this.#pending ? 'AWAITING_CONSENT' : this.#token && !expired ? 'CONNECTED' : this.#needsConsent || expired ? 'REAUTH_REQUIRED' : 'NOT_CONNECTED', configured: this.configured(), adapterStatus: 'IMPLEMENTED', scopes: [youtubeReadScope], scheduledRefresh: this.#timer !== null, schedule: this.#schedule, lastReadAt: this.#lastReadAt, lastError: this.#lastError, tokenStorage: 'MEMORY_ONLY', detail: 'Owner consent is required. Tokens stay in memory; reconnect after app restart. Refresh runs only while this app is open and explicitly enabled.' };
  }
  private stopPending() { if (this.#pending) { clearTimeout(this.#pending.timer); this.#pending.server.close(); this.#pending.server.closeAllConnections(); this.#pending = null; } }
  private stopSchedule() { if (this.#timer) clearInterval(this.#timer); this.#timer = null; this.#schedule = null; }
  close() { this.#epoch++; this.stopPending(); this.stopSchedule(); this.#token = null; }
  private async json(url: string | URL, init: RequestInit, limit = 1_000_000): Promise<{ response: Response; value: unknown }> {
    let response: Response;
    try { response = await (this.options.testTransport ?? fetch)(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20000) }); }
    catch { throw new AppError('YOUTUBE_NETWORK_FAILED', 'The authorized YouTube request did not complete. No retry was started.', 502); }
    const reader = response.body?.getReader(); if (!reader) throw new AppError('YOUTUBE_INVALID_RESPONSE', 'YouTube returned an empty response body.', 502);
    let bytes = 0; const chunks: Uint8Array[] = [];
    try { while (true) { const { done, value } = await reader.read(); if (done) break; bytes += value.length; if (bytes > limit) { await reader.cancel(); throw new AppError('YOUTUBE_RESPONSE_LIMIT', 'The YouTube response exceeded the bounded report size.', 502); } chunks.push(value); } }
    catch (error) { if (error instanceof AppError) throw error; throw new AppError('YOUTUBE_NETWORK_FAILED', 'The YouTube response was interrupted; no data was invented.', 502); }
    let value: unknown; try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new AppError('YOUTUBE_INVALID_RESPONSE', 'YouTube returned an invalid JSON response.', 502); }
    return { response, value };
  }
  private async exchange(body: URLSearchParams, epoch: number) {
    if (this.options.clientSecret) body.set('client_secret', this.options.clientSecret);
    const { response, value } = await this.json('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body }, 64_000);
    if (epoch !== this.#epoch) throw new AppError('YOUTUBE_CONSENT_CANCELLED', 'The connection action was cancelled.', 409);
    if (!response.ok) { this.#token = null; this.#needsConsent = true; this.stopSchedule(); throw new AppError('YOUTUBE_REAUTH_REQUIRED', 'Google denied or expired this authorization. Reconnect with owner consent.', 401); }
    const parsed = tokenResponse.safeParse(value);
    if (!parsed.success || parsed.data.scope.split(/\s+/).filter(Boolean).some(scope => scope !== youtubeReadScope) || !parsed.data.scope.split(/\s+/).includes(youtubeReadScope)) { this.#token = null; this.#needsConsent = true; throw new AppError('YOUTUBE_SCOPE_MISMATCH', 'Google did not confirm the exact read-only analytics scope. No reports will be fetched.', 403); }
    this.#token = { access: parsed.data.access_token, refresh: parsed.data.refresh_token ?? this.#token?.refresh ?? null, expiresAt: this.clock().getTime() + parsed.data.expires_in * 1000 - 30_000 }; this.#needsConsent = false; this.#lastError = null;
  }
  async beginConsent(input: unknown) {
    z.object({ action: z.literal('CONNECT_READ_ONLY_YOUTUBE') }).strict().parse(input);
    if (!this.configured()) throw new AppError('YOUTUBE_CLIENT_NOT_CONFIGURED', 'Configure this app’s Google Desktop OAuth client locally before connecting. Do not enter credentials in chat.', 409);
    this.close(); const epoch = this.#epoch, state = randomBytes(32).toString('base64url'), verifier = randomBytes(48).toString('base64url');
    const server = createServer((req, res) => { void (async () => {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
      const pending = this.#pending;
      if (!pending || req.method !== 'GET' || req.headers.host !== new URL(pending.redirectUri).host) { res.statusCode = 400; res.end('No matching local authorization.'); return; }
      const callback = new URL(req.url ?? '/', pending.redirectUri);
      if (callback.pathname !== '/oauth/callback' || callback.searchParams.getAll('state').length !== 1 || !equal(callback.searchParams.get('state') ?? '', pending.state)) { res.statusCode = 400; res.end('Authorization state did not match. Return to the local app.'); return; }
      // Claim this one-use callback before an asynchronous token exchange.
      clearTimeout(pending.timer); this.#pending = null; server.close();
      if (callback.searchParams.has('error')) { this.#lastError = 'YOUTUBE_CONSENT_DENIED'; res.statusCode = 403; res.end('Consent was not granted. Return to the local app.'); return; }
      const code = callback.searchParams.get('code');
      if (!code || code.length > 4096 || callback.searchParams.getAll('code').length !== 1) { res.statusCode = 400; res.end('Invalid authorization response.'); return; }
      try { await this.exchange(new URLSearchParams({ client_id: this.options.clientId!, code, code_verifier: pending.verifier, redirect_uri: pending.redirectUri, grant_type: 'authorization_code' }), pending.epoch); res.end('Read-only analytics connected. You can return to the local app.'); }
      catch (error) { this.#lastError = error instanceof AppError ? error.code : 'YOUTUBE_AUTHORIZATION_FAILED'; res.statusCode = 400; res.end('Authorization was not completed. Return to the local app for the connection status.'); }
    })().catch(() => { res.statusCode = 500; res.end('Authorization could not complete.'); }); });
    server.requestTimeout = 10000; server.headersTimeout = 10000; server.maxConnections = 8;
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    if (epoch !== this.#epoch) { server.close(); throw new AppError('YOUTUBE_CONSENT_CANCELLED', 'The connection action was cancelled.', 409); }
    const address = server.address(); if (!address || typeof address === 'string') throw new AppError('YOUTUBE_CALLBACK_UNAVAILABLE', 'The loopback callback could not start.', 503);
    const redirectUri = `http://127.0.0.1:${address.port}/oauth/callback`, timer = setTimeout(() => { this.#lastError = 'YOUTUBE_CONSENT_EXPIRED'; this.stopPending(); }, 5 * 60_000); timer.unref();
    this.#pending = { server, state, verifier, redirectUri, timer, epoch };
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth'); url.search = new URLSearchParams({ client_id: this.options.clientId!, redirect_uri: redirectUri, response_type: 'code', scope: youtubeReadScope, state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', access_type: 'online', prompt: 'consent', include_granted_scopes: 'false' }).toString();
    return { authorizationUrl: url.href, expiresAt: new Date(this.clock().getTime() + 5 * 60_000).toISOString(), scopes: [youtubeReadScope], instruction: 'Open this URL in your system browser. Tokens stay inside the local controller.' };
  }
  async disconnect(input: unknown) {
    z.object({ action: z.literal('DISCONNECT_YOUTUBE') }).strict().parse(input); this.close(); this.#needsConsent = false; this.#lastError = null;
    return { disconnected: true, remoteGrantRevoked: false, detail: 'Local tokens and refresh schedule were cleared. Google account access can also be revoked in the owner’s Google account settings.' };
  }
  private async accessToken() {
    if (!this.#token) throw new AppError('YOUTUBE_NOT_CONNECTED', 'Connect read-only YouTube analytics with owner consent first.', 409);
    if (this.#token.expiresAt <= this.clock().getTime()) {
      if (!this.#token.refresh) { this.#token = null; this.#needsConsent = true; this.stopSchedule(); throw new AppError('YOUTUBE_REAUTH_REQUIRED', 'This in-memory authorization expired. Reconnect with owner consent.', 401); }
      await this.exchange(new URLSearchParams({ client_id: this.options.clientId!, grant_type: 'refresh_token', refresh_token: this.#token.refresh }), this.#epoch);
    }
    return this.#token!.access;
  }
  async read(projectId: string, input: unknown) {
    const body = youtubeReadRequest.parse(input);
    if (this.#reading) throw new AppError('YOUTUBE_READ_IN_PROGRESS', 'A read-only report request is already running.', 409);
    const publication = this.options.publication(projectId, body.publicationId);
    if (!publication.active || publication.platform !== 'YOUTUBE' || publication.platformMediaChanged || !/^[A-Za-z0-9_-]{11}$/.test(publication.postId)) throw new AppError('YOUTUBE_PUBLICATION_REQUIRED', 'Choose an unchanged YouTube video linked to its exact approved export.', 409);
    if (!this.options.testTransport && publication.evidenceClass === 'TEST_FIXTURE') throw new AppError('YOUTUBE_FIXTURE_EGRESS_DENIED', 'Test fixture mappings cannot query a real account.', 403);
    const days = (Date.parse(`${body.endDate}T00:00:00Z`) - Date.parse(`${body.startDate}T00:00:00Z`)) / 86400_000;
    if (days < 0 || days > 89 || Date.parse(pacificDayStart(nextDay(body.endDate))) > this.clock().getTime()) throw new AppError('YOUTUBE_REPORT_WINDOW', 'Choose up to 90 completed Pacific-calendar days. Recent unavailable days will remain missing.');
    this.#reading = true; const epoch = this.#epoch;
    try {
      const token = await this.accessToken(), url = new URL('https://youtubeanalytics.googleapis.com/v2/reports');
      url.search = new URLSearchParams({ ids: 'channel==MINE', startDate: body.startDate, endDate: body.endDate, metrics: metrics.join(','), dimensions: 'day', filters: `video==${publication.postId}`, sort: 'day', maxResults: '200' }).toString();
      const { response, value } = await this.json(url, { method: 'GET', headers: { authorization: `Bearer ${token}` } });
      if (epoch !== this.#epoch) throw new AppError('YOUTUBE_CONSENT_CANCELLED', 'Read access was disconnected before this report completed.', 409);
      if (response.status === 401) { this.#token = null; this.#needsConsent = true; this.stopSchedule(); throw new AppError('YOUTUBE_REAUTH_REQUIRED', 'YouTube authorization was revoked or expired. Reconnect to read reports.', 401); }
      if (!response.ok) throw new AppError(response.status === 429 ? 'YOUTUBE_RATE_LIMITED' : response.status === 403 ? 'YOUTUBE_REPORT_FORBIDDEN' : 'YOUTUBE_REPORT_FAILED', 'YouTube did not provide the authorized report. No automatic retry or zero-filled data was created.', response.status === 429 ? 429 : 502);
      const parsed = reportSchema.safeParse(value), expected = ['day', ...metrics];
      if (!parsed.success || parsed.data.columnHeaders.some((column, index) => column.name !== expected[index] || column.columnType !== (index === 0 ? 'DIMENSION' : 'METRIC') || (index === 0 ? column.dataType !== 'STRING' : !['INTEGER', 'FLOAT'].includes(column.dataType)))) throw new AppError('YOUTUBE_REPORT_SCHEMA_CHANGED', 'YouTube changed the report columns or types. Review the adapter before importing.', 502);
      const rows: ObservationInput[] = [], returnedDates: string[] = [], excludedPartialDays: string[] = [];
      for (const item of parsed.data.rows ?? []) {
        const date = daySchema.parse(item[0]);
        if (date < body.startDate || date > body.endDate || returnedDates.includes(date) || item.slice(1).some(value => typeof value !== 'number')) throw new AppError('YOUTUBE_REPORT_INVALID', 'The report contains a duplicate, out-of-window or malformed day.', 502);
        returnedDates.push(date); const windowStart = pacificDayStart(date), windowEnd = pacificDayStart(nextDay(date));
        if (Date.parse(windowStart) < Date.parse(publication.publishedAt)) { excludedPartialDays.push(date); continue; }
        const [views, minutes, average, likes, comments, shares] = item.slice(1) as number[];
        rows.push(observationInput.parse({ schemaVersion: '1.0', platform: 'YOUTUBE', postId: publication.postId, publicationId: publication.id, exportId: publication.exportId, exportHash: publication.exportHash, versionId: publication.versionId, publishedAt: publication.publishedAt,
          windowStart, windowEnd, observedAt: this.clock().toISOString(), sourceReport: 'Official YouTube Analytics v2: channel-owned video, daily Pacific-calendar report', ...Object.fromEntries(metricNames.map(name => [name, null])),
          views, watchTimeSeconds: minutes * 60, averageViewDurationSeconds: average, likes, comments, shares, definitions, denominators: {}, retentionPoints: [], retentionDefinition: null }));
      }
      const imported = rows.length ? await this.options.persist(projectId, rows) : null;
      this.#lastReadAt = this.clock().toISOString(); this.#lastError = null;
      return { status: rows.length ? returnedDates.length < days + 1 || excludedPartialDays.length ? 'PARTIAL_DATA' : 'DATA_IMPORTED' : 'NO_DATA', returnedDates, excludedPartialDays, imported, missingDaysAreZero: false, calendar: 'America/Los_Angeles' };
    } catch (error) { this.#lastError = error instanceof AppError ? error.code : 'YOUTUBE_READ_FAILED'; throw error; }
    finally { this.#reading = false; }
  }
  configureSchedule(projectId: string, input: unknown) {
    const body = youtubeScheduleRequest.parse(input); this.stopSchedule();
    if (!body.enabled) return this.status();
    if (this.status().status !== 'CONNECTED') throw new AppError('YOUTUBE_NOT_CONNECTED', 'Connect read-only analytics before enabling refresh.', 409);
    const publication = this.options.publication(projectId, body.publicationId);
    if (publication.platform !== 'YOUTUBE' || !publication.active) throw new AppError('YOUTUBE_PUBLICATION_REQUIRED', 'Select an active YouTube publication.', 409);
    this.#schedule = { projectId, publicationId: body.publicationId, intervalMinutes: body.intervalMinutes, lookbackDays: body.lookbackDays };
    this.#timer = setInterval(() => {
      if (this.#reading) return;
      const endDate = nextDay(dateInPacific(this.clock()), -1), startDate = nextDay(endDate, 1 - body.lookbackDays);
      void this.read(projectId, { publicationId: body.publicationId, startDate, endDate, action: 'READ_YOUTUBE_ANALYTICS' }).catch(() => { this.stopSchedule(); });
    }, body.intervalMinutes * 60_000); this.#timer.unref(); return this.status();
  }
}
