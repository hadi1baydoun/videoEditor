import { metricNames, type Hypothesis, type MetricDefinition, type MetricName, type Observation, type Publication } from './contracts.js';
import { stableHash } from './import.js';

export const freshnessDays = 14;
export interface ComparableGroup {
  id: string; platform: Publication['platform']; contentType: Publication['contentType']; durationUs: number;
  windowStartAgeSeconds: number; windowDurationSeconds: number; definitionHash: string; publicationCount: number; observationIds: string[];
  metrics: Array<{ name: MetricName; definition: MetricDefinition; reportedCount: number; missingCount: number; unweightedMean: number | null; samples: Array<{ observationId: string; postId: string; value: number | null; denominator: number | null }> }>;
  staleCount: number;
}
export function latestObservations(values: Observation[]) {
  const latest = new Map<string, Observation>();
  for (const item of values) { const prior = latest.get(item.observationKey); if (!prior || Date.parse(item.observedAt) > Date.parse(prior.observedAt)) latest.set(item.observationKey, item); }
  return [...latest.values()].sort((a, b) => b.observedAt.localeCompare(a.observedAt));
}
export function inferenceObservations(values: Observation[]) {
  const latest = latestObservations(values);
  return latest.filter(row => !latest.some(other => other.publicationId === row.publicationId && other.windowStart === row.windowStart && other.windowEnd === row.windowEnd && other.definitionHash !== row.definitionHash && Date.parse(other.observedAt) >= Date.parse(row.observedAt)));
}
export function comparableGroups(publications: Publication[], observations: Observation[], clock: Date): ComparableGroup[] {
  const groups = new Map<string, { publication: Publication; rows: Observation[] }>();
  for (const row of latestObservations(observations)) {
    const publication = publications.find(item => item.id === row.publicationId && item.active); if (!publication) continue;
    const identity = { platform: row.platform, definitionHash: row.definitionHash, contentType: publication.contentType, durationUs: publication.durationUs,
      windowStartAgeSeconds: (Date.parse(row.windowStart) - Date.parse(row.publishedAt)) / 1000, windowDurationSeconds: (Date.parse(row.windowEnd) - Date.parse(row.windowStart)) / 1000 };
    const key = stableHash(identity), group = groups.get(key) ?? { publication, rows: [] }; group.rows.push(row); groups.set(key, group);
  }
  return [...groups.entries()].map(([id, group]) => {
    const row = group.rows[0];
    return { id, platform: row.platform, contentType: group.publication.contentType, durationUs: group.publication.durationUs, definitionHash: row.definitionHash,
      windowStartAgeSeconds: (Date.parse(row.windowStart) - Date.parse(row.publishedAt)) / 1000, windowDurationSeconds: (Date.parse(row.windowEnd) - Date.parse(row.windowStart)) / 1000,
      publicationCount: new Set(group.rows.map(item => item.publicationId)).size, observationIds: group.rows.map(item => item.id),
      staleCount: group.rows.filter(item => clock.getTime() - Date.parse(item.observedAt) > freshnessDays * 86400_000).length,
      metrics: metricNames.filter(name => row.definitions[name]).map(name => {
        const reported = group.rows.filter(item => item[name] !== null);
        return { name, definition: row.definitions[name]!, reportedCount: reported.length, missingCount: group.rows.length - reported.length,
          unweightedMean: reported.length ? reported.reduce((sum, item) => sum + item[name]!, 0) / reported.length : null,
          samples: group.rows.map(item => ({ observationId: item.id, postId: item.postId, value: item[name], denominator: item.denominators[name] ?? null })) };
      }) };
  });
}
export function openingHypotheses(groups: ComparableGroup[], observations: Observation[], clock: Date): Array<Pick<Hypothesis, 'statement' | 'limitation' | 'evidenceIds' | 'sampleSize'> & { key: string }> {
  const results = [], eligible = new Set(inferenceObservations(observations).map(row => row.id));
  for (const group of groups) {
    const rows = group.observationIds.map(id => observations.find(row => row.id === id)!).filter(row => eligible.has(row.id) && clock.getTime() - Date.parse(row.observedAt) <= freshnessDays * 86400_000);
    const evidence = rows.filter(row => row.retentionPoints.some(point => point.positionSeconds > 0 && point.positionSeconds <= group.durationUs / 1e6 * .2 && point.ratio < .5 && point.denominator !== null && point.denominator >= 30));
    if (new Set(evidence.map(row => row.publicationId)).size < 3) continue;
    const evidenceIds = evidence.map(row => row.id).sort();
    results.push({ key: stableHash({ groupId: group.id, evidenceIds, rule: 'opening-hypothesis-v1' }), evidenceIds, sampleSize: new Set(evidence.map(row => row.publicationId)).size,
      statement: 'Could a shorter opening help? Test an alternative opening while preserving the context needed to understand the demonstration.',
      limitation: 'Hypothesis only. These comparable reports contain retention below one half within the first fifth of the video, each with a reported denominator of at least 30. The observations do not identify a cause or prove that the introduction is responsible. Audience selection, publication timing and platform distribution may differ.' });
  }
  return results.slice(0, 5);
}
