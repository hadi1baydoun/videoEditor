import {setAutosaveCsrf} from './editor/autosave';
import {ProjectGrid} from './ProjectCards';
import type {DiagnosticsData} from './DiagnosticsPage';
import {jobFailureMessage} from './job-errors';
import BrandSettings from './BrandSettings';
import {VideosFolder} from './VideosFolder';
import OperationsSettings,{OwnerTimeHeartbeat} from './OperationsSettings';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
// The editor and Diagnostics load on first open so the startup bundle stays small.
const Workspace = lazy(() => import('./editor/Workspace'));
const DiagnosticsPage = lazy(() => import('./DiagnosticsPage'));
import type { FormEvent } from 'react';
import CaptureSettings from './CaptureSettings';
import AiPage from './AiPage';

type View = 'projects' | 'workspace' | 'settings' | 'diagnostics';
/** The open page and project live in the address (#/project/<id>, #/settings…), so a reload reopens the same place. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function readRoute(): { view: View; projectId: string | null } {
  const [page, id] = window.location.hash.replace(/^#\/?/, '').split('/');
  if (page === 'project' && id && UUID.test(id)) return { view: 'workspace', projectId: id };
  if (page === 'settings' || page === 'diagnostics') return { view: page, projectId: null };
  return { view: 'projects', projectId: null };
}
const initialRoute = readRoute();
type EvidenceClass = 'TEST_FIXTURE' | 'REAL_OWNER_MEDIA';
type Project = { id: string; title: string; goal: string; state: string; createdAt: string; evidenceClass: EvidenceClass; sourceCount: number; latestPreviewId: string | null };
type Source = { id: string; name: string; sha256: string; durationUs: number; width: number; height: number; mime: string; playbackId: string | null; thumbnailIds: string[] };
type Job = { id: string; type: string; status: string; stage: string; attempts: number; error: unknown; progress: number | null };
type ReviewVersion = { id: string; number: number; hash: string; status: string; previewId: string | null; lineage?: { restoredFrom: string; parentVersionId: string } | null };
type PreviewPosition = { versionId: string; timeUs: number; durationUs: number };
type ApprovalSelectionState = { projectId: string; versionId: string | null; planApproved: boolean; loading: boolean };
type LocalAnalysis = unknown;
type Version = ReviewVersion & { plan: unknown; qa: unknown };
type Evidence = { id: string; assetId: string; timeUs: number; imageId: string; inspection: 'UNINSPECTED' | 'LOCAL_ONLY' };
type ProjectDetail = { project: Project; sources: Source[]; jobs: Job[]; versions: Version[]; evidence: Evidence[]; analyses?: LocalAnalysis[] };
type ReadinessItem = { id: string; label: string; status: string; detail: string };
type Provider = { name: string; cliVersion: string | null; authMode: string; policyStatus: string; visionStatus: string; blocker: string | null };
type Readiness = { items: ReadinessItem[]; providers: Provider[]; voice: { profile: string; productionVoiceId: string; status: string }; build: string };
type Diagnostics = DiagnosticsData;
const navigation: { id: View; label: string }[] = [
  { id: 'projects', label: 'Projects' },
  { id: 'workspace', label: 'Workspace' },
  { id: 'settings', label: 'Settings' },
  { id: 'diagnostics', label: 'Diagnostics' },
];
const workspaceSteps:[string,string,string][]=[['brief','Brief','Goal & shots'],['evidence','Evidence','Privacy & frames'],['direction','Director','AI proposal'],['review','Review','Edit & approve'],['sound','Sound','Voice & music'],['delivery','Delivery','Checks & export'],['learning','Learning','Results']];
const activeStatuses = new Set(['QUEUED', 'RUNNING', 'PENDING', 'CANCELLING', 'RETRYING']);
const resumableStatuses = new Set(['CANCELLED', 'FAILED', 'FAILED_RETRYABLE', 'PAUSED', 'INTERRUPTED']);
const assetUrl = (id: string) => `/api/assets/${encodeURIComponent(id)}`;
const label = (value: unknown) => typeof value === 'string' ? value.toLowerCase().replaceAll('_', ' ').replace(/^./, c => c.toUpperCase()) : 'Unknown';
const duration = (us: number) => {
  const s = Math.max(0, Math.floor(us / 1_000_000));
  return `${Math.floor(s / 60).toString().padStart(2, '0')}:${(s % 60).toString().padStart(2, '0')}`;
};
const dateLabel = (date: string) => {
  const parsed = new Date(date);
  return Number.isNaN(parsed.getTime()) ? 'Date unavailable' : new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(parsed);
};
const bytesLabel = (bytes: number) => bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : bytes < 1024 ** 3 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(2)} GB`;
const messageOf = (error: unknown): string => {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error) return String(error.message);
  return error ? JSON.stringify(error) : '';
};
const objectOf = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const normalizeReadiness = (data: Readiness): Readiness => ({
  ...data,
  providers: (data.providers ?? []).map(value => {
    const provider = objectOf(value);
    return {
      name: String(provider.name ?? provider.id ?? 'Unknown provider'),
      cliVersion: provider.cliVersion == null && provider.installedVersion == null ? null : String(provider.cliVersion ?? provider.installedVersion),
      authMode: String(provider.authMode ?? 'UNKNOWN'),
      policyStatus: String(provider.policyStatus ?? 'UNVERIFIED'),
      visionStatus: String(provider.visionStatus ?? provider.visionProof ?? 'NOT_RUN'),
      blocker: provider.blocker ? String(provider.blocker) : Array.isArray(provider.blockers) ? provider.blockers.map(label).join('. ') : null,
    };
  }),
});

function Status({ value }: { value: string }) {
  const normalized = value?.toUpperCase() ?? 'UNKNOWN';
  const tone = /FAIL|ERROR/.test(normalized) ? 'danger' : /BLOCK|UNAVAILABLE|MISSING|REQUIRED/.test(normalized) ? 'warning' : /^(DONE|SUCCEEDED|PASSED|PASS|VERIFIED|READY|REVIEW_READY|EVIDENCE_READY)$/.test(normalized) ? 'success' : activeStatuses.has(normalized) ? 'active' : 'neutral';
  return <span className={`status status-${tone}`}><span />{label(value)}</span>;
}

function EvidenceBadge({ kind }: { kind: EvidenceClass }) {
  return <span className={`evidence-badge ${kind === 'TEST_FIXTURE' ? 'fixture-badge' : ''}`}><span className="evidence-dot" aria-hidden />{kind === 'TEST_FIXTURE' ? 'Test fixture' : 'Owner media'}</span>;
}

function JsonDetails({ title, value }: { title: string; value: unknown }) {
  return <details className="data-details"><summary>{title}</summary><pre>{JSON.stringify(value, null, 2)}</pre></details>;
}

function PlanSummary({ value, sources }: { value: unknown; sources: Source[] }) {
  const plan = objectOf(value);
  const segments = Array.isArray(plan.segments) ? plan.segments.map(objectOf) : [];
  if (!segments.length) return null;
  return <div className="plan-summary"><p>{String(plan.title ?? 'Source-linked plan')}</p><ol>{segments.map((segment, index) => <li key={index}><span>{sources.find(source => source.id === segment.assetId)?.name ?? 'Source reference'}</span><span className="mono">{typeof segment.inUs === 'number' ? duration(segment.inUs) : '—'} → {typeof segment.outUs === 'number' ? duration(segment.outUs) : '—'}{typeof segment.rate === 'number' && segment.rate !== 1 ? ` · ${segment.rate}×` : ''}</span></li>)}</ol>{Array.isArray(plan.highlights) && plan.highlights.length > 0 && <small>{plan.highlights.length} visual {plan.highlights.length === 1 ? 'highlight' : 'highlights'} in this plan</small>}</div>;
}

function QaResults({ value }: { value: unknown }) {
  const qa = objectOf(value);
  const checks = Array.isArray(qa.checks) ? qa.checks.map(objectOf) : [];
  return <>{checks.length > 0 && <div className="qa-results">{checks.map((check, index) => <div key={index}><span><strong>{String(check.name ?? check.label ?? `Check ${index + 1}`)}</strong>{check.detail ? <small>{String(check.detail)}</small> : null}</span><Status value={String(check.status ?? 'UNKNOWN')} /></div>)}</div>}<JsonDetails title="View full QA report" value={value} /></>;
}

export default function App() {
  const [view, setView] = useState<View>(initialRoute.view);
  const [workspaceStep,setWorkspaceStep]=useState("brief");
  const [workspaceMode]=useState<'simple'|'advanced'>(()=>{try{return localStorage.getItem('avf.workspaceMode')==='advanced'?'advanced':'simple';}catch{return 'simple';}});
  const [settingsTab,setSettingsTab]=useState('providers');
  // The chat's "Connect it in Settings → AI" opens that tab directly.
  useEffect(()=>{const open=()=>{setView('settings');setSettingsTab('providers');window.setTimeout(()=>document.getElementById('ai-connected')?.scrollIntoView({behavior:'smooth'}),300);};window.addEventListener('avf-open-ai-models',open);return()=>window.removeEventListener('avf-open-ai-models',open);},[]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialRoute.projectId);
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Progress notices are tied to the job they announce (id or, when the API returns no job, its type). They update
   * once when that job finishes, fails or is cancelled, identical repeat notices are deduplicated, and a notice whose
   * job is already terminal never replays as stale. */
  const noticeJob = useRef<{ id?: string; type?: string; settled: boolean }>({ settled: true });
  const notify = useCallback((text: string, job?: { id?: string; type?: string }) => {
    if (!noticeJob.current.settled && notice === text && noticeJob.current.id === job?.id && noticeJob.current.type === job?.type) return;
    noticeJob.current = job ? { id: job.id, type: job.type, settled: false } : { settled: true };
    setNotice(text);
  }, [notice]);
  const [connected, setConnected] = useState(false);
  const [title, setTitle] = useState('');
  const [playerMode, setPlayerMode] = useState<'source' | 'preview'>('source');
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [versionId, setVersionId] = useState<string | null>(null);
  const [previewPosition, setPreviewPosition] = useState<PreviewPosition | null>(null);
  const [approvalState, setApprovalState] = useState<ApprovalSelectionState | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  const chooseTheme = (next: 'light' | 'dark') => setTheme(() => {
    document.documentElement.dataset.theme = next;
    try { window.localStorage.setItem('algonney-theme', next); } catch { /* storage unavailable */ }
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', next === 'dark' ? '#161210' : '#FDFBF7');
    return next;
  });
  const csrf = useRef<string | null>(null);
  const sessionRequest = useRef<Promise<void> | null>(null);
  const selection = useRef<string | null>(initialRoute.projectId);
  // Keep the address in step with the open page (replace, so Back is not filled with every click).
  useEffect(() => {
    const hash = view === 'workspace' && selectedId ? `#/project/${selectedId}` : view === 'projects' ? '#/projects' : `#/${view}`;
    if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
  }, [view, selectedId]);
  const inputRef = useRef<HTMLInputElement>(null);
  const [sidecarDrag, setSidecarDrag] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const pendingSourceSeek = useRef<number | null>(null);
  const pendingPreviewSeek = useRef<{ versionId: string; timeUs: number } | null>(null);
  const loadInFlight = useRef(false);
  const refreshGeneration = useRef(0);
  const busyRef = useRef(false);

  const api = useCallback(async <T,>(path: string, init?: RequestInit): Promise<T> => {
    if (!csrf.current) {
      if (!sessionRequest.current) {
        sessionRequest.current = (async () => {
          const session = await fetch('/api/session', { credentials: 'same-origin' });
          if (!session.ok) throw new Error('The local application session could not be opened. Check Diagnostics or restart the local app.');
          const payload = await session.json() as { csrfToken: string };
          if (!payload.csrfToken) throw new Error('The local application returned an invalid session.');
          csrf.current = payload.csrfToken;
          setAutosaveCsrf(payload.csrfToken);
        })().finally(() => { sessionRequest.current = null; });
      }
      await sessionRequest.current;
    }
    const headers = new Headers(init?.headers);
    if (init?.method && init.method !== 'GET' && csrf.current) headers.set('X-CSRF-Token', csrf.current);
    if (init?.body && !(init.body instanceof FormData)) headers.set('Content-Type', 'application/json');
    const response = await fetch(path, { ...init, headers, credentials: 'same-origin' }).catch(() => { throw new Error('The local app could not be reached — it may be restarting. Try again in a moment.'); });
    const payload = await response.json().catch(() => null) as T & { error?: { message?: string; code?: string } };
    if (!response.ok) {
      // A restarted local app has a new session: open it again and repeat the request once, without bothering the owner.
      if ((response.status === 401 || response.status === 403) && !(init as { retried?: boolean } | undefined)?.retried && !(init?.body instanceof FormData)) {
        csrf.current = null;
        return api<T>(path, { ...init, retried: true } as RequestInit);
      }
      if (response.status === 401 || response.status === 403) csrf.current = null;
      throw new Error(payload?.error?.message ?? `The local application returned ${response.status}. Try again or check Diagnostics.`);
    }
    return payload;
  }, []);

  const refresh = useCallback(async (showError = false, force = false) => {
    if (loadInFlight.current && !force) return;
    const generation = ++refreshGeneration.current;
    loadInFlight.current = true;
    const requestedId = selection.current;
    try {
      const results = await Promise.allSettled([
        api<Project[]>('/api/projects'),
        api<Readiness>('/api/readiness'),
        api<Diagnostics>('/api/diagnostics'),
        requestedId ? api<ProjectDetail>(`/api/projects/${encodeURIComponent(requestedId)}`) : Promise.resolve(null),
      ]);
      if (generation !== refreshGeneration.current) return;
      const [projectResult, readinessResult, diagnosticsResult, detailResult] = results;
      if (projectResult.status === 'fulfilled') setProjects(projectResult.value);
      if (readinessResult.status === 'fulfilled') setReadiness(normalizeReadiness(readinessResult.value));
      if (diagnosticsResult.status === 'fulfilled') setDiagnostics(diagnosticsResult.value);
      if (detailResult.status === 'fulfilled' && selection.current === requestedId) setDetail(detailResult.value);
      const failed = results.find(result => result.status === 'rejected');
      setConnected(!failed);
      if (failed?.status === 'rejected' && showError) setError(messageOf(failed.reason));
    } catch (failure) {
      setConnected(false);
      if (showError) setError(messageOf(failure));
    } finally {
      if (generation === refreshGeneration.current) { loadInFlight.current = false; setLoading(false); }
    }
  }, [api]);

  useEffect(() => {
    void refresh(true);
    const polling = window.setInterval(() => { void refresh(); }, 5000);
    let events: EventSource | null = null;
    let cancelled = false;
    void (async () => {
      try {
        if (sessionRequest.current) await sessionRequest.current;
        if (!cancelled && csrf.current) {
          events = new EventSource('/api/events', { withCredentials: true });
          events.onmessage = () => { void refresh(); };
        }
      } catch { /* Periodic refresh retries local session discovery. */ }
    })();
    return () => { cancelled = true; window.clearInterval(polling); events?.close(); };
  }, [refresh]);

  const selectProject = useCallback(async (project: Project) => {
    selection.current = project.id;
    setSelectedId(project.id);
    setWorkspaceStep(project.latestPreviewId||project.evidenceClass==='TEST_FIXTURE'?'review':'brief');
    setDetail(null);
    setSourceId(null);
    pendingSourceSeek.current = null;
    setVersionId(null);
    setPreviewPosition(null);
    pendingPreviewSeek.current = null;
    setPlayerMode(project.latestPreviewId ? 'preview' : 'source');
    setView('workspace');
    setError(null);
    try {
      const next = await api<ProjectDetail>(`/api/projects/${encodeURIComponent(project.id)}`);
      if (selection.current === project.id) setDetail(next);
    } catch (failure) { setError(messageOf(failure)); }
  }, [api]);

  const run = async (key: string, action: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(key);
    setError(null);
    setNotice(null);
    try { await action(); await refresh(true, true); }
    catch (failure) { setError(messageOf(failure)); }
    finally { busyRef.current = false; setBusy(null); }
  };

  const createProject = (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) return;
    void run('create', async () => {
      const project = await api<Project>('/api/projects', { method: 'POST', body: JSON.stringify({ title: title.trim() }) });
      setTitle('');
      await selectProject(project);
      setNotice('Project created. Add your recordings and, if you like, a goal inside the project.');
    });
  };

  const createFixture = () => void run('fixture', async () => {
    const result = await api<Project | { project: Project }>('/api/fixtures', { method: 'POST', body: '{}' });
    const project = 'project' in result ? result.project : result;
    await selectProject(project);
    notify('Test fixture queued. This synthetic recording proves the local workflow only.', { type: 'FIXTURE' });
  });

  const importFile = (file: File | undefined) => {
    if (!file || !selectedId) return;
    if (detail?.project.evidenceClass === 'TEST_FIXTURE') { setError('Create a separate project for owner recordings. Fixture projects only accept the generated synthetic source.'); return; }
    if (!/\.(mp4|mkv|mov|webm)$/i.test(file.name)) { setError('Choose an MP4, MKV, MOV or WebM recording.'); return; }
    void run('import', async () => {
      const form = new FormData(); form.append('file', file);
      await api(`/api/projects/${encodeURIComponent(selectedId)}/import`, { method: 'POST', body: form });
      setPlayerMode('source');
      notify(`${file.name} was accepted for local processing. Follow its progress below.`, { type: 'IMPORT' });
    });
  };

  const mutateJob = (job: Job, action: 'cancel' | 'resume') => void run(`${action}-${job.id}`, async () => {
    await api(`/api/jobs/${encodeURIComponent(job.id)}/${action}`, { method: 'POST', body: '{}' });
    notify(action === 'cancel' ? 'Cancellation requested. The worker will stop at a safe boundary.' : 'Job resumed. Its current state appears below.', { id: job.id });
  });

  const importSidecar = (file: File | undefined) => {
    if (!file || !selectedId) return;
    if (detail?.project.evidenceClass === 'TEST_FIXTURE') { setError('Import owner event sidecars into a separate owner-media project.'); return; }
    if (!/\.json$/i.test(file.name)) { setError('Choose the JSON sidecar exported by the browser recorder.'); return; }
    if (file.size > 4 * 1024 * 1024) { setError('The sidecar exceeds the local 4 MB import limit.'); return; }
    const projectId = selectedId;
    void run('sidecar', async () => {
      let payload: unknown;
      try { payload = JSON.parse(await file.text()); }
      catch { throw new Error('This file is not valid JSON. Export a fresh sidecar from the browser recorder.'); }
      const result = await api<{ sessionId: string; eventCount: number; syncStatus: string }>(`/api/projects/${encodeURIComponent(projectId)}/sidecar`, { method: 'POST', body: JSON.stringify(payload) });
      setNotice(`${file.name}: ${result.eventCount} events imported into session ${result.sessionId}. Media synchronization: ${label(result.syncStatus).toLowerCase()}. View the session in Settings.`);
    });
  };

  const current = detail?.project ?? projects.find(project => project.id === selectedId) ?? null;
  useEffect(() => {
    const tracked = noticeJob.current;
    if (!notice || tracked.settled) return;
    const pools = tracked.id ? [...(detail?.jobs ?? []), ...(diagnostics?.jobs ?? [])] : (detail?.jobs ?? []);
    const match = tracked.id ? pools.find(job => job.id === tracked.id) : tracked.type ? pools.find(job => job.type.toUpperCase() === tracked.type!.toUpperCase()) : undefined;
    if (!match || activeStatuses.has(match.status.toUpperCase())) return;
    tracked.settled = true;
    setNotice(`${notice} — finished: ${label(match.status).toLowerCase()}.`);
  }, [detail?.jobs, diagnostics?.jobs, notice]);
  const source = detail?.sources.find(item => item.id === sourceId) ?? detail?.sources[0];
  const versions = [...(detail?.versions ?? [])].sort((a, b) => b.number - a.number);
  const version = versions.find(item => item.id === versionId) ?? versions[0];
  const previewId = version ? version.previewId : current?.latestPreviewId;
  const playableId = playerMode === 'preview' ? previewId : source?.playbackId;
  const sampledFrames = detail?.evidence.filter(item => item.assetId === source?.id) ?? [];
  const thumbnails = sampledFrames.length ? sampledFrames.map(item => ({ imageId: item.imageId, timeUs: item.timeUs, id: item.id })) : (source?.thumbnailIds ?? []).map((id, index) => ({ imageId: id, timeUs: null, id: `${id}-${index}` }));
  const isFixture = current?.evidenceClass === 'TEST_FIXTURE';
  const advanced = isFixture || workspaceMode === 'advanced';
  const activeJobs = detail?.jobs.filter(job => activeStatuses.has(job.status.toUpperCase())) ?? [];
  const canPlan = Boolean(detail?.sources.length && !activeJobs.length);
  const planApproved = approvalState?.projectId===current?.id && approvalState?.versionId===version?.id && approvalState?.planApproved===true;
  const canRender = Boolean(version && !activeJobs.length && planApproved);

  const updatePreviewPosition = (video: HTMLVideoElement) => {
    if (playerMode !== 'preview' || !version?.previewId || video.dataset.previewVersion !== version.id || !Number.isFinite(video.currentTime) || !Number.isFinite(video.duration)) return;
    setPreviewPosition({ versionId: version.id, timeUs: Math.floor(video.currentTime * 1_000_000), durationUs: Math.round(video.duration * 1_000_000) });
  };

  const capturePreviewTime = () => {
    const video = videoRef.current;
    if (playerMode !== 'preview' || !version?.previewId || !video || video.dataset.previewVersion !== version.id || video.readyState < 1 || !Number.isFinite(video.currentTime) || !Number.isFinite(video.duration) || video.currentTime >= video.duration) return null;
    video.pause();
    updatePreviewPosition(video);
    return Math.floor(video.currentTime * 1_000_000);
  };

  const seekPreview = (targetVersionId: string, timeUs: number) => {
    const target = versions.find(item => item.id === targetVersionId);
    if (!target?.previewId) return;
    const video = videoRef.current;
    if (playerMode === 'preview' && version?.id === targetVersionId && video?.dataset.previewVersion === targetVersionId && video.readyState >= 1) {
      video.pause(); video.currentTime = timeUs / 1_000_000; video.focus(); updatePreviewPosition(video);
      pendingPreviewSeek.current = null;
    } else {
      pendingPreviewSeek.current = { versionId: targetVersionId, timeUs };
      setPreviewPosition(null); setVersionId(targetVersionId); setPlayerMode('preview');
    }
  };

  const selectVersion = (targetVersionId: string) => {
    const target = versions.find(item => item.id === targetVersionId);
    if (!target) return;
    pendingPreviewSeek.current = null; pendingSourceSeek.current = null;
    setPreviewPosition(null); setVersionId(targetVersionId); setPlayerMode(target.previewId ? 'preview' : 'source');
  };

  const restoreVersion = (target: ReviewVersion) => {
    if (!current || !versions[0]) return;
    const projectId = current.id;
    const expectedLatestVersionId = versions[0].id;
    void run(`restore-${target.id}`, async () => {
      const restored = await api<Version>(`/api/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(target.id)}/restore`, { method: 'POST', body: JSON.stringify({ expectedLatestVersionId }) });
      if (selection.current === projectId) {
        setDetail(previous => previous?.project.id === projectId ? { ...previous, versions: [restored, ...previous.versions.filter(item => item.id !== restored.id)] } : previous);
        pendingPreviewSeek.current = null; setPreviewPosition(null); setVersionId(restored.id); setPlayerMode('source');
      }
      setNotice(`Version ${target.number} restored as draft version ${restored.number}. The new draft has no preview or approvals.`);
    });
  };

  const jumpToFrame = (timeUs: number | null) => {
    if (timeUs !== null && playerMode === 'source' && videoRef.current && videoRef.current.readyState >= 1) {
      videoRef.current.currentTime = timeUs / 1_000_000;
      videoRef.current.focus();
      pendingSourceSeek.current = null;
    } else pendingSourceSeek.current = timeUs;
    setPlayerMode('source');
  };

  const jobList = (jobs: Job[], empty: string) => jobs.length ? <div className="job-list">{jobs.map(job => <div className="job-row" key={job.id}>
    <div className={`job-icon ${activeStatuses.has(job.status.toUpperCase()) ? 'job-icon-active' : ''}`} aria-hidden>{label(job.type).charAt(0)}</div>
    <div className="job-main"><div className="job-name"><strong>{label(job.type)}</strong><Status value={job.status} /></div><p>{label(job.stage)} <span className="subtle-separator">·</span> Attempt {job.attempts}</p>
      {job.progress !== null && Number.isFinite(job.progress) && activeStatuses.has(job.status.toUpperCase()) && <progress max="1" value={Math.max(0, Math.min(1, job.progress))} aria-label={`${label(job.type)} progress`} />}
      {job.error ? <div className="job-error"><p>{jobFailureMessage(job.error)}</p><details><summary>Diagnostic code</summary><code>{messageOf(job.error)}</code></details></div> : null}
    </div>
    {activeStatuses.has(job.status.toUpperCase()) && <button className="button button-quiet button-small" disabled={Boolean(busy) || job.status.toUpperCase() === 'CANCELLING'} onClick={() => mutateJob(job, 'cancel')}>Cancel</button>}
    {resumableStatuses.has(job.status.toUpperCase()) && job.type.toUpperCase() === 'DIRECTOR' && <p className="field-hint" style={{maxWidth: 260, alignSelf: 'center'}}>A finished Director request cannot resume in place — only a newly claimed request may dispatch. Retry from the Director tab: “Prepare a fresh retry request”.</p>}
    {resumableStatuses.has(job.status.toUpperCase()) && job.type.toUpperCase() !== 'DIRECTOR' && <button className="button button-secondary" disabled={Boolean(busy)} onClick={() => mutateJob(job, 'resume')}>Resume</button>}
  </div>)}</div> : <p className="empty-inline">{empty}</p>;

  const themeSwitch = <div className="theme-switch" role="group" aria-label="Appearance">{(['light', 'dark'] as const).map(option => <button key={option} aria-pressed={theme === option} onClick={() => chooseTheme(option)}>{option === 'light' ? 'Light' : 'Dark'}</button>)}</div>;
  // ADR-031: an open real project is the full-screen editor workspace; Projects, Settings and Diagnostics stay one click away.
  // A reload on an open project: hold a quiet editor-coloured screen until the project loads, instead of flashing the projects shell.
  if (view === 'workspace' && selectedId && !current && loading) return <div className="ed-booting" aria-busy="true"><img className="boot-logo" src="/logo.svg" alt="" aria-hidden width={56} height={56} />Opening project…</div>;
  if (view === 'workspace' && current && !isFixture) return <div className="ed-app"><OwnerTimeHeartbeat request={api}/>
    {(error || notice) && <div className="ed-toasts">{error && <div className="message message-error" role="alert"><span>{error}</span><button onClick={() => setError(null)} aria-label="Dismiss error">×</button></div>}{notice && <div className="message message-notice" role="status"><span>{notice}</span><button onClick={() => setNotice(null)} aria-label="Dismiss notification">×</button></div>}</div>}
    <Suspense fallback={<div className="ed-booting" aria-busy="true">Opening project…</div>}>
    <Workspace key={current.id} project={{id: current.id, title: current.title, goal: current.goal}} sources={detail?.project.id === current.id ? detail.sources : []} request={api} onBack={() => setView('projects')} onChanged={() => void refresh(true, true)} onSidecar={importSidecar} sidecarBusy={busy === 'sidecar'}
      menu={<nav className="ed-menu" aria-label="Main navigation">{navigation.filter(item => item.id !== 'workspace').map(item => <button key={item.id} className="ed-link" onClick={() => setView(item.id)}>{item.label}</button>)}{themeSwitch}</nav>} /></Suspense>
  </div>;

  return <div className="app-shell"><OwnerTimeHeartbeat request={api}/>
    <a className="skip-link" href="#main-content">Skip to content</a>
    <aside className="sidebar" aria-label="Main navigation">
      <button className="brand" onClick={() => setView('projects')} aria-label="Algonney Video Factory home"><img className="brand-mark" src="/logo.svg" alt="" aria-hidden width={30} height={30} /><span className="brand-text"><strong>Algonney</strong><small>Video Factory</small></span></button>
      <nav>{navigation.map(item => <button key={item.id} className={`nav-item ${view === item.id ? 'nav-active' : ''}`} onClick={() => setView(item.id)} aria-current={view === item.id ? 'page' : undefined}><span>{item.label}</span></button>)}</nav>
      <div className="sidebar-footer"><span className={`connection-dot ${connected ? 'online' : ''}`} /><span>{loading ? 'Opening local session' : connected ? 'Local application connected' : 'Local connection interrupted'}</span></div>
    </aside>

    <div className="main-shell">
      <header className="topbar"><div className="breadcrumb">Video Factory <span className="breadcrumb-sep" aria-hidden>/</span><span>{navigation.find(item => item.id === view)?.label}</span>{view === 'workspace' && current && <><span className="breadcrumb-sep" aria-hidden>/</span><span className="breadcrumb-project">{current.title}</span></>}</div><div className="topbar-actions"><div className="theme-switch" role="group" aria-label="Appearance">{(['light', 'dark'] as const).map(option => <button key={option} aria-pressed={theme === option} onClick={() => chooseTheme(option)}>{option === 'light' ? 'Light' : 'Dark'}</button>)}</div></div></header>
      <main id="main-content" tabIndex={-1}>
        {error && <div className="message message-error" role="alert"><span>{error}</span><button onClick={() => setError(null)} aria-label="Dismiss error">×</button></div>}
        {notice && <div className="message message-notice" role="status"><span>{notice}</span><button onClick={() => setNotice(null)} aria-label="Dismiss notification">×</button></div>}
        {!loading && !connected && <div className="connection-warning"><span>Some local data could not be refreshed. Displayed information may be out of date.</span><button className="text-button" onClick={() => void refresh(true)}>Retry connection</button></div>}

        {view === 'projects' && <>
          <div className="page-heading"><div><h1>Projects</h1><p>Upload a recording and turn it into a finished, narrated video.</p></div><span className="workspace-count">{loading ? 'Loading projects…' : `${projects.length} ${projects.length === 1 ? 'project' : 'projects'}`}</span></div>
          <div className="projects-layout">
            <section className="projects-section" aria-labelledby="projects-title"><div className="section-heading"><h2 id="projects-title">Your projects</h2><button className="button button-secondary" onClick={() => void refresh(true)} disabled={Boolean(busy)}>Refresh</button></div>
              {loading ? <div className="empty-projects"><img className="boot-logo" src="/logo.svg" alt="" aria-hidden width={56} height={56} /><h3>Opening your workspace</h3><p>Reading projects from this computer.</p></div> : projects.length ? <ProjectGrid projects={projects} request={api} onOpen={id => {const project = projects.find(p => p.id === id); if (project) void selectProject(project);}} /> : <div className="empty-projects"><span className="empty-glyph" aria-hidden>0</span><h3>No projects yet</h3><p>Create a project, upload your recording and press Produce.</p><button className="button button-secondary" onClick={() => document.getElementById('project-title')?.focus()}>Create your first project →</button></div>}
              </section>
            <aside className="new-project-panel"><h2>New project</h2><p>Just give it a name. You can add the goal later from inside the project.</p><form onSubmit={createProject}><label htmlFor="project-title">Project name</label><input id="project-title" value={title} onChange={event => setTitle(event.target.value)} placeholder="e.g. Introducing the strategy builder" maxLength={120} required autoFocus /><p className="field-hint">Arabic and English names are welcome.</p><button className="button button-primary full-width" type="submit" disabled={Boolean(busy) || !title.trim()}>{busy === 'create' ? 'Creating project…' : 'Create project →'}</button></form><div className="privacy-note"><p>Recordings stay on this computer until you press Produce.</p></div><VideosFolder request={api} /></aside>
          </div>
        </>}

        {view === 'workspace' && (!current ? <div className="no-selection"><span className="empty-glyph" aria-hidden>—</span><h1>No project open</h1><p>Choose a project to make its video.</p><button className="button button-primary" onClick={() => setView('projects')}>Choose a project →</button></div> : <>
          <div className="page-heading workspace-heading"><div><button className="back-link" onClick={() => setView('projects')}>‹ All projects</button><h1>{current.title}</h1>{current.goal && <p>{current.goal}</p>}</div></div>
          {isFixture ? <div className="fixture-banner"><span><strong>Test project</strong> This synthetic test project cannot be produced. Open or create a project with your own recording.</span></div>
           : null}
        </>)}

        {view === 'settings' && <div className="settings-simple">
          {/* Settings: four plain tabs; every working control kept, rarely used ones folded under Advanced. */}
          <div className="page-heading"><div><h1>Settings</h1><p>Connect your AI, set your brand, and keep your work safe.</p></div></div>
          <nav className="settings-tabs" role="tablist" aria-label="Settings sections">{([['providers','AI & Models'],['brand','Brand'],['capture','Recorder'],['ops','Backup & storage']] as const).map(([key,name])=><button key={key} role="tab" aria-selected={settingsTab===key} onClick={()=>setSettingsTab(key)}>{name}</button>)}</nav>
          {/* Settings cleanup: ONE "AI & Models" page (connected providers, add a provider, who does each job, budget, advanced). */}
          <div className="settings-pane" hidden={settingsTab!=="providers"}>{settingsTab==="providers"&&<AiPage request={api} projects={projects} onChanged={()=>void refresh(true)}/>}</div>
          <div className="settings-pane" hidden={settingsTab!=="brand"}>
            <BrandSettings request={api} onChanged={()=>void refresh(true)}/>
          </div>
          <div className="settings-pane" hidden={settingsTab!=="capture"}><CaptureSettings projects={projects} request={api} /></div>
          <div className="settings-pane" hidden={settingsTab!=="ops"}><OperationsSettings projects={projects} request={api}/></div>
        </div>}

        {view === 'diagnostics' && <Suspense fallback={null}><DiagnosticsPage data={diagnostics} request={api} busy={Boolean(busy)} projects={projects} onProjectsDeleted={ids => { setProjects(list => list.filter(p => !ids.includes(p.id))); if (selection.current && ids.includes(selection.current)) { selection.current = null; setSelectedId(null); setDetail(null); } }} onRefresh={() => void refresh(true)} onJob={(job, action) => mutateJob(job, action)} onOpenSettings={() => {setView('settings'); setSettingsTab('providers');}} /></Suspense>}
      </main>
    </div>
  </div>;
}
