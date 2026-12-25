import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { YouTubeAnalytics, pacificDayStart, youtubeReadScope } from '../packages/learning/youtube.js';
import type { ObservationInput, Publication } from '../packages/learning/contracts.js';

const code = (expected: string) => (error: unknown) => Boolean(error && typeof error === 'object' && 'code' in error && error.code === expected);
const clientId = '123-testfixture.apps.googleusercontent.com', secretToken = 'TEST_ONLY_ACCESS_TOKEN_NEVER_REAL';
function fixturePublication(): Publication {
  return { id: randomUUID(), projectId: randomUUID(), exportId: randomUUID(), exportHash: 'a'.repeat(64), manifestHash: 'b'.repeat(64), versionId: randomUUID(), profileId: 'youtube_landscape', platform: 'YOUTUBE', postId: 'abcdefghijk', url: 'https://youtube.com/watch?v=abcdefghijk', publishedAt: '2026-09-19T12:00:00Z', titleVariant: 'TEST fixture', thumbnailVariant: null, platformChanges: '', platformMediaChanged: false, contentType: 'TUTORIAL', action: 'LINK_MANUAL_PUBLICATION', evidenceClass: 'TEST_FIXTURE', actorKind: 'TEST', assetId: randomUUID(), durationUs: 60e6, planHash: 'c'.repeat(64), createdAt: '2026-09-20T00:00:00Z', active: true, unlinkedAt: null };
}
const headers = () => ['day', 'views', 'estimatedMinutesWatched', 'averageViewDuration', 'likes', 'comments', 'shares'].map((name, index) => ({ name, columnType: index === 0 ? 'DIMENSION' : 'METRIC', dataType: index === 0 ? 'STRING' : name === 'averageViewDuration' ? 'FLOAT' : 'INTEGER' }));
async function connect(connector: YouTubeAnalytics) {
  const started = await connector.beginConsent({ action: 'CONNECT_READ_ONLY_YOUTUBE' }), url = new URL(started.authorizationUrl);
  const callback = new URL(url.searchParams.get('redirect_uri')!); callback.searchParams.set('state', url.searchParams.get('state')!); callback.searchParams.set('code', 'TEST_AUTHORIZATION_CODE');
  const response = await fetch(callback, { redirect: 'error' }); assert.equal(response.status, 200); return url;
}

test('YouTube desktop consent requests one read-only scope with PKCE and rejects callback state substitution', async () => {
  const publication = fixturePublication(); let tokenBody: URLSearchParams | null = null;
  const connector = new YouTubeAnalytics({ clientId, publication: () => publication, persist: async () => {}, testTransport: (async (url, init) => {
    assert.equal(String(url), 'https://oauth2.googleapis.com/token'); tokenBody = new URLSearchParams(String(init?.body));
    return new Response(JSON.stringify({ access_token: secretToken, token_type: 'Bearer', expires_in: 3600, scope: youtubeReadScope }), { status: 200 });
  }) as typeof fetch });
  try {
    const started = await connector.beginConsent({ action: 'CONNECT_READ_ONLY_YOUTUBE' }), auth = new URL(started.authorizationUrl);
    assert.equal(auth.origin, 'https://accounts.google.com'); assert.equal(auth.searchParams.get('scope'), youtubeReadScope); assert.equal(auth.searchParams.get('code_challenge_method'), 'S256'); assert.equal(auth.searchParams.get('access_type'), 'online');
    assert.equal(started.authorizationUrl.includes('code_verifier'), false);
    const callback = new URL(auth.searchParams.get('redirect_uri')!); assert.equal(callback.hostname, '127.0.0.1'); callback.searchParams.set('state', 'wrong'); callback.searchParams.set('code', 'TEST_AUTHORIZATION_CODE');
    assert.equal((await fetch(callback)).status, 400); assert.equal(tokenBody, null);
    callback.searchParams.set('state', auth.searchParams.get('state')!); assert.equal((await fetch(callback)).status, 200);
    const sent = tokenBody as URLSearchParams | null; assert.ok(sent); const verifier = sent.get('code_verifier')!; assert.ok(verifier.length >= 43); assert.equal(createHash('sha256').update(verifier).digest('base64url'), auth.searchParams.get('code_challenge'));
    assert.equal(connector.status().status, 'CONNECTED'); assert.equal(JSON.stringify(connector.status()).includes(secretToken), false);
    await connector.disconnect({ action: 'DISCONNECT_YOUTUBE' }); assert.equal(connector.status().status, 'NOT_CONNECTED'); assert.equal(connector.status().scheduledRefresh, false);
  } finally { connector.close(); }
});

test('daily reports retain Pacific DST boundaries, missing days and null unsupported metrics', async () => {
  assert.equal((Date.parse(pacificDayStart('2026-03-09')) - Date.parse(pacificDayStart('2026-03-08'))) / 3600_000, 23);
  assert.equal((Date.parse(pacificDayStart('2026-11-02')) - Date.parse(pacificDayStart('2026-11-01'))) / 3600_000, 25);
  const publication = fixturePublication(), persisted: ObservationInput[][] = [], calls: string[] = [];
  const connector = new YouTubeAnalytics({ clientId, clock: () => new Date('2026-09-26T12:00:00Z'), publication: () => publication, persist: async (_, rows) => { persisted.push(rows); return { addedCount: rows.length }; }, testTransport: (async (input, init) => {
    const url = new URL(String(input)); calls.push(url.href);
    if (url.hostname === 'oauth2.googleapis.com') return new Response(JSON.stringify({ access_token: secretToken, token_type: 'Bearer', expires_in: 3600, scope: youtubeReadScope }));
    assert.equal(url.origin, 'https://youtubeanalytics.googleapis.com'); assert.equal(init?.method, 'GET'); assert.equal(url.searchParams.get('ids'), 'channel==MINE'); assert.equal(url.searchParams.get('filters'), `video==${publication.postId}`); assert.equal(url.searchParams.has('access_token'), false);
    return new Response(JSON.stringify({ columnHeaders: headers(), rows: [['2026-09-20', 100, 25, 15, 4, 1, 2]] }));
  }) as typeof fetch });
  try {
    await connect(connector);
    const result = await connector.read(publication.projectId, { publicationId: publication.id, startDate: '2026-09-20', endDate: '2026-09-22', action: 'READ_YOUTUBE_ANALYTICS' });
    assert.equal(result.status, 'PARTIAL_DATA'); assert.equal(result.missingDaysAreZero, false); assert.equal(persisted[0].length, 1);
    const row = persisted[0][0]; assert.equal(row.windowStart, '2026-09-20T07:00:00.000Z'); assert.equal(row.windowEnd, '2026-09-21T07:00:00.000Z'); assert.equal(row.watchTimeSeconds, 1500); assert.equal(row.averageViewDurationSeconds, 15); assert.equal(row.impressions, null); assert.equal(row.ctr, null); assert.deepEqual(row.retentionPoints, []); assert.deepEqual(row.denominators, {});
    assert.equal(calls.length, 2);
    connector.configureSchedule(publication.projectId, { enabled: true, publicationId: publication.id, intervalMinutes: 360, lookbackDays: 7, action: 'SET_READ_ONLY_REFRESH' }); assert.equal(connector.status().scheduledRefresh, true);
    await connector.disconnect({ action: 'DISCONNECT_YOUTUBE' }); assert.equal(connector.status().scheduledRefresh, false);
  } finally { connector.close(); }
});

test('absent reports, revoked scopes, schema drift, rate limits and fixture egress fail without fabricated data or retries', async () => {
  const publication = fixturePublication(); let response: unknown = { columnHeaders: headers() }, responseStatus = 200, reads = 0, persists = 0;
  const connector = new YouTubeAnalytics({ clientId, clock: () => new Date('2026-09-26T12:00:00Z'), publication: () => publication, persist: async () => { persists++; }, testTransport: (async input => {
    if (String(input).startsWith('https://oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: secretToken, token_type: 'Bearer', expires_in: 3600, scope: youtubeReadScope }));
    reads++; return new Response(JSON.stringify(response), { status: responseStatus });
  }) as typeof fetch });
  const request = { publicationId: publication.id, startDate: '2026-09-20', endDate: '2026-09-22', action: 'READ_YOUTUBE_ANALYTICS' };
  try {
    await connect(connector); assert.equal((await connector.read(publication.projectId, request)).status, 'NO_DATA'); assert.equal(persists, 0);
    response = { columnHeaders: headers().map((column, index) => index === 1 ? { ...column, name: 'unknownViews' } : column) };
    await assert.rejects(connector.read(publication.projectId, request), code('YOUTUBE_REPORT_SCHEMA_CHANGED')); assert.equal(persists, 0);
    response = { error: { message: secretToken } }; responseStatus = 429; await assert.rejects(connector.read(publication.projectId, request), code('YOUTUBE_RATE_LIMITED')); assert.equal(reads, 3);
    responseStatus = 401; await assert.rejects(connector.read(publication.projectId, request), code('YOUTUBE_REAUTH_REQUIRED')); assert.equal(connector.status().status, 'REAUTH_REQUIRED'); assert.equal(JSON.stringify(connector.status()).includes(secretToken), false);
    const native = new YouTubeAnalytics({ clientId, publication: () => publication, persist: async () => {} });
    try { await assert.rejects(native.read(publication.projectId, request), code('YOUTUBE_FIXTURE_EGRESS_DENIED')); } finally { native.close(); }
  } finally { connector.close(); }
});
