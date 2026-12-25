import {useMemo, useState} from 'react';
import WorkflowInspector from './WorkflowInspector';
import {jobFailureMessage} from './job-errors';

export type DiagnosticsJob = {id: string; projectId?: string; type: string; status: string; stage: string; attempts: number; error: unknown; progress: number | null; diagnostic?: string; projectTitle?: string | null; evidenceClass?: string | null; startedAt?: string; finishedAt?: string; wallTimeMs?: number};
export type DiagnosticsData = {jobs: DiagnosticsJob[]; storage: {bytes: number}; build: string; dataRoot: string; checks: unknown};
type Check = {id: string; label: string; status: string; detail: string};
type Entry = {job: DiagnosticsJob; count: number; resolved: boolean};
type Group = {projectId: string; title: string; test: boolean; entries: Entry[]; latest: string};
type Tab = 'attention' | 'running' | 'history';
type Request = <T>(path: string, init?: RequestInit) => Promise<T>;
export type DiagnosticsProject = {id: string; title: string; createdAt: string; sourceCount: number; evidenceClass: string};

const ACTIVE = new Set(['QUEUED', 'RUNNING', 'PENDING', 'CANCELLING', 'RETRYING']);
const STOPPED = new Set(['CANCELLED', 'FAILED', 'FAILED_RETRYABLE', 'PAUSED', 'INTERRUPTED']);
const JOB_NAMES: Record<string, string> = {IMPORT: 'Import recording', ANALYZE: 'Screen analysis', REVIEWED_EVIDENCE: 'Frames for the Director', DIRECTOR: 'Director plan', RENDER: 'Render preview', QA_MEDIA: 'Quality check', PRODUCTION_AUDIO: 'Voice and music mix', MUSIC_ACQUIRE: 'Music download', DELIVERY_PREVIEW: 'Delivery preview', DELIVERY_EXPORT: 'Final export'};
const words = (value: string) => value.toLowerCase().replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
const jobName = (type: string) => JOB_NAMES[type.toUpperCase()] ?? (/FIXTURE/.test(type) ? 'Test fixture' : words(type));
const tone = (status: string) => {const s = status.toUpperCase(); return /FAIL|ERROR/.test(s) ? 'danger' : /BLOCK|UNAVAILABLE|MISSING|LOCKED|PAUSED|INTERRUPTED/.test(s) ? 'warning' : /^(SUCCEEDED|PASS|PASSED|VERIFIED|TOOLS_VERIFIED|LIVE_PROOF_CURRENT|READY|OWNER_APPROVED|RIGHTS_RECORDED)$/.test(s) ? 'success' : ACTIVE.has(s) ? 'active' : 'neutral';};
const Pill = ({value, text}: {value: string; text?: string}) => <span className={`status status-${tone(value)}`}><span />{text ?? words(value)}</span>;
const bytes = (n: number) => n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`;
const took = (ms?: number) => {if (!ms || ms < 0) return null; const s = Math.round(ms / 1000); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} s` : ''}`.trim();};
const when = (iso?: string) => {
  if (!iso) return null; const d = new Date(iso); if (Number.isNaN(d.getTime())) return null;
  const today = new Date(), yesterday = new Date(today.getTime() - 86_400_000), time = d.toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
  return d.toDateString() === today.toDateString() ? `Today ${time}` : d.toDateString() === yesterday.toDateString() ? `Yesterday ${time}` : `${d.toLocaleDateString([], {month: 'short', day: 'numeric'})} ${time}`;
};

/** Groups jobs by project (newest first). A stopped job is "resolved" when a newer job of the same kind in the same project
 * succeeded; consecutive identical results (same kind, status and error) collapse into one row with a count. */
function groupJobs(jobs: DiagnosticsJob[]): Group[] {
  const groups = new Map<string, Group>();
  for (const job of jobs) {
    const key = job.projectId ?? 'none';
    let group = groups.get(key);
    if (!group) groups.set(key, group = {projectId: key, title: job.projectTitle ?? 'Unnamed project', test: job.evidenceClass === 'TEST_FIXTURE', entries: [], latest: job.finishedAt ?? job.startedAt ?? ''});
    const status = job.status.toUpperCase(), resolved = STOPPED.has(status) && group.entries.some(e => e.job.type === job.type && e.job.status.toUpperCase() === 'SUCCEEDED');
    const last = group.entries.at(-1);
    if (last && last.job.type === job.type && last.job.status === job.status && String(last.job.error ?? '') === String(job.error ?? '') && !ACTIVE.has(status)) {last.count++; continue;}
    group.entries.push({job, count: 1, resolved});
  }
  return [...groups.values()];
}

export default function DiagnosticsPage({data, request, busy, onRefresh, onJob, onOpenSettings, projects = [], onProjectsDeleted}: {data: DiagnosticsData | null; request: Request; busy: boolean; onRefresh: () => void; onJob: (job: DiagnosticsJob, action: 'cancel' | 'resume') => void; onOpenSettings: () => void; projects?: DiagnosticsProject[]; onProjectsDeleted?: (ids: string[]) => void}) {
  const [showTests, setShowTests] = useState(false);
  const all = data?.jobs ?? [];
  const groups = useMemo(() => groupJobs(all).filter(g => showTests || !g.test), [all, showTests]);
  const testCount = useMemo(() => groupJobs(all).filter(g => g.test).length, [all]);
  const entries = groups.flatMap(g => g.entries.map(e => ({...e, group: g})));
  const running = entries.filter(e => ACTIVE.has(e.job.status.toUpperCase()));
  const attention = entries.filter(e => STOPPED.has(e.job.status.toUpperCase()) && !e.resolved);
  const succeeded = entries.reduce((n, e) => n + (e.job.status.toUpperCase() === 'SUCCEEDED' ? e.count : 0), 0);
  const [tab, setTab] = useState<Tab | null>(null);
  const current: Tab = tab ?? (running.length ? 'running' : attention.length ? 'attention' : 'history');
  const checks = Array.isArray(data?.checks) ? data.checks as Check[] : [];
  const problems = checks.filter(c => ['danger', 'warning'].includes(tone(c.status)));

  const row = ({job, count, resolved}: Entry, withProject?: string) => {
    const status = job.status.toUpperCase(), active = ACTIVE.has(status), stopped = STOPPED.has(status), meta = [withProject, when(job.finishedAt ?? job.startedAt), took(job.wallTimeMs), job.attempts > 1 ? `${job.attempts} attempts` : null, active ? words(job.stage) : null].filter(Boolean);
    return <li className="diag-job" key={job.id}>
      <div className="diag-job-main">
        <div className="diag-job-title"><strong>{jobName(job.type)}</strong>{count > 1 && <span className="diag-count" title={`${count} identical results in a row`}>×{count}</span>}<Pill value={resolved ? 'RESOLVED' : job.status} text={resolved ? 'Fixed by a later run' : undefined} /></div>
        {meta.length > 0 && <p className="diag-job-meta">{meta.join(' · ')}</p>}
        {active && job.progress !== null && Number.isFinite(job.progress) && <progress max="1" value={Math.max(0, Math.min(1, job.progress))} aria-label={`${jobName(job.type)} progress`} />}
        {stopped && !resolved && job.error ? <div className="job-error"><p>{jobFailureMessage(job.error)}</p><details><summary>Technical detail</summary><code>{String(job.error)}{job.diagnostic ? ` — ${job.diagnostic}` : ''}</code></details></div> : null}
        {stopped && resolved && job.error ? <details className="diag-resolved"><summary>What failed</summary><code>{String(job.error)}{job.diagnostic ? ` — ${job.diagnostic}` : ''}</code></details> : null}
      </div>
      {active && <button className="button button-quiet button-small" disabled={busy || status === 'CANCELLING'} onClick={() => onJob(job, 'cancel')}>Cancel</button>}
      {stopped && !resolved && job.type.toUpperCase() !== 'DIRECTOR' && <button className="button button-secondary button-small" disabled={busy} onClick={() => onJob(job, 'resume')}>Resume</button>}
    </li>;
  };
  const flat = (list: Array<Entry & {group: Group}>, empty: string) => list.length ? <ul className="diag-jobs">{list.map(e => row(e, e.group.title))}</ul> : <p className="empty-inline">{empty}</p>;

  return <>
    <div className="page-heading"><div><h1>Diagnostics</h1><p>What the app is doing, what needs your attention and how much space it uses.</p></div><button className="button button-secondary" disabled={busy} onClick={onRefresh}>Refresh</button></div>

    <div className="diag-summary">
      <button className={`diag-stat ${current === 'running' ? 'diag-stat-on' : ''}`} onClick={() => setTab('running')}><span>Running now</span><strong>{running.length}</strong></button>
      <button className={`diag-stat ${current === 'attention' ? 'diag-stat-on' : ''} ${attention.length ? 'diag-stat-bad' : ''}`} onClick={() => setTab('attention')}><span>Needs attention</span><strong>{attention.length}</strong></button>
      <button className={`diag-stat ${current === 'history' ? 'diag-stat-on' : ''}`} onClick={() => setTab('history')}><span>Completed</span><strong>{succeeded}</strong></button>
      <div className="diag-stat"><span>Storage used</span><strong>{data ? bytes(data.storage.bytes) : '—'}</strong></div>
    </div>

    <section className="surface diag-section">
      <div className="section-heading"><h2>{current === 'running' ? 'Running now' : current === 'attention' ? 'Needs attention' : 'History by project'}</h2>
        {testCount > 0 && <label className="diag-toggle"><input type="checkbox" checked={showTests} onChange={e => setShowTests(e.target.checked)} /> Show test projects ({testCount})</label>}</div>
      {current === 'running' && flat(running, 'Nothing is running right now.')}
      {current === 'attention' && flat(attention, 'Nothing needs attention. Failures that a later run fixed are listed under Completed.')}
      {current === 'history' && (groups.length ? <div className="diag-groups">{groups.map((g, index) => <details key={g.projectId} className="diag-group" open={index === 0}>
        <summary><strong>{g.title}</strong>{g.test && <span className="diag-tag">Test</span>}<span className="small-muted">{g.entries.reduce((n, e) => n + e.count, 0)} jobs{g.latest ? ` · last ${when(g.latest)}` : ''}</span></summary>
        <ul className="diag-jobs">{g.entries.map(e => row(e))}</ul>
      </details>)}</div> : <p className="empty-inline">No jobs yet. Create a project and import a recording to begin.</p>)}
    </section>

    <ProjectsManager projects={projects} request={request} busy={busy} onDeleted={ids => {onProjectsDeleted?.(ids); onRefresh();}} />

    <section className="surface diag-section">
      <div className="section-heading"><h2>System checks</h2><button className="button button-quiet button-small" onClick={onOpenSettings}>Full details in Settings</button></div>
      {!checks.length ? <p className="empty-inline">No check results reported yet.</p> : problems.length ? <ul className="diag-checks">{problems.map(c => <li key={c.id}><div><strong>{c.label}</strong><p>{c.detail}</p></div><Pill value={c.status} /></li>)}</ul> : <p className="empty-inline">All {checks.length} checks look fine.</p>}
      {problems.length > 0 && problems.length < checks.length && <p className="small-muted diag-note">{checks.length - problems.length} other checks look fine.</p>}
    </section>

    <details className="surface diag-advanced"><summary>Advanced</summary>
      <dl className="diag-facts"><div><dt>Version</dt><dd className="mono">{data?.build ?? '—'}</dd></div><div><dt>Data folder</dt><dd className="mono">{data?.dataRoot ?? '—'}</dd></div><div><dt>Live log</dt><dd><code>npm run logs</code></dd></div></dl>
      <details className="diag-inner"><summary>Workflow catalogue and contracts</summary><WorkflowInspector request={request} /></details>
    </details>
  </>;
}

/** Owner removes old projects: tick some and delete them, or delete them all. Each project's versions, jobs and unused recordings go with it. */
function ProjectsManager({projects, request, busy, onDeleted}: {projects: DiagnosticsProject[]; request: Request; busy: boolean; onDeleted: (ids: string[]) => void}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [working, setWorking] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const live = picked.size ? [...picked].filter(id => projects.some(p => p.id === id)) : [];
  const allPicked = projects.length > 0 && live.length === projects.length;
  const toggle = (id: string) => setPicked(prev => {const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next;});
  const remove = async (ids: string[]) => {
    if (!ids.length) return;
    const label = ids.length === projects.length ? `all ${ids.length} projects` : ids.length === 1 ? `"${projects.find(p => p.id === ids[0])?.title ?? 'this project'}"` : `${ids.length} projects`;
    if (!window.confirm(`Delete ${label}? Their versions, jobs and recordings are removed from this computer. This cannot be undone.`)) return;
    setWorking(true); setResult(null);
    const done: string[] = [], failed: string[] = [];
    for (const id of ids) {
      try {await request(`/api/projects/${encodeURIComponent(id)}`, {method: 'DELETE'}); done.push(id);}
      catch (e) {failed.push(`${projects.find(p => p.id === id)?.title ?? id}: ${e instanceof Error ? e.message : 'could not delete'}`);}
    }
    setPicked(new Set()); setWorking(false);
    setResult(`${done.length} deleted${failed.length ? ` · ${failed.length} kept — ${failed.join('; ')}` : ''}`);
    if (done.length) onDeleted(done);
  };
  return <section className="surface diag-section">
    <div className="section-heading"><h2>Projects ({projects.length})</h2>
      <div className="diag-project-actions">
        <button className="button button-secondary button-small" disabled={busy || working || !live.length} onClick={() => void remove(live)}>{working ? 'Deleting…' : `Delete selected${live.length ? ` (${live.length})` : ''}`}</button>
        <button className="button button-danger button-small" disabled={busy || working || !projects.length} onClick={() => void remove(projects.map(p => p.id))}>Delete all</button>
      </div></div>
    {result && <p className="small-muted diag-note">{result}</p>}
    {!projects.length ? <p className="empty-inline">No projects.</p> : <ul className="diag-projects">
      <li className="diag-project diag-project-head"><label><input type="checkbox" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(projects.map(p => p.id)))} /> Select all</label></li>
      {projects.map(p => <li key={p.id} className="diag-project"><label><input type="checkbox" checked={picked.has(p.id)} onChange={() => toggle(p.id)} /><strong>{p.title}</strong>{p.evidenceClass === 'TEST_FIXTURE' && <span className="diag-tag">Test</span>}<span className="small-muted">{when(p.createdAt) ?? ''} · {p.sourceCount} {p.sourceCount === 1 ? 'recording' : 'recordings'}</span></label>
        <button className="button button-quiet button-small" disabled={busy || working} onClick={() => void remove([p.id])}>Delete</button></li>)}
    </ul>}
  </section>;
}
