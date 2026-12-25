import { join, relative, sep, isAbsolute } from 'node:path';
import { mkdir, lstat, realpath, readdir, copyFile, stat, writeFile } from 'node:fs/promises';
import { Database } from '../core/database.js';
import { Store, hashJson } from '../core/store.js';
import { hashFile } from '../core/media.js';
import { AppError } from '../core/contracts.js';
import type { StoredFile } from './contracts.js';

type Row = Record<string, string | number | null>;
export interface Snapshot { schemaVersion: '1.0'; projectId: string; schemaHash: string; tables: Record<string, Row[]> }
const projectTables = new Set(['project_sources','jobs','versions','evidence','analyses','analysis_attempts','import_attempts','trust_privacy','trust_packages','trust_egress','trust_data_egress','trust_observations','trust_facts','trust_claims','trust_series','trust_results','trust_rights','trust_versions','trust_extractions','director_runs','capture_sessions','review_comments','audio_runs','speech_drafts','speech_outputs','production_audio','production_audio_attempts','music_local','delivery_previews','delivery_exports','delivery_licenses','delivery_release_approvals','qa_runs','qa_reviews','qa_attempts','approval_heads','approvals','approval_requests','approval_technical_previews','credit_permits','credit_reservations','learning_publications','learning_imports','learning_observations','learning_preferences','learning_hypotheses','brief_versions','brief_reviews','brief_consents','brief_references','brief_hosts','operations_owner_time']);
const machineBoundTables = new Set(['native_probes','native_authorities']);
projectTables.add('job_measurements');
projectTables.add('delivery_export_attempts');
projectTables.add('scenario_fixture_attempts');
projectTables.add('director_provider_policy');
projectTables.add('director_comment_resolutions');
projectTables.add('director_translations');
projectTables.add('delivery_metadata');
projectTables.add('delivery_metadata_reviews');
projectTables.add('speech_fit_proposals');
for (const name of ['evidence_chunk_plans','evidence_chunks','evidence_chunk_summaries','evidence_chunk_consents']) projectTables.add(name);
// Newer project tables (auto production, editor workspace, scenes, outputs, TTS, semantic QA, photo films, upscales).
for (const name of ['auto_collection','auto_evidence','auto_productions','auto_style','editor_layouts','owner_edits','workspace_autosave','enhanced_media','missing_scenes','scene_gaps','scene_settings','scene_spend','scene_versions','output_versions','platform_outputs','project_output_settings','resource_calibrations','qa_semantic_egress','qa_semantic_packages','qa_semantic_records','tts_outputs','tts_planning_audio','project_photos','photo_films','recording_upscales']) projectTables.add(name);
const ancillary = new Set(['capture_events','capture_batches','speech_reviews','speech_translations','learning_preference_history','music_catalog','music_rights','music_features','music_history','music_export_uses','brand_profiles']);
const permitted = new Set(['projects','assets','schema_migrations','delivery_profiles',...projectTables,...ancillary]);
const identifier = (name: string) => { if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new AppError('BACKUP_SCHEMA_UNSUPPORTED','The database contains an unsupported schema identifier.'); return `"${name}"`; };
export function schemas(store: Store) { return store.db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE type IN ('table','index') AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type DESC,name").all() as { type: string; name: string; tbl_name: string; sql: string }[]; }
export function strings(value: unknown, output = new Set<string>()): Set<string> { if (typeof value === 'string') { output.add(value); if ((value.startsWith('{') || value.startsWith('[')) && value.length < 16_000_000) { try { strings(JSON.parse(value), output); } catch { /* Ordinary text, not a JSON column. */ } } } else if (Array.isArray(value)) for (const item of value) strings(item, output); else if (value && typeof value === 'object') for (const item of Object.values(value)) strings(item, output); return output; }

/** Project rows plus only their referenced shared assets/music and child records. */
export function snapshotProject(store: Store, projectId: string): Snapshot {
  store.project(projectId);
  return store.db.transaction((): Snapshot => {
    const schema = schemas(store), names = schema.filter(row => row.type === 'table').map(row => row.name);
    for (const name of names) {
      const columns = store.db.prepare(`PRAGMA table_info(${identifier(name)})`).all() as { name: string }[];
      if (columns.some(column => column.name === 'project_id') && !projectTables.has(name) && !machineBoundTables.has(name) && !name.startsWith('operations_')) throw new AppError('BACKUP_SCHEMA_UNSUPPORTED', 'A new project data table needs a backup policy before this project can be safely backed up.', 409);
    }
    const tables: Snapshot['tables'] = {};
    for (const name of names) {
      if (projectTables.has(name)) tables[name] = store.db.prepare(`SELECT * FROM ${identifier(name)} WHERE project_id=?`).all(projectId) as Row[];
      else if (name === 'projects') tables[name] = store.db.prepare('SELECT * FROM projects WHERE id=?').all(projectId) as Row[];
      else if (name === 'schema_migrations' || name === 'delivery_profiles') tables[name] = store.db.prepare(`SELECT * FROM ${identifier(name)}`).all() as Row[];
    }
    const all = new Map<string, Row[]>();
    for (const name of ['assets', ...ancillary]) if (names.includes(name)) { all.set(name, store.db.prepare(`SELECT * FROM ${identifier(name)}`).all() as Row[]); tables[name] = []; }
    // Keep the current explicit global brand and any historical profiles referenced by this project.
    if(names.includes('brand_profiles')){const latest=store.db.prepare('SELECT * FROM brand_profiles ORDER BY rowid DESC LIMIT 1').get() as Row|undefined;if(latest)tables.brand_profiles.push(latest);}
    const selected = new Set<string>(Object.entries(tables).flatMap(([name,rows])=>rows.map(row=>name+'\0'+hashJson(row))));
    for (let pass = 0; pass < 12; pass++) {
      let changed = false; const refs = strings(tables);
      for (const [name, rows] of all) for (const row of rows) {
        const key = name + '\0' + hashJson(row); if (selected.has(key)) continue;
        const match = name === 'assets' ? refs.has(String(row.id)) || refs.has(String(row.sha256))
          : name === 'capture_events' || name === 'capture_batches' ? refs.has(String(row.session_id))
          : name === 'learning_preference_history' ? refs.has(String(row.id))
          : name === 'speech_reviews' || name === 'speech_translations' ? refs.has(String(row.output_id))
          : name === 'music_catalog' ? refs.has(String(row.id))
          : name === 'brand_profiles' ? refs.has(String(row.id))
          : name === 'music_rights' ? refs.has(String(row.candidate_id))
          : name === 'music_export_uses' ? refs.has(String(row.version_id))
          : refs.has(String(row.track_id));
        if (match) { selected.add(key); tables[name].push(row); changed = true; }
      }
      if (!changed) return { schemaVersion: '1.0', projectId, schemaHash: hashJson(schema), tables };
    }
    throw new AppError('BACKUP_REFERENCE_LIMIT','The project reference graph exceeds the bounded backup scan.');
  })();
}

export function safeRelative(value: string) { if (!value || isAbsolute(value) || value.includes(':') || value.split(/[\\/]/).some(part => !part || part === '.' || part === '..')) throw new AppError('UNSAFE_PATH','A managed manifest contains an unsafe path.',403); return value; }
/** Reject every symlink/junction component, including links that stay inside root. */
export async function safePath(root: string, relativePath: string, createParents = false) {
  safeRelative(relativePath); const canonical = await realpath(root); let current = canonical;
  const parts = relativePath.split(/[\\/]/);
  for (let index = 0; index < parts.length; index++) {
    current = join(current, parts[index]);
    try { const info = await lstat(current); if (info.isSymbolicLink() || (index < parts.length - 1 && !info.isDirectory())) throw new AppError('UNSAFE_PATH','A managed path contains a link or a non-directory parent.',403); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; if (index < parts.length - 1) { if (!createParents) throw error; await mkdir(current); } }
  }
  const rel = relative(canonical, current); if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || rel.includes(':')) throw new AppError('UNSAFE_PATH','A managed path escapes its root.',403); return current;
}
export async function treeFiles(root: string, directory: string, limit = 10000): Promise<string[]> {
  const files: string[] = []; const walk = async (rel: string) => { const absolute = await safePath(root, rel); for (const entry of await readdir(absolute, { withFileTypes: true })) { const child = join(rel, entry.name); if (entry.isSymbolicLink()) throw new AppError('UNSAFE_PATH','A managed directory contains a link.',403); if (entry.isDirectory()) await walk(child); else if (entry.isFile()) { files.push(child); if (files.length > limit) throw new AppError('FILE_SCAN_LIMIT','The managed file scan exceeds its limit.'); } } }; await walk(directory); return files;
}
export async function copyVerified(sourceRoot: string, targetRoot: string, file: StoredFile) {
  const source = await safePath(sourceRoot,file.path), target = await safePath(targetRoot,file.path,true);
  const info = await lstat(source); if (!info.isFile() || info.size !== file.bytes || await hashFile(source) !== file.sha256) throw new AppError('BACKUP_FILE_CHANGED','A referenced file no longer matches its immutable hash.',409);
  await copyFile(source,target,1); if ((await stat(target)).size !== file.bytes || await hashFile(target) !== file.sha256) throw new AppError('BACKUP_COPY_FAILED','A copied backup file failed integrity verification.',409);
}

/** No SQL from a backup is executed. Only the current trusted application's schema is used. */
export async function restoreSnapshot(store: Store, targetRoot: string, snapshot: Snapshot) {
  const schema = schemas(store); if (snapshot.schemaVersion !== '1.0' || snapshot.schemaHash !== hashJson(schema)) throw new AppError('BACKUP_SCHEMA_CHANGED','Restore requires the application schema used to create this backup. Keep the backup and use its matching application build.',409);
  const database = new Database(join(targetRoot,'app.sqlite'));
  try {
    database.exec('PRAGMA foreign_keys=OFF');
    database.transaction(() => {
      for (const item of schema.filter(item => item.type === 'table')) database.exec(item.sql);
      for (const item of schema.filter(item => item.type === 'index')) database.exec(item.sql);
      for (const [table, rows] of Object.entries(snapshot.tables)) {
        if (!permitted.has(table) || !Array.isArray(rows)) throw new AppError('BACKUP_TABLE_INVALID','Backup table policy validation failed.',409);
        const columns = (database.prepare(`PRAGMA table_info(${identifier(table)})`).all() as {name: string}[]).map(column => column.name);
        for (const original of rows) {
          if (Object.keys(original).length !== columns.length || Object.keys(original).some(key => !columns.includes(key))) throw new AppError('BACKUP_ROW_INVALID','Backup row schema validation failed.',409);
          const row = {...original}; if ('project_id' in row && row.project_id !== snapshot.projectId) throw new AppError('BACKUP_PROJECT_MISMATCH','Backup contains another project.',409);
          // Preserve reviewed chunk ancestry, but never restore permission to disclose it externally.
          if (table === 'evidence_chunk_consents' && row.json) { const value = JSON.parse(String(row.json)); value.revokedAt = new Date().toISOString(); row.json = JSON.stringify(value); }
          if (table === 'assets') row.path = assetPath(targetRoot,String(row.sha256));
          if (row.json && ['jobs','audio_runs','capture_sessions','credit_permits','credit_reservations','operations_owner_time'].includes(table)) {
            const value = JSON.parse(String(row.json));
            if (table === 'jobs') Object.assign(value,{status:['SUCCEEDED','CANCELLED'].includes(value.status)?value.status:'CANCELLED',attempts:Math.max(3,value.attempts??0),leaseUntil:null,stage:'Recovered history; create a new local job to continue',error:['SUCCEEDED','CANCELLED'].includes(value.status)?value.error:'RECOVERED_HISTORY_ONLY'});
            if (table === 'audio_runs') Object.assign(value,{workDirectory:null,cleanupStatus:'COMPLETE',status:value.status==='SUCCEEDED'?'SUCCEEDED':'CANCELLED'});
            if (table === 'capture_sessions') Object.assign(value,{state:'REVOKED',revokedAt:new Date().toISOString()});
            if (table === 'credit_permits') value.expiresAt = '1970-01-01T00:00:00.000Z';
            if (table === 'credit_reservations' && value.state === 'SENT') Object.assign(value,{state:'UNKNOWN',actualCredits:null,revision:value.revision+1});
            if (table === 'credit_reservations' && value.state === 'PREPARED') Object.assign(value,{state:'FAILED',actualCredits:0,revision:value.revision+1});
            if (table === 'operations_owner_time') Object.assign(value,{state:'PAUSED',reason:'RECOVERED',endedAt:new Date().toISOString()});
            row.json = JSON.stringify(value);
          }
          // Incomplete extraction paths are local journals, not portable recovery work.
          if ((table === 'analysis_attempts' || table === 'trust_extractions') && row.state !== 'COMPLETED') continue;
          if (table === 'production_audio_attempts' || table === 'import_attempts' || table === 'qa_attempts' || table === 'delivery_export_attempts' || table === 'scenario_fixture_attempts') continue;
          database.prepare(`INSERT INTO ${identifier(table)} (${columns.map(identifier).join(',')}) VALUES (${columns.map(()=>'?').join(',')})`).run(...columns.map(column=>row[column]));
        }
      }
      if ((database.prepare('PRAGMA foreign_key_check').all()).length) throw new AppError('BACKUP_REFERENCES_INVALID','The restored project has missing referenced records.',409);
      if (database.prepare('SELECT id FROM projects').all().length !== 1 || !database.prepare('SELECT id FROM projects WHERE id=?').get(snapshot.projectId)) throw new AppError('BACKUP_PROJECT_MISMATCH','The recovery database must contain exactly this project.',409);
    })();
    database.exec('PRAGMA foreign_keys=ON');
    const check = database.prepare('PRAGMA integrity_check').get(); if (!check || Object.values(check)[0] !== 'ok') throw new AppError('BACKUP_DATABASE_INVALID','The restored database failed SQLite integrity verification.',409);
  } finally { database.close(); }
  // Make paid generation policy and replay protection explicit in the recovered workspace.
  await writeFile(join(targetRoot,'RECOVERY_NOTICE.json'),JSON.stringify({projectId:snapshot.projectId,automaticJobs:false,providerAuthenticationRestored:false,creditPolicyRestored:false,capturePairingRestored:false,notice:'This is a separate recovered workspace. All media hashes were verified; restore does not grant new approvals or spending authority.'},null,2),{flag:'wx'});
}
function assetPath(root: string, hash: string) { if (!/^[a-f0-9]{64}$/.test(hash)) throw new AppError('BACKUP_ASSET_INVALID','A backup asset hash is invalid.',409); return join(root,'assets',hash.slice(0,2),hash); }
