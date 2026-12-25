// Live backend debug log in plain language. Follows, read-only:
//   • the app database — events, background jobs, Director requests, productions, automatic QA
//   • <data>/logs/server.log — the server's own output and errors (written by `npm run dev`)
//   • the server's health endpoint — reports when the server stops answering
// Errors are red (✗ ERROR), warnings yellow (! WARN); a count of both is shown in the one-minute heartbeat and on exit.
// Usage: npm run logs            recent history + live
//        npm run logs -- --all   full history
//        npm run logs -- --raw   also print each event's raw data
process.removeAllListeners('warning');
const {DatabaseSync} = await import('node:sqlite');
const {join} = await import('node:path');
const {homedir} = await import('node:os');
const {existsSync, statSync, openSync, readSync, closeSync} = await import('node:fs');
const dataRoot = process.env.AVF_DATA_DIR ?? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'AlgonneyVideoFactory');
const port = Number(process.env.AVF_PORT ?? 4317);
const db = new DatabaseSync(join(dataRoot, 'app.sqlite'), {readOnly: true});
const ALL = process.argv.includes('--all'), RAW = process.argv.includes('--raw');
const tty = process.stdout.isTTY, c = (code, s) => tty ? `\x1b[${code}m${s}\x1b[0m` : s;
const dim = s => c(90, s), bold = s => c(1, s), red = s => c(31, s), green = s => c(32, s), yellow = s => c(33, s), blue = s => c(34, s), magenta = s => c(35, s), cyan = s => c(36, s);
const clock = iso => (iso ? new Date(iso) : new Date()).toLocaleTimeString();
const dur = ms => ms == null ? '' : ms < 1000 ? `${ms} ms` : ms < 90_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)} min ${Math.round(ms % 60000 / 1000)} s`;
const num = n => n == null ? '?' : Number(n).toLocaleString();
const has = name => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const titles = new Map();
const project = id => {if (!id) return ''; if (!titles.has(id)) {const row = db.prepare('SELECT json FROM projects WHERE id=?').get(id); titles.set(id, row ? JSON.parse(row.json).title : id.slice(0, 8));} return titles.get(id);};
let lastPrint = Date.now(), errors = 0, warnings = 0, live = false;
const out = (at, label, text, projectId) => {lastPrint = Date.now(); console.log(`${dim(clock(at))} ${label} ${text}${projectId ? ' ' + dim(`[${project(projectId)}]`) : ''}`);};
const info = (at, label, text, projectId) => out(at, label, text, projectId);
const error = (at, source, text, projectId) => {if (live) errors++; out(at, red(`✗ ERROR ${source}`.padEnd(16)), red(text), projectId);};
const warn = (at, source, text, projectId) => {if (live) warnings++; out(at, yellow(`! WARN  ${source}`.padEnd(16)), text, projectId);};
const detail = text => console.log(`${' '.repeat(12)}${dim('↳')} ${text}`);
const L = {event: yellow('EVENT'.padEnd(16)), job: green('JOB'.padEnd(16)), dir: magenta('DIRECTOR'.padEnd(16)), prod: blue('PRODUCE'.padEnd(16)), qa: cyan('CHECKS'.padEnd(16)), srv: dim('SERVER'.padEnd(16))};

// ── Audit events: one plain sentence each ────────────────────────────────────────────────────────────────────────────
const EVENTS = {
  PROJECT_CREATED: d => `New project created (${d.evidenceClass === 'TEST_FIXTURE' ? 'test project' : 'your own recording'}).`,
  DELEGATED_AGENT_ACTION: d => `An assistant acted for you: ${d.method} ${String(d.route).replace(/[0-9a-f-]{36}/g, '…')} (${d.agent}).`,
  NATIVE_LIVE_PROOF_ATTEMPT: d => d.status === 'PASSED' ? `${d.provider} live test passed — it can be used as the Director.` : `${d.provider} live test ${String(d.status).toLowerCase()}: ${d.code}.`,
  NATIVE_LIVE_PROOF_RECORDED: d => `${d.provider} connection recorded; valid until ${clock(d.expiresAt)}.`,
  NATIVE_AUTHORITY_REVOKED: () => 'A Director connection was revoked.',
  LOCAL_ANALYSIS_COMPLETE: d => `Recording analysed on this computer (${d.imageCount} sample images, nothing sent out).`,
  PRIVACY_POLICY_APPROVED: d => `Privacy review recorded (${d.actorKind === 'OWNER' ? 'you' : 'test'}) — frames can now be prepared.`,
  WORKSPACE_DEFAULT_NO_MASKING: () => 'Privacy: nothing needs hiding (workspace setting), recorded automatically.',
  SOURCE_RIGHTS_FROM_WORKSPACE_POLICY: () => 'Recording marked as yours to edit (your one-time workspace setting).',
  WORKSPACE_POLICY_CHANGED: d => `Workspace settings changed: own recordings ${d.ownerRecordings ? 'on' : 'off'}.`,
  WORKSPACE_PROVIDER_REMEMBERED: d => `${d.provider}${d.model ? ` (${d.model})` : ''} remembered for this workspace.`,
  AUTO_EVIDENCE_PREPARED: d => d.extension ? `Preparing ${d.frames} frames including the extra ones the Director asked for.` : `Preparing ${d.frames} still frames covering ${d.scenes} scenes of the recording (stays on this computer).`,
  SANITIZED_EVIDENCE_PREPARED: d => `Frame set ready: ${d.artifactCount} images saved locally (nothing sent yet).`,
  EVIDENCE_EGRESS_APPROVED: d => `You allowed ${d.provider} to see this frame set.`,
  EVIDENCE_CONSENT_REVOKED: d => `Sharing with ${d.provider} withdrawn.`,
  AUTO_PRODUCE_SHARING_AUTHORIZED: d => `Produce pressed: ${d.frames} frames will go to ${d.provider}${d.model ? ` (${d.model})` : ''} to plan the edit.`,
  AUTO_EXTENSION_SHARING_AUTHORIZED: d => `You allowed ${d.provider} to see extra frames for ${d.sceneIds?.length ?? 'some'} scene(s).`,
  AUTO_PRODUCTION_AUTHORIZED: d => `Production started with ${d.provider}${d.model ? ` · ${d.model}` : ''} · effort ${d.effort ?? 'model default'}${d.parentRunId ? ' · applying your requested changes' : ''}. Preview only — nothing is published.`,
  DIRECTOR_PROVIDER_POLICY: d => `Director settings saved: effort ${d.reasoningEffort ?? 'model default'}.`,
  DIRECTOR_RESPONSE_VALIDATED: d => `The Director's ${String(d.responseType).toLowerCase().replace(/_/g, ' ')} passed validation${d.versionId ? ' and became a new edit version' : ''}.`,
  TTS_PLANNING_NARRATION_MEASURED: d => `Narration measured so the timeline fits the real voice length${d.segments ? ` (${d.segments} lines)` : ''}.`,
  TTS_NARRATION_GENERATED: d => `Narration voice generated${d.segments ? ` for ${d.segments} lines` : ''}.`,
  OWNER_STANDING_PREVIEW_RENDER: d => `Preview render authorised by your Produce press${d.attempt ? ` (retry ${d.attempt})` : ''}.`,
  STANDING_PREVIEW_AUTHORIZATION_APPLIED: () => 'Your Produce press covers rendering this preview.',
  AUTO_PRODUCTION_PREVIEW_READY: d => `Preview ready to watch (${d.directorCalls} Director call${d.directorCalls === 1 ? '' : 's'}). Nothing was published.`,
  OWNER_MIX_REVIEW: () => 'You listened to the sound mix.',
  EXPLICIT_APPROVAL_RECORDED: d => `Approval recorded${d.scope ? ` (${String(d.scope).toLowerCase()})` : ''}.`,
  MUSIC_MEASURED: () => 'A music track was measured (length and loudness).',
  MUSIC_ACQUIRED: () => 'A music track was added to the project.',
  TTS_SETTINGS_SAVED: () => 'Voice settings saved.',
  TTS_TEST_VOICE: () => 'A voice test was played.',
  BACKUP_READY: () => 'A backup finished.',
};
const PROBLEM = /FAILED|BLOCKED|CLEANUP_REQUIRED|UNAVAILABLE|WRITE_FAILED|REVOKED/;
const humanize = kind => String(kind).toLowerCase().replace(/_/g, ' ').replace(/^./, s => s.toUpperCase());
const brief = d => Object.entries(d ?? {}).filter(([k, v]) => !/id$|Id$|hash|sha|Hash/.test(k) && v != null && typeof v !== 'object').slice(0, 5).map(([k, v]) => `${k} ${v}`).join(' · ');
let lastAudit = ALL ? 0 : Math.max(0, Number(db.prepare('SELECT COALESCE(MAX(rowid),0) AS n FROM audit_log').get().n) - 12);
/** Repeated events in a row (one per narration line, …) are summarised once instead of printed n times. */
const GROUPED = {
  TTS_NARRATION_GENERATED: list => {const made = list.filter(d => d.source !== 'REUSED').length, chars = list.reduce((n, d) => n + (d.characters ?? 0), 0), d = list[0];
    return `Voice generated for ${list.length} narration line${list.length === 1 ? '' : 's'} (${chars} characters) with ${d.provider} · ${d.model}${made < list.length ? ` — ${list.length - made} reused from earlier` : ''}.`;},
  TTS_PLANNING_NARRATION_MEASURED: list => {const secs = list.reduce((n, d) => n + (d.durationUs ?? 0), 0) / 1e6, d = list[0];
    return `Measured ${list.length} narration line${list.length === 1 ? '' : 's'} with ${d.provider} · ${d.model}: ${secs.toFixed(1)} s of speech in total, so the edit fits the real voice.`;},
};
function watchEvents() {
  const rows = db.prepare('SELECT rowid,created_at,kind,json FROM audit_log WHERE rowid>? ORDER BY rowid').all(lastAudit);
  for (let i = 0; i < rows.length;) {
    const row = rows[i], batch = [];
    for (; i < rows.length && rows[i].kind === row.kind; i++) {let d = {}; try {d = JSON.parse(rows[i].json);} catch {} if (batch.length && d.projectId !== batch[0].projectId) break; batch.push(d);}
    lastAudit = Number(rows[i - 1].rowid); const d = batch[0];
    let text = GROUPED[row.kind] ? GROUPED[row.kind](batch) : EVENTS[row.kind] ? EVENTS[row.kind](d) : `${humanize(row.kind)}${brief(d) ? ` — ${brief(d)}` : ''}.`;
    if (batch.length > 1 && !GROUPED[row.kind]) text += ` ${dim(`(×${batch.length})`)}`;
    if (PROBLEM.test(row.kind) && row.kind !== 'NATIVE_AUTHORITY_REVOKED' && row.kind !== 'EVIDENCE_CONSENT_REVOKED') error(row.created_at, 'event', text, d.projectId);
    else if (row.kind === 'NATIVE_LIVE_PROOF_ATTEMPT' && d.status !== 'PASSED') error(row.created_at, 'event', text, d.projectId);
    else info(row.created_at, L.event, text, d.projectId);
    if (RAW) for (const x of batch) detail(dim(JSON.stringify(x)));
  }
}

// ── Jobs: what each background job does; retries, pauses and stalls ─────────────────────────────────────────────────
const JOBS = {IMPORT: 'Importing the recording', ANALYZE: 'Analysing the recording', REVIEWED_EVIDENCE: 'Preparing the frame set', DIRECTOR: 'Director planning', RENDER: 'Rendering the video', QA: 'Checking the rendered video', PRODUCTION_AUDIO: 'Mixing narration and music', TTS: 'Generating the voice', DELIVERY_EXPORT: 'Exporting', DELIVERY_PREVIEW: 'Preparing a platform version'};
const jobName = t => JOBS[t] ?? humanize(t);
const jobs = new Map();
function watchJobs(initial) {
  for (const row of db.prepare('SELECT json FROM jobs').all()) {
    const j = JSON.parse(row.json), s = String(j.status).toUpperCase(), pct = j.progress == null ? null : Math.floor(j.progress * 4) * 25;
    let p = jobs.get(j.id);
    if (!p) {
      p = {s, stage: j.stage, pct, attempts: j.attempts, started: s === 'RUNNING' ? Date.now() : null, stageAt: Date.now(), stallWarned: false}; jobs.set(j.id, p);
      if (initial) {if (s === 'RUNNING') info(null, L.job, `${jobName(j.type)} — in progress: ${j.stage}`, j.projectId); else if (ALL && s === 'FAILED') error(null, 'job', `${jobName(j.type)} failed at "${j.stage}": ${j.error ?? 'no error text'}`, j.projectId); continue;}
      p.s = null;
    }
    if (j.attempts > (p.attempts ?? 0) && p.attempts) warn(null, 'job', `${jobName(j.type)} is retrying (attempt ${j.attempts})${j.error ? ` after: ${j.error}` : ''}`, j.projectId);
    p.attempts = j.attempts;
    if (p.s !== s) {
      if (s === 'RUNNING') {p.started = Date.now(); info(null, L.job, `${jobName(j.type)} started — ${j.stage}`, j.projectId);}
      else if (s === 'SUCCEEDED') info(null, L.job, `${green('✓')} ${jobName(j.type)} finished${p.started ? ` in ${dur(Date.now() - p.started)}` : ''}`, j.projectId);
      else if (s === 'FAILED') error(null, 'job', `${jobName(j.type)} failed at "${j.stage}": ${String(j.error ?? 'no error text').slice(0, 600)}`, j.projectId);
      else if (s === 'QUEUED') info(null, L.job, `${jobName(j.type)} queued — waiting for the worker`, j.projectId);
      else if (s === 'PAUSED') warn(null, 'job', `${jobName(j.type)} paused at "${j.stage}"${j.error ? `: ${j.error}` : ''}`, j.projectId);
      else if (s === 'CANCELLED') warn(null, 'job', `${jobName(j.type)} cancelled`, j.projectId);
      else info(null, L.job, `${jobName(j.type)} ${s.toLowerCase()} — ${j.stage}`, j.projectId);
      p.s = s; p.stage = j.stage; p.pct = pct; p.stageAt = Date.now(); continue;
    }
    if (s !== 'RUNNING') continue;
    if (p.stage !== j.stage) {detail(`${jobName(j.type)}: ${j.stage}${j.progress != null ? ` (${Math.round(j.progress * 100)}%)` : ''}`); p.stage = j.stage; p.pct = pct; p.stageAt = Date.now(); p.stallWarned = false; lastPrint = Date.now();}
    else if (pct != null && pct !== p.pct) {detail(`${jobName(j.type)}: ${Math.round(j.progress * 100)}% done`); p.pct = pct; p.stageAt = Date.now(); lastPrint = Date.now();}
    const leaseGone = j.leaseUntil && Date.parse(j.leaseUntil) < Date.now() - 30_000, quiet = Date.now() - p.stageAt > 15 * 60_000;
    if (!p.stallWarned && (leaseGone || quiet)) {p.stallWarned = true; warn(null, 'job', `${jobName(j.type)} may be stuck: ${leaseGone ? 'its worker lease expired' : 'no progress for 15 minutes'} at "${j.stage}"`, j.projectId);}
  }
}

// ── Director requests: calls, tokens, repairs, validation problems ───────────────────────────────────────────────────
const directors = new Map();
function planSummary(r) {
  const p = r.response; if (!p) return null;
  if (p.type === 'CREATIVE_PLAN') {const kept = p.scenes.filter(s => s.action !== 'REMOVE').length, cut = p.scenes.length - kept, voiced = p.scenes.filter(s => s.narration).length, fx = p.scenes.reduce((n, s) => n + (s.emphasis?.length ?? 0), 0);
    return `Plan "${p.title}": ${kept} scenes kept${cut ? `, ${cut} cut` : ''}, ${voiced} narrated, ${fx} zoom/highlight effects, ${p.music?.length ?? 0} music section(s), pacing ${String(p.pacing).toLowerCase()}.`;}
  if (p.type === 'EVIDENCE_EXTENSION') return `The Director wants a closer look at ${p.sceneIds.length} scene(s): "${p.reason}"`;
  return `${humanize(p.type)} returned.`;
}
function watchDirector(initial) {
  if (!has('director_runs')) return;
  for (const row of db.prepare('SELECT json FROM director_runs').all()) {
    const r = JSON.parse(row.json), calls = r.checkpoint?.callLog ?? [], key = `${r.status}|${calls.length}|${calls.at(-1)?.durationMs ?? ''}`;
    const prev = directors.get(r.id); if (prev === key) continue; directors.set(r.id, key);
    if (!prev && initial && !['RUNNING', 'SENT', 'QUEUED'].includes(r.status) && !ALL) continue;
    const who = `${r.input?.provider ?? 'Director'}`, last = calls.at(-1), frames = r.context?.evidence?.filter(e => e.kind === 'IMAGE').length ?? '?';
    // Calls that finished since last time (repairs carry the problem codes that caused them).
    const prevCalls = prev ? Number(prev.split('|')[1]) : 0;
    for (const call of calls.slice(Math.max(0, prevCalls - 1))) if (call.reason === 'SEMANTIC_REPAIR' && call.durationMs == null) warn(call.startedAt, 'director', `${who}'s first answer had problems${call.issueCodes?.length ? ` (${call.issueCodes.join(', ')})` : ''} — asking it once to fix them.`, r.projectId);
    if (r.status === 'PREPARED_LOCAL') {if (!initial) info(r.createdAt, L.dir, `${who} request prepared locally (${frames} frames, nothing sent yet).`, r.projectId); continue;}
    if (r.status === 'SENT' || r.status === 'RUNNING' || r.status === 'QUEUED') {if (last && last.durationMs == null) info(last.startedAt, L.dir, `${who} is thinking — call ${last.call} (${last.reason === 'SEMANTIC_REPAIR' ? 'fixing problems in its first answer' : `making the creative plan from ${frames} frames`}). Usually 2–8 minutes.`, r.projectId); else if (!last) info(r.updatedAt, L.dir, `${who} request queued with ${frames} frames — waiting to be sent.`, r.projectId); continue;}
    if (r.status === 'VALIDATED') {
      const usage = r.result?.completion?.usage;
      info(r.updatedAt, L.dir, `${green('✓')} ${who} answered${last?.durationMs ? ` after ${dur(last.durationMs)}` : ''}${r.cacheParentRunId ? ' (reused an earlier identical answer — no new call)' : ''}; the answer passed all checks.`, r.projectId);
      if (usage) detail(`Tokens: ${num(usage.inputTokens)} in · ${num(usage.outputTokens)} out${calls.length > 1 ? ` · ${calls.length} calls` : ''}`);
      const s = planSummary(r); if (s) detail(s);
      for (const note of (r.result?.validation?.semanticNotes ?? []).slice(0, 5)) detail(yellow(`note: ${typeof note === 'string' ? note : `${note.code ?? ''} ${note.path ?? ''} ${note.message ?? ''}`.trim()}`));
      const rep = r.compileReport; if (rep) {
        detail(`Timeline built by the app: ${rep.operationCount} edit operations, ${(rep.outputDurationUs / 1e6).toFixed(1)} s long${rep.timings?.narrationMeasureMs ? `, voice measured in ${dur(rep.timings.narrationMeasureMs)}` : ''}.`);
        const groups = {}; for (const x of rep.corrections ?? []) (groups[x.code] ??= []).push(x);
        for (const [code, list] of Object.entries(groups)) detail(`automatic fix ${list.length}× ${humanize(code).toLowerCase()}: ${list[0].detail}${list.length > 1 ? ' …' : ''}`);
      }
      continue;
    }
    if (r.status === 'PAUSED_QUOTA') {warn(r.updatedAt, 'director', `${who} hit its usage limit — paused until it resets.`, r.projectId); continue;}
    if (['FAILED', 'BLOCKED', 'UNKNOWN', 'CANCELLED'].includes(r.status)) {
      error(r.updatedAt, 'director', `${who} request ${r.status.toLowerCase()}${r.error ? `: ${r.error.code} — ${r.error.message ?? ''}` : ''}`, r.projectId);
      for (const issue of (r.result?.issues ?? []).slice(0, 5)) detail(red(`${issue.code} at ${issue.path || 'response'}${issue.message ? ` — ${issue.message}` : ''}`));
      if (r.result?.responseExcerpt) detail(dim(`answer began: ${String(r.result.responseExcerpt).slice(0, 200)}`));
    }
  }
}

// ── Productions and automatic checks ─────────────────────────────────────────────────────────────────────────────────
const STAGES = {INGEST: 'Import', EVIDENCE: 'Frames', MUSIC_POOL: 'Music search', DIRECTOR: 'Planning (Director)', COMPILE: 'Building the timeline', TTS: 'Voice', MUSIC: 'Music mix', RENDER: 'Rendering', QA: 'Automatic checks'};
const WHAT = {DIRECTOR: 'the Director studies the frames and writes the creative plan', COMPILE: 'the app turns the plan into an exact edit', TTS: 'the narration lines are spoken by the configured voice', MUSIC: 'music is placed, faded and mixed under the voice', RENDER: 'the final video file is drawn frame by frame', QA: 'the file is checked for decoding, length, sound and still frames', EVIDENCE: 'extra frames are prepared locally', MUSIC_POOL: 'free instrumental music is found, downloaded and measured for the Director'};
const runs = new Map();
let running = null;
function qaDetails(a) {
  if (!a.qaReportId || !has('qa_runs')) return;
  const row = db.prepare('SELECT json FROM qa_runs WHERE id=?').get(a.qaReportId); if (!row) return;
  const q = JSON.parse(row.json), groups = {};
  for (const check of q.checks ?? []) if (check.status === 'FAIL' || check.status === 'BLOCKED' || check.status === 'WARNING') (groups[`${check.status}|${check.label}`] ??= []).push(check);
  if (!Object.keys(groups).length) {info(q.completedAt, L.qa, `${green('✓')} All automatic checks passed${q.machineElapsedMs ? ` (${dur(q.machineElapsedMs)})` : ''}.`, a.projectId); return;}
  for (const [key, list] of Object.entries(groups)) {
    const [status, label] = key.split('|'), text = `${list.length > 1 ? `${list.length}× ` : ''}${label}: ${list[0].detail}`;
    if (status === 'WARNING') warn(q.completedAt, 'checks', text, a.projectId); else error(q.completedAt, 'checks', text, a.projectId);
  }
}
function watchRuns(initial) {
  if (!has('auto_productions')) return;
  running = null;
  for (const row of db.prepare('SELECT json FROM auto_productions').all()) {
    const a = JSON.parse(row.json), prev = runs.get(a.id), first = !prev;
    const state = {status: a.status, stages: Object.fromEntries(a.stages.map(s => [s.stage, s.status])), approved: !!a.approvedAt, retries: first ? a.counters?.deterministicRetries : prev.retries};
    runs.set(a.id, state);
    if (a.status === 'RUNNING') running = {projectId: a.projectId, stage: a.stages.find(s => s.status === 'RUNNING')};
    if (first && initial && !ALL && a.status !== 'RUNNING') continue;
    for (const s of a.stages) {
      if (prev?.stages[s.stage] === s.status || first && initial && s.status !== 'RUNNING') continue;
      const name = STAGES[s.stage] ?? s.stage;
      if (s.status === 'RUNNING') info(s.startedAt, L.prod, `${bold(name)} started — ${WHAT[s.stage] ?? s.detail}.`, a.projectId);
      else if (s.status === 'DONE') info(s.endedAt, L.prod, `${green('✓')} ${name} done${s.durationMs ? ` in ${dur(s.durationMs)}` : ''}: ${s.detail}`, a.projectId);
      else if (s.status === 'SKIPPED') info(s.endedAt, L.prod, `– ${name} not needed: ${s.detail}`, a.projectId);
      else if (s.status === 'FAILED') error(s.endedAt, 'produce', `${name} failed: ${s.detail}`, a.projectId);
    }
    if (a.counters?.deterministicRetries && prev && prev.retries !== a.counters.deterministicRetries) warn(a.updatedAt, 'produce', `A media step failed once and was retried automatically (${a.counters.deterministicRetries} retr${a.counters.deterministicRetries === 1 ? 'y' : 'ies'} so far).`, a.projectId);
    state.retries = a.counters?.deterministicRetries;
    if (prev && prev.status !== a.status || first && (!initial || ALL)) {
      if (a.status === 'PREVIEW_READY') {
        info(a.updatedAt, L.prod, `${green('✓ Preview ready')} — watch it and approve in the app. Nothing was published.`, a.projectId);
        const total = a.stages.reduce((n, s) => n + (s.durationMs ?? 0), 0); if (total) detail(`Total ${dur(total)} · Director calls ${a.counters.directorCalls} (repairs ${a.counters.semanticRepairCalls}) · automatic timing fixes ${a.counters.deterministicCorrections}`);
        qaDetails(a);
      } else if (a.status === 'FAILED') {
        error(a.updatedAt, 'produce', `Production stopped at ${STAGES[a.error?.stage] ?? a.error?.stage ?? 'an unknown stage'}: ${a.error?.message ?? ''}`, a.projectId);
        if (a.error) {detail(red(`cause ${a.error.cause} · where ${a.error.field}`)); detail(`What to do: ${a.error.suggestion}`);}
        if (a.qa?.failures?.length) qaDetails(a);
      } else if (a.status === 'WAITING_OWNER') warn(a.updatedAt, 'produce', 'Waiting for you: the Director asked for more frames — press Continue in the app.', a.projectId);
      else if (a.status === 'CANCELLED') warn(a.updatedAt, 'produce', 'Production cancelled.', a.projectId);
    }
    if (a.approvedAt && prev && !prev.approved) info(a.approvedAt, L.prod, `${green('✓ Approved')} — you can download the video. Nothing was published.`, a.projectId);
  }
}

// ── Server output (errors and crashes) ───────────────────────────────────────────────────────────────────────────────
const serverLog = join(dataRoot, 'logs', 'server.log'), NOISE = /ExperimentalWarning|--trace-warnings/;
let logOffset = null, logRest = '';
function watchServerLog(initial) {
  if (!existsSync(serverLog)) {if (initial) info(null, L.srv, dim('No server log yet — it starts the next time the app is launched with npm run dev.')); return;}
  const size = statSync(serverLog).size;
  if (logOffset === null) logOffset = ALL ? 0 : Math.max(0, size - 4000);
  if (size < logOffset) logOffset = 0; if (size === logOffset) return;
  const fd = openSync(serverLog, 'r'), buf = Buffer.alloc(size - logOffset); readSync(fd, buf, 0, buf.length, logOffset); closeSync(fd); logOffset = size;
  const lines = (logRest + buf.toString('utf8')).split(/\r?\n/); logRest = lines.pop() ?? '';
  for (const raw of initial && !ALL ? lines.slice(-8) : lines) {
    const m = /^(\S+) \[(\w+)\] (.*)$/.exec(raw); if (!m || NOISE.test(m[3])) continue;
    const [, at, kind, text] = m;
    if (kind === 'err') error(at, 'server', text); else if (kind === 'launcher') info(at, cyan('SERVER'.padEnd(16)), text); else info(at, L.srv, dim(text));
  }
}
let healthy = null, misses = 0;
async function watchHealth() {
  let ok = false; try {ok = (await fetch(`http://127.0.0.1:${port}/api/health`, {signal: AbortSignal.timeout(4000)})).ok;} catch {}
  if (ok) {if (healthy === false) info(null, cyan('SERVER'.padEnd(16)), green(`✓ The app is answering again on port ${port}.`)); healthy = true; misses = 0; return;}
  if (++misses === 2 && healthy !== false) {healthy = false; error(null, 'server', `The app is not answering on port ${port} — it stopped or crashed. Start it with npm run dev.`);}
}

// ── Main loop ────────────────────────────────────────────────────────────────────────────────────────────────────────
console.log(cyan(`Live debug log · ${dataRoot} (read-only) · Ctrl+C to stop${ALL ? '' : ' · recent history first'}`));
const tick = initial => {
  watchEvents(); watchServerLog(initial); watchJobs(initial); watchDirector(initial); watchRuns(initial);
  // Heartbeat once a minute while a production runs quietly — what it is doing and the problem count so far.
  if (running?.stage && Date.now() - lastPrint > 60_000) info(null, dim('…'.padEnd(16)), dim(`still ${(STAGES[running.stage.stage] ?? running.stage.stage).toLowerCase()} — ${dur(Date.now() - Date.parse(running.stage.startedAt))} so far · ${errors} error(s), ${warnings} warning(s) since start`), running.projectId);
};
tick(true); live = true; console.log(cyan('── live ──')); lastPrint = Date.now();
void watchHealth(); setInterval(() => void watchHealth(), 10_000);
setInterval(() => {try {tick(false);} catch (e) {error(null, 'logger', `could not read the app database: ${e.message}`);}}, 1500);
process.on('SIGINT', () => {console.log(cyan(`\nStopped. ${errors} error(s), ${warnings} warning(s) while watching.`)); process.exit(0);});
