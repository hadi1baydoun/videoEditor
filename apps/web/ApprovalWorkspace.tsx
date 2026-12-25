import MusicCueList from './MusicCueList';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApprovalRecord, ApprovalWorkspaceState } from '../../packages/approvals/contracts.js';
import type { Operation } from '../../packages/timeline/schemas.js';

type Props = {
  projectId: string; selectedVersionId?: string; disabled?: boolean;
  request: <T>(path: string, init?: RequestInit) => Promise<T>;
  onState?: (value: ApprovalSelectionState) => void;
};
export type ApprovalSelectionState = { projectId: string; versionId: string | null; planApproved: boolean; loading: boolean };
const explain = (error: unknown) => error instanceof Error ? error.message : 'The approval request could not be completed.';
const time = (us: number) => `${(us / 1e6).toFixed(2)}s`;
const label = (scope: string) => scope === 'TECHNICAL_FORMAT' ? 'Technical format' : scope === 'PLAN' ? 'Plan' : 'Content';
export function operationReview(operation: Operation): string {
  const name = operation.op.replaceAll('.', ' ').replaceAll('_', ' ');
  const parameters = operation.params;
  if (operation.op === 'source.trim') return `Trim ${operation.params.clipId} to source ${time(operation.params.inUs)}–${time(operation.params.outUs)}.`;
  if (operation.op === 'source.split') return `Split ${operation.params.inputClipId} at ${time(operation.params.atUs)} into ${operation.params.leftClipId} and ${operation.params.rightClipId}.`;
  if (operation.op === 'source.speed') return `Set ${operation.params.clipId} to ${operation.params.rate.num}/${operation.params.rate.den}× speed.`;
  if (operation.op === 'source.hold') return `Hold source frame ${time(operation.params.atUs)} for ${time(operation.params.durationUs)}.`;
  if (operation.op === 'source.concat') return `Play clips in this order: ${operation.params.clipIds.join(' → ')}.`;
  if (operation.op === 'privacy.mask') return `Use privacy policy ${operation.params.policyId}. Its separate approval is required; this plan cannot approve the policy.`;
  if ('content' in parameters) return `${name}: ${parameters.content.kind === 'CREATIVE' ? parameters.content.text : `Factual claim ${parameters.content.claimId} — requires separate verified claim approval`}. Output ${time(parameters.startUs)}–${time(parameters.endUs)}.`;
  if ('afterClipId' in parameters) return `${name} after ${parameters.afterClipId}${'durationUs' in parameters ? ` for ${time(parameters.durationUs)}` : ''}${'direction' in parameters ? `, ${parameters.direction}` : ''}.`;
  if ('startUs' in parameters) return `${name}, output ${time(parameters.startUs)}–${time(parameters.endUs)}. Review exact target and region below.`;
  return name;
}

export default function ApprovalWorkspace({ projectId, selectedVersionId, disabled = false, request, onState }: Props) {
  const [state, setState] = useState<ApprovalWorkspaceState | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reviewedPlan, setReviewedPlan] = useState(false);
  const [reviewedContent, setReviewedContent] = useState(false);
  const [reviewedProfiles, setReviewedProfiles] = useState<string[]>([]);
  const generation = useRef(0), saving = useRef(false);
  const refresh = useCallback(async () => {
    const current = ++generation.current;
    try {
      const result = await request<ApprovalWorkspaceState>(`/api/projects/${encodeURIComponent(projectId)}/approvals`);
      if (generation.current === current) { setState(result); setError(null); }
    } catch (error) { if (generation.current === current) setError(explain(error)); }
    finally { if (generation.current === current) setLoading(false); }
  }, [projectId, request]);
  useEffect(() => {
    setLoading(true); setState(null); setNotice(null); void refresh();
    const timer = window.setInterval(() => { if (!saving.current) void refresh(); }, 5000);
    return () => { generation.current++; window.clearInterval(timer); };
  }, [refresh]);
  const currentState = state?.projectId === projectId ? state : null;
  const version = currentState?.versions.find(item => item.id === selectedVersionId);
  const subjectKey = `${projectId}:${version?.id}:${version?.planHash}:${version?.render?.assetHash}`;
  useEffect(() => { setReviewedPlan(false); setReviewedContent(false); setReviewedProfiles([]); setNotice(null); }, [subjectKey]);
  const latest = Boolean(version && version.id === currentState?.latestVersionId);
  const allowed = Boolean(currentState && version && latest && !currentState.blocker && !disabled && !pending && !error);
  const planApproved = Boolean(version?.approved.PLAN && latest && !currentState?.blocker && !error);
  useEffect(() => { onState?.({ projectId, versionId: version?.id ?? null, planApproved, loading }); }, [onState, projectId, version?.id, planApproved, loading]);
  const approve = async (scope: 'PLAN' | 'CONTENT' | 'TECHNICAL_FORMAT') => {
    if (!allowed || !currentState || !version || saving.current) return;
    const specific = scope === 'PLAN' ? { scope, action: 'APPROVE_EXACT_PLAN' }
      : scope === 'CONTENT' ? { scope, action: 'APPROVE_EXACT_RENDER', assetId: version.render?.assetId, assetHash: version.render?.assetHash }
      : { scope, action: 'APPROVE_REVIEWED_FORMATS', contentApprovalId: version.approved.CONTENT,
        profiles: version.profiles.filter(item => reviewedProfiles.includes(item.id)).map(item => ({ id: item.id, subjectHash: item.subjectHash })) };
    saving.current = true; setPending(scope); setError(null); setNotice(null);
    try {
      const result = await request<ApprovalRecord>(`/api/projects/${encodeURIComponent(projectId)}/approvals`, { method: 'POST', body: JSON.stringify({
        ...specific, versionId: version.id, planHash: version.planHash, expectedLatestVersionId: currentState.latestVersionId,
        expectedRevision: currentState.revision, requestId: crypto.randomUUID(),
      }) });
      setNotice(`${label(result.scope)} approval recorded for version ${version.number} as a ${result.actorKind.toLowerCase()} actor. Paid voice and publishing remain locked.`);
      await refresh();
    } catch (error) { setError(explain(error)); }
    finally { saving.current = false; setPending(null); }
  };

  return <section className="surface review-panel" aria-labelledby="approval-workspace-title">
    <div className="section-heading"><div><p className="eyebrow">EXACT VERSION · EXPLICIT ACTION</p><h2 id="approval-workspace-title">Approvals</h2></div><span className="evidence-badge">{currentState?.actorKind === 'TEST' ? 'Test actors only' : currentState?.blocker?'Owner approval locked':'Owner approval'}</span></div>
    <p className="review-intro">Review the plan, its rendered content and each technical format separately. Restoring or creating a version requires new approvals.</p>
    {loading && <p className="empty-inline">Reading approval records…</p>}
    {error && <p className="capture-form-error" role="alert">{error} Refresh approval records before another action.</p>}
    {notice && <p className="capture-action-status" role="status">{notice}</p>}
    {currentState?.blocker && <p className="review-empty-preview">{currentState.blocker.message}</p>}
    {currentState && !version && <p className="empty-inline">Select a saved version to review its plan and approval history.</p>}
    {version && <>
      <div className="review-version-binding"><strong>Version {version.number}</strong><span>{latest ? 'Latest version' : 'Historical version — approvals cannot advance current work'}</span></div>
      <details><summary>Exact plan and hash</summary><p>{version.title} · {time(version.durationUs)} · {version.segmentCount} source segments · {version.highlightCount} highlights · {version.operations.length} additional operations</p><p className="mono" style={{ overflowWrap: 'anywhere' }}>{version.planHash}</p>
        <ol>{version.segments.map((segment, index) => <li key={index}>Output {time(segment.outputStartUs)}–{time(segment.outputEndUs)}: {segment.sourceName}, {segment.kind === 'HOLD' ? `hold frame at ${time(segment.inUs)}` : `source ${time(segment.inUs)}–${time(segment.outUs)} at ${segment.rate}× speed`}.</li>)}</ol>
        {version.highlights.length > 0 && <ul>{version.highlights.map((item, index) => <li key={index}>Highlight {time(item.startUs)}–{time(item.endUs)}; left {Math.round(item.rect.x * 100)}%, top {Math.round(item.rect.y * 100)}%, width {Math.round(item.rect.w * 100)}%, height {Math.round(item.rect.h * 100)}%; {item.color}.</li>)}</ul>}
        {version.operations.length > 0 && <ol>{version.operations.map(operation => <li key={operation.id}><p dir="auto">{operationReview(operation)}</p><details><summary>Exact operation {operation.id}</summary><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(operation, null, 2)}</pre></details></li>)}</ol>}
        <p>{currentState?.actorKind === "TEST" ? "This fixture plan is silent. It includes no voice, music or publishing permission." : "Review the exact proposal, source timing and operations. Voice spending requires a separate bounded permit; publishing remains manual."}</p>
      </details>
      <div className="review-comment-list">
        <article className="review-comment"><h3>1. Plan</h3>{version.production&&<details><summary>Exact approved narration and music selection</summary><p>Voice: {version.production.voiceId??"No narration"} · Music: {version.production.musicCues?.length?`${version.production.musicCues.length} sectional cues`:version.production.musicCandidateId??"No track selected"}</p><MusicCueList cues={version.production.musicCues} titles={version.musicTitles}/><ol>{version.production.segments.map(segment=><li key={segment.id}><strong>{(segment.outputStartUs/1e6).toFixed(2)}–{(segment.outputEndUs/1e6).toFixed(2)}s</strong><p dir="auto">{segment.text}</p></li>)}</ol><p className="mono">Script hash: {version.production.proposalHash}</p></details>}<p>{version.approved.PLAN ? 'Recorded for this exact plan and version.' : 'Approve the source order, timing and highlights shown in the plan.'}</p>{!version.approved.PLAN && <><label><input type="checkbox" checked={reviewedPlan} disabled={!allowed} onChange={event => setReviewedPlan(event.target.checked)} /> I reviewed this exact plan.</label><button className="button button-secondary button-small" type="button" disabled={!allowed || !reviewedPlan} onClick={() => void approve('PLAN')}>{pending === 'PLAN' ? 'Recording…' : currentState?.actorKind==='TEST'?'Record test plan approval':'Approve this plan'}</button></>}</article>
        <article className="review-comment"><h3>2. Rendered content</h3>{version.render?.qaReady ? <><p>{version.approved.CONTENT ? 'Recorded for this exact rendered file.' : 'Review the rendered file before approving its content.'}</p><details><summary>Review exact rendered file</summary><video controls preload="metadata" src={`/api/assets/${encodeURIComponent(version.render.assetId)}`} style={{ width: '100%', maxHeight: 380 }} /><p className="mono" style={{ overflowWrap: 'anywhere' }}>SHA-256 {version.render.assetHash}</p></details>{!version.approved.CONTENT && <><label><input type="checkbox" checked={reviewedContent} disabled={!allowed || !version.approved.PLAN} onChange={event => setReviewedContent(event.target.checked)} /> I reviewed this exact rendered file.</label><button className="button button-secondary button-small" type="button" disabled={!allowed || !version.approved.PLAN || !reviewedContent} onClick={() => void approve('CONTENT')}>{pending === 'CONTENT' ? 'Recording…' : currentState?.actorKind==='TEST'?'Record test content approval':'Approve this content'}</button></>}</> : <p>Approve the plan, render this version and pass its local technical checks first.</p>}</article>
        <article className="review-comment"><h3>3. Technical formats</h3><p>Each selected file shares the approved content. A format approval applies only to the exact profile and file hash you reviewed.</p>{version.profiles.map(profile => <div key={profile.id}><label><input type="checkbox" checked={reviewedProfiles.includes(profile.id)} disabled={!allowed || !version.approved.CONTENT} onChange={event => setReviewedProfiles(previous => event.target.checked ? [...previous, profile.id] : previous.filter(id => id !== profile.id))} /> I reviewed {profile.profile.id} · {profile.profile.width} × {profile.profile.height} · {profile.profile.fps} fps.</label><details><summary>Review {profile.profile.id}</summary><video controls preload="none" src={`/api/assets/${encodeURIComponent(profile.assetId)}`} style={{ width: '100%', maxHeight: 300 }} /><p>Profile policy: {profile.profile.policyStatus === 'VERIFIED' ? 'Verified' : 'Unverified — this is not a platform compliance claim'}</p><p className="mono" style={{ overflowWrap: 'anywhere' }}>File {profile.assetHash}<br />Subject {profile.subjectHash}</p></details></div>)}{version.profiles.length ? <button className="button button-secondary button-small" type="button" disabled={!allowed || !version.approved.CONTENT || !reviewedProfiles.length} onClick={() => void approve('TECHNICAL_FORMAT')}>{pending === 'TECHNICAL_FORMAT' ? 'Recording…' : currentState?.actorKind==='TEST'?'Record test format approvals':'Approve reviewed formats'}</button> : <p>Technical previews become available after a checked render.</p>}</article>
      </div>
    </>}
    <p className="history-help">Test approvals do not represent the owner’s approval. Source rights remain unverified. Paid voice has no allowance; publishing is locked.</p>
    <div className="review-comments-heading"><h3>Recorded actions</h3><button className="text-button" disabled={Boolean(pending) || loading} onClick={() => void refresh()}>Refresh approval records</button></div>
    {currentState?.records.length ? <ol className="history-list">{currentState.records.map(record => <li key={record.id}><strong>{label(record.scope)} · {record.actorKind === 'TEST' ? 'Test actor' : 'Owner'}</strong><p>Version {currentState.versions.find(item => item.id === record.versionId)?.number ?? record.versionId} · <time dateTime={record.createdAt}>{new Date(record.createdAt).toLocaleString()}</time>{record.profiles.length ? ` · ${record.profiles.map(item => item.profile.id).join(', ')}` : ''}</p><span className="mono" title={record.subjectHash}>{record.subjectHash.slice(0, 20)}</span></li>)}</ol> : <p className="empty-inline">No approvals have been recorded.</p>}
  </section>;
}
