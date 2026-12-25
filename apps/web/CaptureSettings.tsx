import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ObsPanel, SessionSync } from './CaptureSync';

type CaptureProject = { id: string; title: string; evidenceClass: 'TEST_FIXTURE' | 'REAL_OWNER_MEDIA' };
export type CaptureSession = {
  id: string;
  projectId: string;
  state: string;
  syncStatus: string;
  lastSequence: number;
  droppedEvents: number;
  gaps?: { after: number; before: number }[];
  gapCount?: number;
  missingSequences?: number;
  gapDetailsTruncated?: boolean;
  deliveryStatus?: string;
  storageLimit?: string;
  syncId?: string;
};
type Pairing = { code: string; expiresAt: string; projectTitle: string; sessionId: string };
type Props = {
  projects: CaptureProject[];
  request: <T>(path: string, init?: RequestInit) => Promise<T>;
};

const explainError = (error: unknown) => error instanceof Error ? error.message : 'The local capture request could not be completed.';
const stateLabel = (value: string) => value.toLowerCase().replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
const isSessionId = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export function CaptureSessionDetails({ session }: { session: CaptureSession }) {
  const gapDetails = session.gaps;
  const gapCount = session.gapCount ?? (Array.isArray(gapDetails) ? session.gapDetailsTruncated ? `At least ${gapDetails.length}` : gapDetails.length : 'Not reported');
  const limited = session.deliveryStatus === 'LIMIT_REACHED' || Boolean(session.storageLimit);
  return <>
    <dl className="capture-session-facts">
      <div><dt>Last sequence</dt><dd>{session.lastSequence}</dd></div>
      <div><dt>Dropped events</dt><dd>{session.droppedEvents}</dd></div>
      <div><dt>Sequence gaps</dt><dd>{gapCount}</dd></div>
      <div><dt>Missing sequences</dt><dd>{session.missingSequences ?? 'Not reported'}</dd></div>
      <div><dt>Last delivery</dt><dd>{session.deliveryStatus ? stateLabel(session.deliveryStatus) : 'Not reported'}</dd></div>
      <div><dt>Media sync</dt><dd>{stateLabel(session.syncStatus)}</dd></div>
    </dl>
    {limited && <div className="capture-gap-details" role="status"><strong>Local delivery is paused.</strong><p>{session.storageLimit ? `${stateLabel(session.storageLimit)} storage limit reached.` : 'The controller reported a storage limit.'} Previously accepted data is preserved. Export the browser sidecar to save the events still available in the recorder.</p></div>}
    {(Boolean(gapDetails?.length) || session.gapDetailsTruncated) && <details className="capture-gap-details"><summary>{session.gapDetailsTruncated ? 'Inspect retained gap details' : 'Inspect sequence gaps'}</summary>{session.gapDetailsTruncated && <p>Only the most recent {gapDetails?.length ?? 0} gap records are listed. Earlier gap details were omitted from the response.</p>}<ul>{gapDetails?.map((gap, index) => <li key={index}>After {gap.after}, before {gap.before}</li>)}</ul></details>}
  </>;
}

export default function CaptureSettings({ projects, request }: Props) {
  const [projectId, setProjectId] = useState('');
  const [extensionId, setExtensionId] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [sessions, setSessions] = useState<CaptureSession[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [sessionActionError, setSessionActionError] = useState<string | null>(null);
  const [sessionActionStatus, setSessionActionStatus] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState('');
  const [clock, setClock] = useState(Date.now());
  const mounted = useRef(true);
  const creatingRef = useRef(false);
  const loadingRef = useRef(false);
  const loadGeneration = useRef(0);
  const revokingRef = useRef<string | null>(null);

  const refreshSessions = useCallback(async (force = false) => {
    if (loadingRef.current && !force) return;
    const generation = ++loadGeneration.current;
    loadingRef.current = true;
    setLoading(true);
    try {
      const result = await request<CaptureSession[]>('/api/capture/sessions');
      if (mounted.current && generation === loadGeneration.current) { setSessions(result); setLoaded(true); setLoadError(null); }
    } catch (error) {
      if (mounted.current && generation === loadGeneration.current) setLoadError(explainError(error));
    } finally {
      if (generation === loadGeneration.current) {
        loadingRef.current = false;
        if (mounted.current) setLoading(false);
      }
    }
  }, [request]);

  useEffect(() => {
    mounted.current = true;
    void refreshSessions();
    const timer = window.setInterval(() => { void refreshSessions(); }, 5000);
    return () => { mounted.current = false; window.clearInterval(timer); };
  }, [refreshSessions]);

  useEffect(() => {
    if (!pairing) return;
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pairing]);

  const remainingSeconds = pairing ? Math.max(0, Math.ceil((new Date(pairing.expiresAt).getTime() - clock) / 1000)) : 0;
  const createPairing = async (event: FormEvent) => {
    event.preventDefault();
    if (creatingRef.current || revokingRef.current) return;
    setFormError(null);
    const project = projects.find(item => item.id === projectId);
    if (!project) { setFormError('Select the project that will receive this recorder session.'); return; }
    if (!/^[a-p]{32}$/.test(extensionId.trim())) { setFormError('The extension ID must contain exactly 32 lowercase letters from a through p. Copy it from the installed extension.'); return; }
    if (!isSessionId(sessionId.trim())) { setFormError('Copy the complete session UUID from the recorder extension popup.'); return; }
    creatingRef.current = true;
    setCreating(true);
    setCopyStatus('');
    try {
      const result = await request<{ code: string; expiresAt: string }>('/api/capture/pairing', {
        method: 'POST', body: JSON.stringify({ projectId, extensionId: extensionId.trim(), sessionId: sessionId.trim() }),
      });
      setPairing({ ...result, projectTitle: project.title, sessionId: sessionId.trim() });
      setClock(Date.now());
    } catch (error) { setFormError(explainError(error)); }
    finally { creatingRef.current = false; setCreating(false); }
  };

  const copyPairing = async () => {
    if (!pairing || remainingSeconds <= 0) return;
    try {
      await navigator.clipboard.writeText(pairing.code);
      setCopyStatus('Code copied. Paste it into the local recorder popup.');
    } catch { setCopyStatus('Clipboard access is unavailable. Select and copy the code above.'); }
  };

  const revokeSession = async (id: string) => {
    if (revokingRef.current || creatingRef.current) return;
    revokingRef.current = id;
    setRevokingId(id);
    setSessionActionError(null);
    setSessionActionStatus(null);
    try {
      await request<{ revoked: true }>(`/api/capture/sessions/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: '{}' });
      setSessions(previous => previous.map(session => session.id === id ? { ...session, state: 'REVOKED' } : session));
      if (pairing?.sessionId === id) { setPairing(null); setCopyStatus(''); }
      setSessionActionStatus(`Pairing revoked for session ${id}. Its local access tokens and pending pairing codes are no longer valid.`);
      await refreshSessions(true);
    } catch (error) { setSessionActionError(explainError(error)); }
    finally { revokingRef.current = null; setRevokingId(null); }
  };

  return <section className="surface capture-settings" aria-labelledby="capture-settings-title">
    <div className="section-heading"><div><p className="field-hint">Optional · records only the browser tab you choose</p><h2 id="capture-settings-title">Recorder</h2></div><span className="capture-local-label">Local pairing</span></div>
    <div className="capture-setup-grid">
      <div className="capture-guide"><h3>Keep the actions beside the recording.</h3><p>The recorder adds an optional event sidecar. A screen recording works without it.</p>
        <ol><li>Manually load the unpacked extension from <code>apps/recorder-extension</code> in Chrome or Edge.</li><li>Open its popup and copy the extension ID and session UUID into this form.</li><li>Create a pairing code, enter it in the extension popup, then use the popup to control capture of your selected tab.</li><li>Record in OBS as usual. The recorder shows a brief black calibration screen when it starts, pauses and stops; keep it inside the OBS capture.</li><li>Import the finished recording into the project, then choose <strong>Synchronize with recording</strong> on the session below.</li></ol>
        <p className="capture-boundary">Pairing sends data only to this local application. It does not install the extension, start recording or establish video synchronization.</p>
      </div>
      <form className="capture-pairing-form" onSubmit={event => void createPairing(event)}>
        <label htmlFor="capture-project">Project</label><select id="capture-project" value={projectId} onChange={event => setProjectId(event.target.value)} required disabled={creating}><option value="">Select a project</option>{projects.map(project => <option key={project.id} value={project.id}>{project.title}{project.evidenceClass === 'TEST_FIXTURE' ? ' (test project)' : ''}</option>)}</select>
        {!projects.length && <p className="field-hint">Create a project in Projects before pairing a recorder.</p>}
        <label htmlFor="capture-extension">Extension ID</label><input id="capture-extension" className="mono" value={extensionId} onChange={event => setExtensionId(event.target.value)} placeholder="32 letters, a–p" autoComplete="off" spellCheck={false} maxLength={32} pattern="[a-p]{32}" title="Exactly 32 lowercase letters from a through p" required disabled={creating} aria-describedby="capture-extension-hint" /><p id="capture-extension-hint" className="field-hint">Use the ID of the extension installed in this browser.</p>
        <label htmlFor="capture-session">Session UUID</label><input id="capture-session" className="mono" value={sessionId} onChange={event => setSessionId(event.target.value)} placeholder="Copy from the extension popup" autoComplete="off" spellCheck={false} maxLength={36} pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}" title="Copy the complete session UUID from the extension popup" required disabled={creating} />
        {formError && <p className="capture-form-error" role="alert">{formError}</p>}
        <button className="button button-primary full-width" type="submit" disabled={creating || Boolean(revokingId) || !projects.length}>{creating ? 'Creating pairing code…' : 'Create pairing code'}</button>
      </form>
    </div>
    {pairing && <div className={`capture-pairing-result ${remainingSeconds <= 0 ? 'pairing-expired' : ''}`}><div><p className="eyebrow">{remainingSeconds > 0 ? 'Enter this in the extension popup' : 'This pairing code has expired'}</p>{remainingSeconds > 0 ? <output aria-label="Pairing code" className="pairing-code">{pairing.code}</output> : <p className="capture-expiry-message">Create a new code to pair this recorder session.</p>}<p>Project: {pairing.projectTitle}</p><p className="mono capture-session-id">Session: {pairing.sessionId}</p></div><div className="pairing-expiry">{remainingSeconds > 0 && <><p>Expires at {new Date(pairing.expiresAt).toLocaleTimeString()}</p><span>{remainingSeconds}s remaining</span><button type="button" className="button button-secondary button-small" onClick={() => void copyPairing()}>Copy code</button></>}{copyStatus && <p className="field-hint" role="status">{copyStatus}</p>}</div></div>}
    <ObsPanel request={request} sessions={sessions} />
    <div className="capture-sessions-heading section-heading"><div><h3>Recorded sessions</h3><p>Events alone do not prove synchronization with the video. Timing and coordinates stay unverified until the calibration markers are found in the recording.</p></div><button className="text-button" type="button" disabled={loading} onClick={() => void refreshSessions()}>{loading ? 'Refreshing…' : 'Refresh sessions'}</button></div>
    {loadError && <p className="capture-form-error" role="alert">{loadError}{loaded ? ' Previously loaded sessions may be out of date.' : ''}</p>}
    {sessionActionError && <p className="capture-form-error" role="alert">{sessionActionError}</p>}
    {sessionActionStatus && <p className="capture-action-status" role="status">{sessionActionStatus}</p>}
    {sessions.length ? <div className="capture-session-list">{sessions.map(session => <article key={session.id} className="capture-session-row"><div className="capture-session-identity"><h3>{projects.find(project => project.id === session.projectId)?.title ?? session.projectId}</h3><p className="mono">{session.id}</p><span className="status status-neutral"><span />{stateLabel(session.state)}</span><button type="button" className="button button-quiet button-small capture-revoke" disabled={creating || Boolean(revokingId) || session.state === 'REVOKED'} onClick={() => void revokeSession(session.id)} title="Revoke all local pairing access for this session">{revokingId === session.id ? 'Revoking…' : session.state === 'REVOKED' ? 'Pairing revoked' : 'Revoke pairing'}</button></div><CaptureSessionDetails session={session} /><SessionSync session={session} request={request} onSynced={() => void refreshSessions(true)} /></article>)}</div> : <p className="empty-inline">{!loaded && loading ? 'Reading local recorder sessions…' : loaded ? 'No recorder sessions yet. Pair the extension or import a sidecar from a project workspace.' : 'Recorder sessions could not be loaded.'}</p>}
  </section>;
}
