import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { durationOf, formatDuration, hotkeyLabel, needsLook, newId } from '../../shared/macro';
import { findStep, flatten, freshIds, insertSteps, moveSteps, nudgeSteps, removeSteps, topmost, updateStep, wrapInRepeat, type Place } from '../../shared/steps';
import type { Macro, Playback, Step, StepType } from '../../shared/types';
import { getApp, run, useApp } from '../lib/state';
import { toast } from '../lib/toast';
import { HotkeyField, IconButton, NumberField, Pill, Slider } from '../ui/controls';
import { Icon, type IconName } from '../ui/Icon';
import { AgreeButton } from '../views/Review';
import { StepList } from './StepList';
import { StepPanel } from './StepPanel';
import { useDraft } from './useDraft';

const ADD: { type: StepType; label: string; icon: IconName }[] = [
  { type: 'key', label: 'Key', icon: 'key' },
  { type: 'text', label: 'Text', icon: 'text' },
  { type: 'click', label: 'Click', icon: 'click' },
  { type: 'move', label: 'Move', icon: 'move' },
  { type: 'scroll', label: 'Scroll', icon: 'scroll' },
  { type: 'wait', label: 'Wait', icon: 'wait' },
  { type: 'repeat', label: 'Repeat', icon: 'repeat' },
  { type: 'launch', label: 'Open app', icon: 'launch' },
];

function blank(type: StepType): Step {
  const id = newId();
  switch (type) {
    case 'key': return { id, type, code: 'Space', action: 'tap', holdMs: 40 };
    case 'text': return { id, type, text: '', delayMs: 20 };
    case 'click': return { id, type, button: 'left', action: 'click', at: null, holdMs: 40 };
    case 'move': return { id, type, mode: 'absolute', x: 0, y: 0, durationMs: 200 };
    case 'path': return { id, type, points: [[0, 0, 0]] };
    case 'scroll': return { id, type, dx: 0, dy: 1 };
    case 'wait': return { id, type, ms: 500 };
    case 'repeat': return { id, type, times: 5, steps: [] };
    case 'launch': return { id, type, appId: getApp().apps[0]?.id ?? 'none' };
  }
}

const editable = (t: EventTarget | null) => t instanceof HTMLElement && (t.matches('input, textarea, select') || t.isContentEditable);

/** The letter that is printed on the key, as people know their shortcuts. By position where there are no Latin letters. */
const letterOf = (e: KeyboardEvent) => (/^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : '');

/** Where Delete, arrows with Alt and the other step shortcuts apply: the list itself, or nothing in particular. */
const inSteps = (t: EventTarget | null) => t === document.body || (t instanceof HTMLElement && t.closest('.steps') !== null);

export function Editor({ macro, isNew, onBack, onPlay }: { macro: Macro; isNew: boolean; onBack: () => void; onPlay: (macro: Macro) => void }) {
  const { steps, change, save, flush, undo, redo, canUndo, canRedo } = useDraft(macro);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [fresh, setFresh] = useState<string | null>(null);
  /** The step the arrow keys move from. A range runs from the anchor to here. */
  const [cursor, setCursor] = useState<string | null>(null);
  const anchor = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const side = useRef<HTMLDivElement>(null);
  const flat = useMemo(() => flatten(steps), [steps]);
  const playingStep = useApp((s) => (s.run.macroId === macro.id ? s.run.stepId : null));
  const running = useApp((s) => s.run.macroId === macro.id && s.run.status !== 'idle');

  /** Selects exactly these, and carries on from the last one. */
  const choose = useCallback((ids: string[]) => {
    setSelected(new Set(ids));
    setCursor(ids.at(-1) ?? null);
    anchor.current = ids[0] ?? null;
  }, []);
  const select = useCallback((id: string, mode: 'one' | 'toggle' | 'range') => {
    setFresh(null);
    setCursor(id);
    const from = mode === 'range' ? flat.findIndex((f) => f.step.id === anchor.current) : -1;
    if (from >= 0) {
      const to = flat.findIndex((f) => f.step.id === id);
      setSelected(new Set(flat.slice(Math.min(from, to), Math.max(from, to) + 1).map((f) => f.step.id)));
      return;
    }
    anchor.current = id;
    setSelected((before) => {
      if (mode !== 'toggle') return new Set([id]);
      const next = new Set(before);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, [flat]);
  const focusSteps = useCallback(() => list.current?.focus({ preventScroll: true }), []);

  const add = (type: StepType) => {
    const step = blank(type);
    const last = flat.filter((f) => selected.has(f.step.id)).at(-1);
    // After the selection, or inside a selected repeat that is still empty.
    const place: Place = !last ? { parentId: null, index: steps.length }
      : last.step.type === 'repeat' && !last.step.steps.length && type !== 'repeat' ? { parentId: last.step.id, index: 0 }
      : { parentId: last.parentId, index: last.index + 1 };
    change(insertSteps(steps, place, [step]));
    choose([step.id]);
    setFresh(step.id);
  };
  const remove = useCallback(() => {
    if (!flat.some((f) => selected.has(f.step.id))) return;
    const at = flat.findIndex((f) => selected.has(f.step.id));
    const next = removeSteps(steps, selected);
    change(next);
    const left = flatten(next);
    const neighbour = left[Math.min(at, left.length - 1)];
    choose(neighbour ? [neighbour.step.id] : []);
    focusSteps();
  }, [selected, flat, steps, change, choose, focusSteps]);
  const duplicate = useCallback(() => {
    const last = flat.filter((f) => selected.has(f.step.id)).at(-1);
    if (!last) return;
    const copies = freshIds(topmost(steps, selected));
    const top = flat.findLast((f) => topmost(steps, selected).at(-1)?.id === f.step.id)!;
    change(insertSteps(steps, { parentId: top.parentId, index: top.index + 1 }, copies));
    choose(copies.map((s) => s.id));
    focusSteps();
  }, [flat, selected, steps, change, choose, focusSteps]);
  const wrap = () => {
    const wrapped = wrapInRepeat(steps, selected);
    if (!wrapped) return;
    change(wrapped.steps);
    choose([wrapped.id]);
    focusSteps();
  };
  const nudge = useCallback((by: -1 | 1) => change(nudgeSteps(steps, selected, by)), [selected, steps, change]);
  /** Skips the selected steps, or turns them back on when all of them are skipped. */
  const skip = useCallback(() => {
    const chosen = flat.filter((f) => selected.has(f.step.id));
    if (!chosen.length) return;
    const off = chosen.some((f) => !f.step.off) ? true : undefined;
    change(chosen.reduce((all, f) => updateStep(all, f.step.id, (s) => ({ ...s, off })), steps));
  }, [flat, selected, steps, change]);
  const allOff = selected.size > 0 && flat.every((f) => !selected.has(f.step.id) || f.step.off);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // AltGr counts as Ctrl and Alt together, and types letters of its own.
      const command = (e.ctrlKey || e.metaKey) && !e.altKey ? letterOf(e) : '';
      if (document.querySelector('dialog[open], .menu')) return;
      // A number field where nothing was typed has no undo of its own to offer.
      const travels = (command === 'z' || command === 'y') && (e.target as HTMLElement).dataset?.clean !== undefined;
      if (editable(e.target) && !travels && command !== 's') return;
      const here = inSteps(e.target);
      const actions: [boolean, () => void][] = [
        [command === 'z' && !e.shiftKey, undo],
        [command === 'y' || (command === 'z' && e.shiftKey), redo],
        [command === 's', () => void flush()],
        [command === 'd', duplicate],
        [command === 'a', () => { choose(flat.map((f) => f.step.id)); focusSteps(); }],
        [here && (e.code === 'Delete' || e.code === 'Backspace'), remove],
        [here && e.altKey && e.code === 'ArrowUp', () => nudge(-1)],
        [here && e.altKey && e.code === 'ArrowDown', () => nudge(1)],
        [here && e.code === 'Space' && selected.size > 0, skip],
        [here && e.code === 'Enter' && selected.size === 1, () => side.current?.querySelector<HTMLElement>('.editor-panel :is(input, select, textarea, .capture)')?.focus()],
        [e.code === 'Escape', () => { choose([]); focusSteps(); }],
      ];
      const hit = actions.find(([on]) => on);
      if (hit) { e.preventDefault(); hit[1](); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo, flush, duplicate, remove, nudge, skip, choose, focusSteps, selected, flat]);

  const play = async () => {
    const saved = await flush();
    if (running) void run(window.frostkey.stop());
    else onPlay(saved ?? getApp().macros.find((m) => m.id === macro.id) ?? macro);
  };
  const agree = async () => {
    const saved = (await flush()) ?? macro;
    // Something else may have changed it while the last edit was being saved. Nobody has seen that yet.
    if (JSON.stringify(saved.steps) !== JSON.stringify(steps)) return toast('This macro just changed. Look at it again.', { kind: 'error' });
    await run(window.frostkey.confirmMacro(macro.id, saved.updatedAt));
  };

  const only = selected.size === 1 ? findStep(steps, [...selected][0]!) : undefined;
  const count = flat.filter((f) => selected.has(f.step.id)).length;

  return (
    <div className="split editor">
      <aside className="editor-side" ref={side}>
        <div className="editor-name">
          <IconButton icon="back" label="Back to macros" onClick={onBack} />
          <NameField value={macro.name} isNew={isNew} onChange={(name) => save({ name })} />
        </div>
        <div className="editor-panel scroll">
          {only ? (
            <StepPanel
              key={only.id} step={only} fresh={fresh === only.id}
              onChange={(next, field) => change(updateStep(steps, only.id, () => next), `${only.id}:${field}`)}
              onUnwrap={(next) => { change(next(steps)); choose([]); focusSteps(); }}
              onClose={() => { choose([]); focusSteps(); }}
            />
          ) : count > 1 ? (
            <div className="stack">
              <h2>{count} steps selected</h2>
              <Pill icon="repeat" onClick={wrap}>Repeat these</Pill>
            </div>
          ) : (
            <MacroPanel macro={macro} save={save} onAgree={() => void agree()} />
          )}
          {count > 0 && (
            <div className="step-actions" role="group" aria-label={count === 1 ? 'This step' : 'These steps'}>
              <button type="button" title="Ctrl + D" onClick={duplicate}><Icon name="copy" size={18} />Duplicate</button>
              <button type="button" title="Space" aria-pressed={allOff} onClick={skip}><Icon name={allOff ? 'show' : 'hide'} size={18} />{allOff ? 'Use' : 'Skip'}</button>
              <button type="button" title="Delete" onClick={remove}><Icon name="trash" size={18} />Delete</button>
            </div>
          )}
        </div>
        <Pill
          className="is-primary editor-play" icon={running ? 'stop' : 'play'}
          onClick={() => void play()}
        >
          {running ? 'Stop' : 'Play'}
        </Pill>
      </aside>

      <section className="editor-main">
        <div className="toolbar">
          <span className="toolbar-title">{flat.length === 1 ? '1 step' : `${flat.length.toLocaleString()} steps`}<small>{formatDuration(durationOf(steps) / macro.playback.speed)}</small></span>
          <IconButton icon="undo" label="Undo" disabled={!canUndo} onClick={undo} />
          <IconButton icon="redo" label="Redo" disabled={!canRedo} onClick={redo} />
        </div>
        <StepList
          ref={list} flat={flat} selected={selected} cursor={cursor} playing={playingStep} onSelect={select}
          onMove={(ids, place) => change(moveSteps(steps, ids, place))}
          onToggle={(id) => change(updateStep(steps, id, (s) => ({ ...s, off: s.off ? undefined : true })))}
        />
        <div className="adders" role="toolbar" aria-label="Add a step">
          {ADD.map((a) => (
            <button key={a.type} type="button" onClick={() => add(a.type)}><Icon name={a.icon} size={19} />{a.label}</button>
          ))}
        </div>
      </section>
    </div>
  );
}

function NameField({ value, isNew, onChange }: { value: string; isNew: boolean; onChange: (name: string) => void }) {
  /** What was typed, until it has been saved. */
  const [draft, setDraft] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // A new macro starts with its name ready to be typed over.
  useEffect(() => { if (isNew) input.current?.select(); }, [isNew]);
  // Never while someone is typing: the saved name has no space at its end yet.
  useEffect(() => { if (document.activeElement !== input.current) setDraft(null); }, [value]);
  return (
    <input
      ref={input} className="name-input" aria-label="Macro name" value={draft ?? value} maxLength={80}
      onChange={(e) => { setDraft(e.target.value); if (e.target.value.trim()) onChange(e.target.value.trim()); }}
      onBlur={() => setDraft((d) => (d?.trim() && d.trim() !== value ? d.trim() : null))}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
    />
  );
}

const MODES: { value: Playback['mode']; label: string }[] = [{ value: 'once', label: 'Once' }, { value: 'times', label: 'A set number of times' }, { value: 'until-stopped', label: 'Until I stop it' }];

function MacroPanel({ macro, save, onAgree }: { macro: Macro; save: (patch: { playback?: Playback }) => void; onAgree: () => void }) {
  const waits = useApp((s) => needsLook(macro, s.settings));
  const [playback, setPlayback] = useState(macro.playback);
  useEffect(() => setPlayback(macro.playback), [macro.playback]);
  const set = (patch: Partial<Playback>) => {
    const next = { ...playback, ...patch };
    setPlayback(next);
    save({ playback: next });
  };
  return (
    <div className="stack">
      {waits && (
        <div className="notice card">
          <p>{macro.unconfirmed === 'claude' ? 'Claude wrote these steps.' : 'This macro came from a file.'} {macro.hotkey ? 'Its hotkey is off until you have looked at them.' : 'Have a look before you play it.'}</p>
          <AgreeButton key={macro.updatedAt} onClick={onAgree}>{macro.hotkey ? `Turn on ${hotkeyLabel(macro.hotkey)}` : 'Looks good'}</AgreeButton>
        </div>
      )}
      <HotkeyField label="Hotkey" selfId={macro.id} value={macro.hotkey} clearable onChange={(hotkey) => void run(window.frostkey.updateMacro(macro.id, { hotkey }))} />
      <label className="field">Play it
        <select className="input card" value={playback.mode} onChange={(e) => set({ mode: e.target.value as Playback['mode'] })}>
          {MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
      </label>
      {playback.mode === 'times' && <NumberField label="Number of times" value={playback.times} min={1} max={100_000} onChange={(times) => set({ times })} />}
      {playback.mode !== 'once' && <NumberField label="Pause between rounds" suffix="ms" step={50} value={playback.gapMs} min={0} max={86_400_000} onChange={(gapMs) => set({ gapMs })} />}
      <Slider label="Speed" value={playback.speed} min={0.25} max={4} step={0.05} format={(v) => `${+v.toFixed(2)}×`} onChange={(speed) => set({ speed })} />
      {macro.hotkey && !waits && <p className="hint">Press the hotkey again to stop.</p>}
    </div>
  );
}
