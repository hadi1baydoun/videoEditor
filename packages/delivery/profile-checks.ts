import {z} from 'zod';
import {AppError} from '../core/contracts.js';
import {Store, now} from '../core/store.js';
import {profileInput, type DeliveryProfile, type DeliveryPreview, type OfficialCheck} from './contracts.js';
import {defaultProfiles, makeProfile} from './profiles.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value, 'Use a real calendar date.');
export const profileCheckInput = z.object({
  expectedProfileHash: z.string().regex(/^[a-f0-9]{64}$/), sourceUrl: z.string().url().max(500), checkedAt: date, reviewBy: date,
  scope: z.enum(['PUBLIC_GUIDANCE', 'PUBLIC_LIMIT', 'UNAVAILABLE', 'CONFLICTING_GUIDANCE']),
  summary: z.string().trim().min(10).max(1500).refine(value => !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value)),
  maxDurationUs: z.number().int().positive().max(86_400_000_000).nullable(), maxBytes: z.number().int().positive().max(1_000_000_000_000).nullable(),
  confirmsPublicSourceReviewed: z.literal(true), action: z.literal('RECORD_PUBLIC_PROFILE_CHECK'),
}).strict().refine(value => value.scope === 'PUBLIC_LIMIT' || value.maxDurationUs === null && value.maxBytes === null, 'Only a checked public limit may contain numerical platform limits.');

const hosts: Record<string, string[]> = {
  youtube: ['support.google.com', 'developers.google.com', 'www.youtube.com', 'youtube.com'],
  tiktok: ['support.tiktok.com', 'www.tiktok.com', 'developers.tiktok.com'],
  instagram: ['help.instagram.com', 'help.meta.com', 'www.facebook.com', 'developers.facebook.com'],
  facebook: ['www.facebook.com', 'facebook.com', 'www.meta.com', 'help.meta.com', 'developers.facebook.com'],
  x: ['help.x.com', 'docs.x.com', 'developer.x.com'],
};
function publicSource(profileId: string, raw: string) {
  const url = new URL(raw), family = profileId.split('_')[0], allowed = hosts[family] ?? Object.values(hosts).flat();
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || !allowed.includes(url.hostname) || [...url.searchParams].some(([key, value]) => key !== 'hl' || !/^[a-z]{2}(?:-[A-Za-z]{2,4})?$/.test(value))) throw new AppError('PROFILE_PUBLIC_SOURCE_REQUIRED', 'Use a public official platform help or developer URL, without account links, credentials, tokens or query parameters other than a language choice.', 400);
  return url.href;
}
export function deliveryProfiles(store: Store): DeliveryProfile[] {
  const profiles = new Map(defaultProfiles().map(profile => [profile.id, profile]));
  if (!store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='delivery_profiles'").get()) return [...profiles.values()];
  for (const row of store.db.prepare('SELECT json FROM delivery_profiles ORDER BY version').all()) {const profile = JSON.parse(String(row.json)) as DeliveryProfile; profiles.set(profile.id, profile);}
  return [...profiles.values()];
}
export function recordProfileCheck(store: Store, profileId: string, value: unknown, timestamp = now()) {
  const input = profileCheckInput.parse(value), checked = Date.parse(`${input.checkedAt}T00:00:00Z`), review = Date.parse(`${input.reviewBy}T00:00:00Z`), today = timestamp.slice(0, 10);
  if (input.checkedAt > today || review < checked || review - checked > 366 * 86400_000 || input.reviewBy < today) throw new AppError('PROFILE_CHECK_DATE', 'Use the actual past or present check date and a review date from today to one year after that check.', 400);
  const sourceUrl = publicSource(profileId, input.sourceUrl);
  return store.db.transaction(() => {
    const previous = deliveryProfiles(store).find(profile => profile.id === profileId);
    if (!previous) throw new AppError('UNKNOWN_PROFILE', 'The requested delivery profile is unavailable.', 404);
    if (previous.profileHash !== input.expectedProfileHash) throw new AppError('STALE_DELIVERY_PROFILE', 'This profile changed. Refresh before recording the source review.', 409);
    const check: OfficialCheck = {sourceUrl, checkedAt: input.checkedAt, reviewBy: input.reviewBy, scope: input.scope, summary: input.summary, recordedAt: timestamp, recordedBy: 'LOCAL_USER', verification: 'USER_RECORDED_PUBLIC_SOURCE', ...(input.maxDurationUs === null ? {} : {maxDurationUs: input.maxDurationUs}), ...(input.maxBytes === null ? {} : {maxBytes: input.maxBytes})};
    // Re-checking one source replaces that source in the current snapshot only.
    // All previous snapshots remain immutable in delivery_profiles.
    const settings = profileInput.parse(Object.fromEntries(Object.keys(profileInput.shape).map(key => [key, previous[key as keyof DeliveryProfile]])));
    const result = makeProfile(settings, previous.version + 1, [...previous.checks.filter(item => new URL(item.sourceUrl).href !== sourceUrl), check]);
    store.db.prepare('INSERT INTO delivery_profiles VALUES(?,?,?,?)').run(result.id, result.version, result.profileHash, JSON.stringify(result));
    store.audit('DELIVERY_PUBLIC_PROFILE_CHECK_RECORDED', {profileId, profileHash: result.profileHash, checkedAt: check.checkedAt, scope: check.scope});
    return result;
  })();
}
/** Current exports cannot silently keep constraints from a superseded profile.
 * Historical packages retain their original immutable profile and proof. */
export function requireCurrentDeliveryProfiles(store: Store, projectId: string, subjects: Array<{id: string; subjectHash: string}>) {
  if (!store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='delivery_previews'").get()) return [];
  const records = store.db.prepare('SELECT json FROM delivery_previews WHERE project_id=?').all(projectId).map(row => JSON.parse(String(row.json)) as DeliveryPreview), profiles = deliveryProfiles(store);
  return subjects.flatMap(subject => {
    const preview = records.find(item => item.technicalSubject?.id === subject.id && item.technicalSubject.subjectHash === subject.subjectHash);
    if (!preview) return [];
    const current = profiles.find(profile => profile.id === preview.profileId);
    if (!current || current.profileHash !== preview.profile.profileHash) throw new AppError('STALE_DELIVERY_PROFILE', 'Profile settings or public-source checks changed. Prepare and review the current delivery profile before creating a new package; previous exports are preserved.', 409);
    return [{profileId: current.id, profileHash: current.profileHash}];
  });
}
