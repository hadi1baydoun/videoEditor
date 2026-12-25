import {contentHash} from '../timeline/compile.js';
import {profileInput, type DeliveryProfile, type OfficialCheck, type ProfileInput} from './contracts.js';

export const CHECKED_AT = '2026-09-26';
const yt: OfficialCheck = {sourceUrl: 'https://support.google.com/youtube/answer/1722171?hl=en', checkedAt: CHECKED_AT, scope: 'PUBLIC_GUIDANCE', summary: 'MP4/H.264 and progressive video guidance; frame rate should match recorded content. House 30 fps is the current timeline format, not a platform maximum.'};
const shorts: OfficialCheck = {sourceUrl: 'https://support.google.com/youtube/answer/15424877?hl=en', checkedAt: CHECKED_AT, scope: 'PUBLIC_LIMIT', summary: 'Square or vertical uploads up to three minutes are categorized as Shorts under the documented channel/date conditions. Rights and account eligibility remain unchecked.', maxDurationUs: 180_000_000};
const x: OfficialCheck = {sourceUrl: 'https://help.x.com/en/using-x/x-videos', checkedAt: CHECKED_AT, scope: 'PUBLIC_LIMIT', summary: 'Public non-Premium upload guidance states 140 seconds and 512 MB. No Premium entitlement is assumed.', maxDurationUs: 140_000_000, maxBytes: 512_000_000};
const instagram: OfficialCheck = {sourceUrl: 'https://help.instagram.com/1038071743007909', checkedAt: CHECKED_AT, scope: 'UNAVAILABLE', summary: 'Official page returned HTTP 429 during verification. No current duration, upload-size or account limits are asserted.'};
const tiktok: OfficialCheck = {sourceUrl: 'https://support.tiktok.com/en/using-tiktok/creating-videos/camera-tools', checkedAt: CHECKED_AT, scope: 'UNAVAILABLE', summary: 'Official help retrieval was denied by robots.txt. Ads and paid Series specifications are not substituted for organic uploads.'};
const facebook: OfficialCheck[] = [
  {sourceUrl: 'https://www.facebook.com/help/262748009210134/', checkedAt: CHECKED_AT, scope: 'CONFLICTING_GUIDANCE', summary: 'Official help describes rollout of all videos as reels with any length/orientation; account rollout is unchecked.'},
  {sourceUrl: 'https://www.facebook.com/help/www/2862139500770200', checkedAt: CHECKED_AT, scope: 'CONFLICTING_GUIDANCE', summary: 'A separate official creation page still describes ninety-second reels. No universal account maximum is asserted.'},
];
export function makeProfile(input: ProfileInput, version: number, checks: OfficialCheck[] = []): DeliveryProfile {
  const parsed = profileInput.parse(input); const base = {...parsed, version, defaultsKind: 'HOUSE_DEFAULT' as const, policyStatus: 'UNVERIFIED_PROFILE' as const, uploadReady: false as const, accountStatus: 'NOT_CHECKED' as const, checks};
  return {...base, profileHash: contentHash(base)};
}
export function defaultProfiles(): DeliveryProfile[] {
  const base = {fps: 30 as const, videoCodec: 'h264' as const, audioCodec: 'aac' as const, maxDurationUs: null, maxBytes: null, safeArea: {left: 0.04, right: 0.04, top: 0.1, bottom: 0.15}};
  return [
    makeProfile({...base, id: 'youtube_landscape', label: 'YouTube landscape', width: 1920, height: 1080, safeArea: {left: 0.025, right: 0.025, top: 0.025, bottom: 0.025}}, 1, [yt]),
    makeProfile({...base, id: 'youtube_short', label: 'YouTube Short', width: 1080, height: 1920}, 1, [yt, shorts]),
    makeProfile({...base, id: 'tiktok_portrait', label: 'TikTok portrait', width: 1080, height: 1920}, 1, [tiktok]),
    makeProfile({...base, id: 'instagram_reel', label: 'Instagram Reel', width: 1080, height: 1920}, 1, [instagram]),
    makeProfile({...base, id: 'facebook_reel', label: 'Facebook Reel', width: 1080, height: 1920}, 1, facebook),
    makeProfile({...base, id: 'facebook_feed', label: 'Facebook feed', width: 1080, height: 1350}, 1, facebook),
    makeProfile({...base, id: 'x_feed', label: 'X feed', width: 1920, height: 1080, safeArea: {left: 0.025, right: 0.025, top: 0.025, bottom: 0.025}}, 1, [x]),
    makeProfile({...base, id: 'square_optional', label: 'Square reuse', width: 1080, height: 1080}, 1),
  ];
}
export function profileProblems(profile: DeliveryProfile, durationUs: number, bytes?: number) {
  const problems: string[] = [];
  const maxDuration = Math.min(profile.maxDurationUs ?? Infinity, ...profile.checks.map(c => c.maxDurationUs ?? Infinity));
  const maxBytes = Math.min(profile.maxBytes ?? Infinity, ...profile.checks.map(c => c.maxBytes ?? Infinity));
  if (durationUs > maxDuration) problems.push('DURATION_EXCEEDS_CHECKED_OR_HOUSE_LIMIT');
  if (bytes !== undefined && bytes > maxBytes) problems.push('SIZE_EXCEEDS_CHECKED_OR_HOUSE_LIMIT');
  if (profile.id === 'youtube_short' && profile.width > profile.height) problems.push('SHORT_REQUIRES_SQUARE_OR_VERTICAL');
  return problems;
}
