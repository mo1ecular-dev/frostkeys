import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { countSteps, durationOf, formatDuration, hotkeyLabel, needsLook } from '../../shared/macro';
import type { Macro, MacroDraft } from '../../shared/types';
import { CandyStripe } from '../christmas';
import { run, useApp } from '../lib/state';
import { toast } from '../lib/toast';
import { Menu, Pill, Ring } from '../ui/controls';
import { Icon } from '../ui/Icon';

interface Props {
  /** The macro that was open before, so the keyboard carries on from there. */
  focusId: string | null;
  onOpen: (id: string) => void;
  onCreate: (d: MacroDraft) => void;
  onImport: () => void;
  onAsk: () => void;
  onPlay: (macro: Macro) => void;
  onReview: (id: string) => void;
}
const SEARCH_FROM = 12;

export function MacrosView({ focusId, onOpen, onCreate, onImport, onAsk, onPlay, onReview }: Props) {
  const macros = useApp((s) => s.macros);
  const [query, setQuery] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const searching = macros.length > SEARCH_FROM || query !== '';
  const shown = query.trim() ? macros.filter((m) => m.name.toLowerCase().includes(query.trim().toLowerCase())) : macros;
  useLayoutEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-macro="${focusId}"] .row-main`)?.focus();
  }, [focusId]);
  const remove = async (macro: Macro) => {
    const at = shown.indexOf(macro);
    const undo = await run(window.frostkey.deleteMacro(macro.id));
    if (!undo) return;
    toast(`Deleted "${macro.name}".`, { action: { label: 'Undo', run: () => void run(window.frostkey.undo(undo)) } });
    requestAnimationFrame(() => {
      const rows = list.current?.querySelectorAll<HTMLElement>('.row-main, button.row');
      rows?.[Math.min(at, rows.length - 1)]?.focus();
    });
  };
  return (
    <div className="split">
      <Today />
      <div className="aside-actions">
        <Pill icon="plus" onClick={() => onCreate({ name: 'New macro', steps: [] })}>New</Pill>
        <Pill icon="import" onClick={onImport}>Import</Pill>
      </div>
      {searching && <input className="input card list-search" type="search" value={query} placeholder="Find a macro" aria-label="Find a macro" onChange={(e) => setQuery(e.target.value)} />}
      <div className={`list scroll ${searching ? 'has-search' : ''}`} ref={list}>
        {macros.length ? (shown.length ? shown.map((m) => <MacroCard key={m.id} macro={m} onOpen={onOpen} onPlay={onPlay} onReview={onReview} onRemove={remove} />) : <p className="hint">Nothing matches "{query.trim()}".</p>) : (
          <>
            <Starter title="Record your first macro" detail="Frostkey watches your keyboard and mouse, then plays it back" onClick={() => void run(window.frostkey.startRecording())} />
            <Starter title="Build one step by step" detail="Add key presses, clicks, waits and repeats" onClick={() => onCreate({ name: 'New macro', steps: [] })} />
            <Starter title="Import macros you already have" detail="Frostkey, AutoHotkey and TinyTask files" onClick={onImport} />
            <Starter title="Ask Claude to make one" detail="Describe it in your own words" onClick={onAsk} />
          </>
        )}
      </div>
    </div>
  );
}

function Today() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
    const timer = setTimeout(() => setNow(new Date()), midnight - Date.now() + 500);
    return () => clearTimeout(timer);
  }, [now]);
  const count = useApp((s) => s.macros.length);
  const state = useApp((s) => s.run);
  const record = useApp((s) => s.record);
  const armed = useApp((s) => s.settings.hotkeysOn);
  const conflicts = useApp((s) => s.hotkeyConflicts);
  const running = state.status === 'running';
  const recording = record.status === 'recording';
  const startsAt = record.startsAt ?? state.startsAt;
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const ticking = recording || startsAt !== null;
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(tick, 200);
    return () => clearInterval(timer);
  }, [ticking]);
  const left = startsAt === null ? 0 : Math.max(0, startsAt - Date.now());
  const seconds = Math.max(0, Math.floor((Date.now() - (record.startedAt ?? Date.now())) / 1000));
  const line = recording ? 'Recording'
    : record.status === 'countdown' || state.status === 'countdown' ? 'Get ready'
    : running ? (state.rounds === 1 ? 'Running' : state.rounds ? `Round ${state.round} of ${state.rounds}` : `Round ${state.round}`)
    : `${count === 1 ? '1 macro' : `${count} macros`}${armed ? ' ready' : ''}`;
  return (
    <div className="today">
      <span className="today-day">{now.toLocaleDateString(undefined, { weekday: 'short' })}</span>
      <span className="today-date">{now.getDate()}</span>
      <span className="today-line">{line}</span>
      {recording ? <Ring recording value={0} label={`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`} />
        : startsAt !== null ? <Ring value={(left % 1000) / 1000 || 1} label={String(Math.max(1, Math.ceil(left / 1000)))} />
        : <Ring value={running ? state.progress : armed && count ? 1 : 0} label={running ? String(Math.round(state.progress * 100)) : String(count)} />}
      {conflicts.length > 0 && <p className="today-warning">Another app is using {conflicts.join(', ')}. Pick a different hotkey.</p>}
    </div>
  );
}

function Starter({ title, detail, onClick }: { title: string; detail: string; onClick: () => void }) {
  return (
    <button type="button" className="row card" onClick={onClick}>
      <span className="row-text"><b>{title}</b><small>{detail}</small></span>
      <Icon name="arrow" size={24} />
    </button>
  );
}

const roundsText = ({ playback: p }: Macro) => (p.mode === 'once' ? null : p.mode === 'times' ? (p.times === 1 ? null : `${p.times.toLocaleString()} times`) : 'until stopped');

function MacroCard({ macro, onOpen, onPlay, onReview, onRemove }: { macro: Macro; onRemove: (macro: Macro) => void } & Pick<Props, 'onOpen' | 'onPlay' | 'onReview'>) {
  const running = useApp((s) => s.run.macroId === macro.id && s.run.status !== 'idle');
  const progress = useApp((s) => (s.run.macroId === macro.id ? s.run.progress : 0));
  const christmas = useApp((s) => s.settings.christmas);
  const waits = useApp((s) => needsLook(macro, s.settings));
  const steps = countSteps(macro.steps);
  const facts = [steps === 1 ? '1 step' : `${steps.toLocaleString()} steps`, formatDuration(durationOf(macro.steps) / macro.playback.speed), roundsText(macro)].filter(Boolean);
  return (
    <div className={`row card ${running ? 'is-running' : ''}`} data-macro={macro.id}>
      {running && <span className="row-progress" style={{ width: `calc((100% - 68px) * ${progress})` }}>{christmas && <CandyStripe moving />}</span>}
      <button type="button" className="row-main" onClick={() => onOpen(macro.id)}>
        <span className="row-text"><b>{macro.name}</b><small>{facts.join(' · ')}</small></span>
      </button>
      {waits ? (
        <button type="button" className="check-pill" title={macro.unconfirmed === 'claude' ? 'Claude wrote these steps' : 'This came from a file'} onClick={() => onReview(macro.id)}>
          {macro.hotkey ? `Turn on ${hotkeyLabel(macro.hotkey)}` : 'Check steps'}
        </button>
      ) : macro.hotkey && <kbd>{hotkeyLabel(macro.hotkey)}</kbd>}
      <Menu
        align="right"
        trigger={(p) => <button type="button" className="icon-button" aria-label={`More for ${macro.name}`} {...p}><Icon name="more" /></button>}
        items={[
          { label: 'Edit', icon: 'settings', run: () => onOpen(macro.id) },
          { label: 'Duplicate', icon: 'copy', run: () => void run(window.frostkey.duplicateMacro(macro.id)) },
          { label: 'Export', icon: 'export', run: () => void run(window.frostkey.exportMacros([macro.id])).then((saved) => saved && toast(`Exported "${macro.name}".`)) },
          { label: 'Delete', icon: 'trash', danger: true, run: () => onRemove(macro) },
        ]}
      />
      <button
        type="button" className="round-button" aria-label={running ? `Stop ${macro.name}` : `Play ${macro.name}`} title={running ? 'Stop' : 'Play'}
        onClick={() => (running ? void run(window.frostkey.stop()) : onPlay(macro))}
      >
        <Icon name={running ? 'stop' : 'play'} size={20} />
      </button>
    </div>
  );
}
