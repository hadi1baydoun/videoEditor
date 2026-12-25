import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';

type Request = <T>(path: string, init?: RequestInit) => Promise<T>;
type ObsView = { connectionStatus: 'CONNECTED' | 'NOT_CONNECTED'; linkedSessionId: string | null; recording: { active: boolean; paused: boolean; timecode: string; obsVersion: string | null; webSocketVersion: string | null } | null };
type Window = { startUs: number; endUs: number };
export type SyncEvidence = { sequence: number; kind: string; sessionUs: number; videoUs: number | null; confidence: string; uncertaintyUs: number | null; detail: string; point: { x: number; y: number; space: string } | null; outcome: { status: string; changeAtUs: number | null; verifyWindowUs: Window | null; note: string } };
export type SyncRecord = { id: string; sessionId: string; sourceId: string; createdAt: string; result: { status: string; provenance: string; markers: { markerId: string; position: string; found: boolean; videoUs: number | null; uncertaintyUs: number | null; samples: number; residualPixels: number | null; estimateErrorUs: number | null }[]; intervals: { intervalId: string; status: string; reason: string }[]; limitations: string[]; scan: { scannedUs: number; decodedFrames: number } | null }; evidence: SyncEvidence[] };
type SessionLike = { id: string; projectId: string; state: string; syncStatus: string; syncId?: string; lastSequence: number };
type Job = { id: string; type: string; status: string; stage: string; error: string | null };

const explain = (error: unknown) => error instanceof Error ? error.message : 'The local request could not be completed.';
const seconds = (us: number | null) => us === null ? '—' : `${(us / 1e6).toFixed(2)}s`;
const label = (value: string) => value.toLowerCase().replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
const tone = (status: string) => status === 'SYNCHRONIZED' ? 'status-success' : status === 'UNSYNCHRONIZED' || status === 'NOT_IN_VIDEO' ? 'status-warning' : 'status-neutral';

export function SyncSummary({ record }: { record: SyncRecord }) {
  const found = record.result.markers.filter(m => m.found).length;
  const clicks = record.evidence.filter(e => e.kind === 'click');
  return <div className="capture-sync-result">
    <dl className="capture-session-facts">
      <div><dt>Media sync</dt><dd>{label(record.result.status)}</dd></div>
      <div><dt>Markers found</dt><dd>{found} of {record.result.markers.length}</dd></div>
      <div><dt>Clicks located</dt><dd>{clicks.filter(c => c.videoUs !== null).length} of {clicks.length}</dd></div>
      <div><dt>Evidence class</dt><dd>{record.result.provenance === 'TEST_FIXTURE' ? 'Test fixture' : 'Owner recording'}</dd></div>
    </dl>
    <ul className="capture-sync-reasons">{record.result.intervals.map(interval => <li key={interval.intervalId}><span className={`status ${tone(interval.status)}`}><span />{label(interval.status)}</span> {interval.reason}</li>)}{record.result.limitations.map(item => <li key={item}>{item}</li>)}</ul>
    {record.result.markers.length > 0 && <details className="capture-gap-details"><summary>Calibration markers</summary><table className="capture-evidence-table"><thead><tr><th>Marker</th><th>Video time</th><th>Uncertainty</th><th>Frames</th><th>Corner residual</th><th>OBS estimate error</th></tr></thead><tbody>{record.result.markers.map(m => <tr key={m.markerId}><td>{label(m.position)}</td><td>{m.found ? seconds(m.videoUs) : 'Not found'}</td><td>{m.uncertaintyUs === null ? '—' : `±${Math.round(m.uncertaintyUs / 1000)} ms`}</td><td>{m.samples}</td><td>{m.residualPixels === null ? '—' : `${m.residualPixels.toFixed(1)} px`}</td><td>{m.estimateErrorUs === null ? '—' : `${Math.round(m.estimateErrorUs / 1000)} ms`}</td></tr>)}</tbody></table></details>}
    <details className="capture-gap-details" open={clicks.length > 0 && clicks.length <= 20}><summary>Event evidence ({record.evidence.length})</summary>
      <p className="field-hint">A click proves only that the user clicked. “Screen changed” is a local pixel check; confirm the intended result in the frames that follow.</p>
      <table className="capture-evidence-table"><thead><tr><th>Video</th><th>Event</th><th>Position</th><th>Confidence</th><th>After the click</th></tr></thead>
        <tbody>{record.evidence.slice(0, 200).map(e => <tr key={e.sequence}><td>{seconds(e.videoUs)}{e.uncertaintyUs !== null && <small> ±{Math.round(e.uncertaintyUs / 1000)} ms</small>}</td><td>{e.detail}</td><td>{e.point ? `x${e.point.x} y${e.point.y}${e.point.space === 'SOURCE_PIXELS' ? '' : ' (browser px)'}` : '—'}</td><td><span className={`status ${tone(e.confidence)}`}><span />{label(e.confidence)}</span></td><td>{e.kind === 'click' ? `${label(e.outcome.status)}${e.outcome.changeAtUs !== null ? ` at ${seconds(e.outcome.changeAtUs)}` : ''}` : ''}</td></tr>)}</tbody></table>
      {record.evidence.length > 200 && <p className="field-hint">Showing the first 200 of {record.evidence.length} events.</p>}
    </details>
  </div>;
}

/** Per-session: choose the finished recording, queue synchronization and show the latest result. */
export function SessionSync({ session, request, onSynced }: { session: SessionLike; request: Request; onSynced?: () => void }) {
  const [sources, setSources] = useState<{ id: string; name: string }[] | null>(null);
  const [sourceId, setSourceId] = useState('');
  const [job, setJob] = useState<Job | null>(null);
  const [record, setRecord] = useState<SyncRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const load = useCallback(async () => {
    try {
      const [detail, syncs] = await Promise.all([request<{ sources: { id: string; name: string }[]; jobs: Job[] }>(`/api/projects/${session.projectId}`), request<SyncRecord[]>(`/api/projects/${session.projectId}/capture/syncs`)]);
      if (!mounted.current) return;
      setSources(detail.sources); setSourceId(current => current || detail.sources[0]?.id || '');
      setRecord(syncs.find(item => item.sessionId === session.id) ?? null);
      // Job payloads are not exposed; follow the job this view queued.
      setJob(current => current ? detail.jobs.find(item => item.id === current.id) ?? current : null);
    } catch (reason) { if (mounted.current) setError(explain(reason)); }
  }, [request, session.id, session.projectId]);
  useEffect(() => { mounted.current = true; void load(); return () => { mounted.current = false; }; }, [load, session.syncId]);
  const running = job !== null && ['QUEUED', 'RUNNING'].includes(job.status);
  // A newly stored result changes the session's sync status: refresh the session list at once.
  const recordId = record?.id;
  const seen = useRef<string | undefined>(undefined);
  useEffect(() => { if (recordId && seen.current !== undefined && recordId !== seen.current) onSynced?.(); seen.current = recordId ?? seen.current ?? ''; }, [recordId, onSynced]);
  useEffect(() => { if (!running) return; const timer = window.setInterval(() => void load(), 2500); return () => window.clearInterval(timer); }, [running, load]);
  const synchronize = async (event: FormEvent) => {
    event.preventDefault(); setError(null);
    try { const result = await request<{ job: Job }>(`/api/projects/${session.projectId}/capture/${session.id}/sync`, { method: 'POST', body: JSON.stringify({ sourceId }) }); setJob(result.job); }
    catch (reason) { setError(explain(reason)); }
  };
  if (session.state === 'REVOKED' && !record) return null;
  return <div className="capture-sync">
    <form className="capture-sync-form" onSubmit={event => void synchronize(event)}>
      <label htmlFor={`sync-source-${session.id}`}>Recording</label>
      <select id={`sync-source-${session.id}`} value={sourceId} onChange={event => setSourceId(event.target.value)} disabled={running || !sources?.length}>{sources?.length ? sources.map(source => <option key={source.id} value={source.id}>{source.name}</option>) : <option value="">{sources ? 'Import the OBS recording into this project first' : 'Loading sources…'}</option>}</select>
      <button className="button button-secondary button-small" type="submit" disabled={running || !sourceId || session.lastSequence === 0}>{running ? label(job!.stage || 'Queued') : 'Synchronize with recording'}</button>
    </form>
    {job?.status === 'FAILED' && <p className="capture-form-error" role="alert">Synchronization failed ({job.error ?? 'unknown error'}). The events and the recording are unchanged.</p>}
    {error && <p className="capture-form-error" role="alert">{error}</p>}
    {record && <SyncSummary record={record} />}
  </div>;
}

/** OBS WebSocket connection. The password is sent once to the local app and never stored. */
export function ObsPanel({ request, sessions }: { request: Request; sessions: SessionLike[] }) {
  const [view, setView] = useState<ObsView | null>(null);
  const [endpoint, setEndpoint] = useState('ws://127.0.0.1:4455');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => { try { setView(await request<ObsView>('/api/capture/obs')); } catch (reason) { setError(explain(reason)); } }, [request]);
  useEffect(() => { void refresh(); const timer = window.setInterval(() => void refresh(), 5000); return () => window.clearInterval(timer); }, [refresh]);
  const act = async (path: string, body: unknown) => { if (busy) return; setBusy(true); setError(null); try { setView(await request<ObsView>(path, { method: 'POST', body: JSON.stringify(body) })); } catch (reason) { setError(explain(reason)); } finally { setBusy(false); } };
  const live = sessions.filter(session => !['REVOKED', 'STOPPED'].includes(session.state));
  const connected = view?.connectionStatus === 'CONNECTED';
  const recording = view?.recording;
  return <div className="capture-obs">
    <div className="section-heading"><div><h3>OBS recording</h3><p>Optional. OBS records the video; linking lets the app time OBS start, pause and stop on the same clock as the recorder. Visible markers still decide synchronization.</p></div><span className={`status ${connected ? 'status-success' : 'status-neutral'}`}><span />{connected ? 'Connected' : 'Not connected'}</span></div>
    {!connected ? <form className="capture-obs-form" onSubmit={event => { event.preventDefault(); const secret = password; setPassword(''); void act('/api/capture/obs/connect', { endpoint, password: secret }); }}>
      <label htmlFor="obs-endpoint">OBS WebSocket</label><input id="obs-endpoint" className="mono" value={endpoint} onChange={event => setEndpoint(event.target.value)} autoComplete="off" spellCheck={false} />
      <label htmlFor="obs-password">Server password</label><input id="obs-password" type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="off" required />
      <p className="field-hint">In OBS: Tools → WebSocket Server Settings, enable authentication. The password is used for this connection only and is not saved.</p>
      <button className="button button-secondary" type="submit" disabled={busy || !password}>{busy ? 'Connecting…' : 'Connect to OBS'}</button>
    </form> : <div className="capture-obs-controls">
      <p>{recording ? `${recording.active ? recording.paused ? 'Paused' : 'Recording' : 'Not recording'} · ${recording.timecode}` : 'Status unavailable'}{recording?.obsVersion ? ` · OBS ${recording.obsVersion}` : ''}</p>
      <label htmlFor="obs-link">Recorder session</label>
      <select id="obs-link" value={view?.linkedSessionId ?? ''} disabled={busy} onChange={event => void act('/api/capture/obs/link', { sessionId: event.target.value || null })}><option value="">Not linked</option>{live.map(session => <option key={session.id} value={session.id}>{session.id.slice(0, 8)} · {label(session.state)}</option>)}</select>
      {view?.linkedSessionId && <div className="capture-obs-buttons">
        <button className="button button-primary button-small" disabled={busy || !!recording?.active} onClick={() => void act('/api/capture/obs/record', { sessionId: view.linkedSessionId, action: 'START' })}>Start OBS recording</button>
        <button className="button button-secondary button-small" disabled={busy || !recording?.active} onClick={() => void act('/api/capture/obs/record', { sessionId: view.linkedSessionId, action: recording?.paused ? 'RESUME' : 'PAUSE' })}>{recording?.paused ? 'Resume' : 'Pause'}</button>
        <button className="button button-secondary button-small" disabled={busy || !recording?.active} onClick={() => void act('/api/capture/obs/record', { sessionId: view.linkedSessionId, action: 'STOP' })}>Stop</button>
      </div>}
      <button className="text-button" disabled={busy} onClick={() => void act('/api/capture/obs/disconnect', {})}>Disconnect</button>
    </div>}
    {error && <p className="capture-form-error" role="alert">{error}</p>}
  </div>;
}
