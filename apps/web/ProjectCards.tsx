import {useEffect, useMemo, useState} from 'react';

type Phase = 'EMPTY' | 'READY' | 'MAKING' | 'REVIEW' | 'VIDEO' | 'EXPORTED' | 'STOPPED';
type Card = {id: string; phase: Phase; recordingUs: number; recordings: number; videoUs: number | null; exports: number; updatedAt: string; banner: {assetId: string; atUs: number} | null; error: string | null};
type Item = {id: string; title: string; goal?: string | null; createdAt: string; evidenceClass: string};
type Request = <T>(path: string, init?: RequestInit) => Promise<T>;

/** What each phase means to the owner and what to do next. */
const PHASES: Record<Phase, {label: string; next: string; tone: string; group: 'ready' | 'working' | 'start'}> = {
  EMPTY: {label: 'No recording yet', next: 'Open it and add a recording', tone: 'neutral', group: 'start'},
  READY: {label: 'Recording ready', next: 'Open it and tell the chat what to make', tone: 'neutral', group: 'start'},
  MAKING: {label: 'Being made', next: 'The Director is working on it', tone: 'active', group: 'working'},
  REVIEW: {label: 'Edit ready', next: 'Open it, check the edit and export', tone: 'active', group: 'working'},
  VIDEO: {label: 'Video ready', next: 'Open it to watch or export', tone: 'success', group: 'ready'},
  EXPORTED: {label: 'Exported', next: 'Open it to watch or export another size', tone: 'success', group: 'ready'},
  STOPPED: {label: 'Stopped', next: 'Open it to see why and continue', tone: 'warning', group: 'working'},
};
const FILTERS = [['all', 'All'], ['ready', 'Videos ready'], ['working', 'In progress'], ['start', 'Not started']] as const;
const clock = (us: number) => {const s = Math.round(us / 1e6); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;};
const ago = (iso: string) => {const s = (Date.now() - Date.parse(iso)) / 1000; if (!Number.isFinite(s)) return ''; if (s < 60) return 'just now'; if (s < 3600) return `${Math.round(s / 60)} min ago`; if (s < 86400) return `${Math.round(s / 3600)} h ago`; if (s < 7 * 86400) return `${Math.round(s / 86400)} d ago`; return new Date(iso).toLocaleDateString(undefined, {day: 'numeric', month: 'short', year: 'numeric'});};
/** A steady colour per project for the cards without a picture. */
const hue = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

export function ProjectGrid({projects, request, onOpen}: {projects: Item[]; request: Request; onOpen: (id: string) => void}) {
  const [cards, setCards] = useState<Record<string, Card>>({}), [filter, setFilter] = useState<(typeof FILTERS)[number][0]>('all'), [broken, setBroken] = useState<Set<string>>(new Set());
  useEffect(() => {let stop = false; const load = () => void request<{cards: Card[]}>('/api/projects/cards').then(r => {if (!stop) setCards(Object.fromEntries(r.cards.map(c => [c.id, c])));}).catch(() => {});
    load(); const t = setInterval(load, 15_000); return () => {stop = true; clearInterval(t);};}, [projects, request]);
  const ordered = useMemo(() => [...projects].sort((a, b) => (cards[b.id]?.updatedAt ?? b.createdAt).localeCompare(cards[a.id]?.updatedAt ?? a.createdAt)), [projects, cards]);
  const count = (g: string) => ordered.filter(p => cards[p.id] && PHASES[cards[p.id].phase].group === g).length;
  const shown = filter === 'all' ? ordered : ordered.filter(p => cards[p.id] && PHASES[cards[p.id].phase].group === filter);
  return <>
    <div className="pc-summary" role="tablist" aria-label="Show projects">{FILTERS.map(([key, name]) => <button key={key} role="tab" aria-selected={filter === key} className="pc-filter" onClick={() => setFilter(key)}>{name}<span>{key === 'all' ? ordered.length : count(key)}</span></button>)}</div>
    {!shown.length ? <p className="empty-inline">No project here yet.</p> : <div className="pc-grid">{shown.map((p, i) => {
      const c = cards[p.id], phase = c ? PHASES[c.phase] : null, picture = c?.banner && !broken.has(p.id) ? `/api/projects/${p.id}/banner?asset=${c.banner.assetId}&at=${c.banner.atUs}` : null;
      return <button key={p.id} className={`pc-card ${i === 0 && filter === 'all' ? 'pc-featured' : ''}`} onClick={() => onOpen(p.id)}>
        <span className="pc-banner" style={{'--pc-hue': hue(p.id)} as React.CSSProperties}>
          {picture ? <img src={picture} alt="" loading="lazy" onError={() => setBroken(b => new Set(b).add(p.id))}/> : <span className="pc-initial" aria-hidden>{p.title.trim().charAt(0).toUpperCase() || '•'}</span>}
          <span className="pc-shade" aria-hidden/>
          {phase && <span className={`pc-phase pc-${phase.tone}`}><i aria-hidden/>{phase.label}</span>}
          {c && (c.videoUs || c.recordingUs) ? <span className="pc-length">{c.videoUs ? `▶ ${clock(c.videoUs)}` : `● ${clock(c.recordingUs)} recording`}</span> : null}
          <strong className="pc-title">{p.title}</strong>
        </span>
        <span className="pc-body">
          {p.goal && <span className="pc-goal">{p.goal}</span>}
          <span className="pc-next">{c?.phase === 'STOPPED' && c.error ? c.error : phase?.next ?? 'Opening…'}</span>
          <span className="pc-meta"><span>{c ? `Updated ${ago(c.updatedAt)}` : ago(p.createdAt)}</span>{c && <span>{c.recordings} recording{c.recordings === 1 ? '' : 's'}{c.exports ? ` · ${c.exports} export${c.exports === 1 ? '' : 's'}` : ''}</span>}{p.evidenceClass === 'TEST_FIXTURE' && <span className="pc-test">Test</span>}<span className="pc-open" aria-hidden>Open →</span></span>
        </span>
      </button>;})}</div>}
  </>;
}
