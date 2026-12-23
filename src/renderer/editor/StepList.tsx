import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type Ref } from 'react';
import { describeStep, type FlatStep, type Place } from '../../shared/steps';
import type { StepType } from '../../shared/types';
import { useApp } from '../lib/state';
import { Icon, type IconName } from '../ui/Icon';

const ROW = 52;
const OVERSCAN = 6;
export const STEP_ICON: Record<StepType, IconName> = {
  key: 'key', text: 'text', click: 'click', move: 'move', path: 'path', scroll: 'scroll', wait: 'wait', repeat: 'repeat', launch: 'launch',
};

interface Props {
  ref: Ref<HTMLDivElement>;
  flat: FlatStep[];
  selected: ReadonlySet<string>;
  /** The step the arrow keys move from. */
  cursor: string | null;
  playing: string | null;
  onSelect: (id: string, mode: 'one' | 'toggle' | 'range') => void;
  onMove: (ids: ReadonlySet<string>, to: Place) => void;
  onToggle: (id: string) => void;
}
/** Between two rows at some depth, or onto a repeat, which puts the steps at its end. */
interface Drag { ids: ReadonlySet<string>; line: number; depth: number; place: Place; onto: string | null }
const INDENT = 28;
/** Less than this is a click on the handle, not a drag. */
const DRAG_FROM_PX = 4;

/** Only draws the rows in view, so recordings with thousands of steps stay smooth. */
export function StepList({ ref, flat, selected, cursor, playing, onSelect, onMove, onToggle }: Props) {
  const apps = useApp((s) => s.apps);
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 600 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const pointer = useRef({ x: 0, y: 0 });

  useLayoutEffect(() => {
    const el = box.current!;
    const read = () => setView({ top: el.scrollTop, height: el.clientHeight });
    const sizes = new ResizeObserver(read);
    sizes.observe(el);
    el.addEventListener('scroll', read, { passive: true });
    return () => { sizes.disconnect(); el.removeEventListener('scroll', read); };
  }, []);

  // Keeps the step that was just added, moved to or played in view.
  const focusId = playing ?? cursor;
  const focusIndex = focusId ? flat.findIndex((f) => f.step.id === focusId) : -1;
  useEffect(() => {
    const el = box.current!;
    if (focusIndex < 0) return;
    const top = focusIndex * ROW;
    if (top < el.scrollTop) el.scrollTop = top - 8;
    else if (top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW - el.clientHeight + 8;
  }, [focusIndex, focusId]);

  const placeAt = (at: { x: number; y: number }, ids: ReadonlySet<string>): Drag => {
    const el = box.current!;
    const rect = el.getBoundingClientRect();
    const y = Math.max(0, at.y - rect.top + el.scrollTop) / ROW;
    const under = flat[Math.floor(y)];
    const part = y % 1;
    if (under?.step.type === 'repeat' && !ids.has(under.step.id) && part > 0.25 && part < 0.75) {
      return { ids, line: Math.floor(y), depth: under.depth, onto: under.step.id, place: { parentId: under.step.id, index: under.step.steps.length } };
    }
    const line = Math.min(flat.length, Math.round(y));
    // The steps being dragged leave their old place, so they are no neighbours of the new one.
    const moving = new Set(ids);
    for (const f of flat) if (f.parentId && moving.has(f.parentId)) moving.add(f.step.id);
    const stays = (f: FlatStep) => !moving.has(f.step.id);
    const above = flat.slice(0, line).findLast(stays);
    const below = flat.slice(line).find(stays);
    const places: Omit<Drag, 'ids' | 'line' | 'onto'>[] = [];
    // Right under a repeat, before its first step.
    if (above?.step.type === 'repeat' && (below?.parentId === above.step.id || above.step.steps.every((s) => moving.has(s.id)))) places.push({ depth: above.depth + 1, place: { parentId: above.step.id, index: 0 } });
    // After the row above, or after any repeat that ends with it. How far right the pointer is decides which.
    for (let f = above; f && f.depth >= (below?.depth ?? 0); f = flat.find((x) => x.step.id === f!.parentId)) places.push({ depth: f.depth, place: { parentId: f.parentId, index: f.index + 1 } });
    if (!above) places.push({ depth: 0, place: { parentId: null, index: 0 } });
    const wanted = (at.x - rect.left) / INDENT - 0.5;
    const best = places.reduce((a, b) => (Math.abs(b.depth - wanted) < Math.abs(a.depth - wanted) ? b : a));
    return { ids, line, onto: null, ...best };
  };

  const startDrag = (e: PointerEvent<HTMLElement>, id: string) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const ids = selected.has(id) ? selected : new Set([id]);
    if (!selected.has(id)) onSelect(id, 'one');
    const start = { x: e.clientX, y: e.clientY };
    pointer.current = start;
    let current: Drag | null = null;
    const update = () => { current = placeAt(pointer.current, ids); setDrag(current); };
    const move = (ev: globalThis.PointerEvent) => {
      pointer.current = { x: ev.clientX, y: ev.clientY };
      if (current || Math.hypot(ev.clientX - start.x, ev.clientY - start.y) >= DRAG_FROM_PX) update();
    };
    const scroller = setInterval(() => {
      if (!current) return;
      const el = box.current!;
      const r = el.getBoundingClientRect();
      const by = pointer.current.y < r.top + 30 ? -12 : pointer.current.y > r.bottom - 30 ? 12 : 0;
      if (by) { el.scrollTop += by; update(); }
    }, 16);
    const finish = (drop: boolean) => () => {
      clearInterval(scroller);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', done);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', escape, true);
      setDrag(null);
      if (drop && current) onMove(ids, current.place);
    };
    const done = finish(true);
    const cancel = finish(false);
    const escape = (ev: globalThis.KeyboardEvent) => { if (ev.key === 'Escape') { ev.stopPropagation(); cancel(); } };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', done);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', escape, true);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || !flat.length || e.target !== e.currentTarget) return;
    const at = flat.findIndex((f) => f.step.id === cursor);
    const page = Math.max(1, Math.floor(view.height / ROW) - 1);
    const by: Record<string, number> = { ArrowDown: 1, ArrowUp: at < 0 ? flat.length : -1, PageDown: page, PageUp: -page, Home: -flat.length, End: flat.length };
    const move = by[e.key];
    if (move === undefined) return;
    e.preventDefault();
    onSelect(flat[Math.min(flat.length - 1, Math.max(0, at + move))]!.step.id, e.shiftKey ? 'range' : 'one');
  };

  const from = Math.max(0, Math.floor(view.top / ROW) - OVERSCAN);
  const to = Math.min(flat.length, Math.ceil((view.top + view.height) / ROW) + OVERSCAN);

  return (
    <div
      className="steps scroll" tabIndex={0} role="listbox" aria-label="Steps" aria-multiselectable="true"
      aria-activedescendant={cursor && flat.some((f) => f.step.id === cursor) ? `step-${cursor}` : undefined} onKeyDown={onKeyDown}
      ref={(el) => { box.current = el; if (typeof ref === 'function') ref(el); else if (ref) ref.current = el; }}
    >
      {!flat.length && <div className="empty"><b>No steps yet</b><span>Pick what should happen first.</span></div>}
      <div className="steps-inner" style={{ height: flat.length * ROW }}>
        {flat.slice(from, to).map(({ step, depth }, i) => {
          const { title, detail } = describeStep(step, apps);
          const on = selected.has(step.id);
          return (
            <div
              key={step.id} id={`step-${step.id}`} role="option" aria-selected={on}
              className={`step ${on ? 'is-selected' : ''} ${step.off ? 'is-off' : ''} ${step.id === playing ? 'is-playing' : ''} ${drag?.ids.has(step.id) ? 'is-dragged' : ''} ${drag?.onto === step.id ? 'is-target' : ''} ${step.id === cursor ? 'is-cursor' : ''}`}
              style={{ top: (from + i) * ROW, left: depth * INDENT }}
              onClick={(e) => onSelect(step.id, e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'one')}
            >
              <span className="step-grip" title="Drag to move" onPointerDown={(e) => startDrag(e, step.id)} onClick={(e) => e.stopPropagation()}><Icon name="grip" size={18} /></span>
              <span className="step-icon"><Icon name={STEP_ICON[step.type]} size={19} /></span>
              <span className="step-title">{title}</span>
              <span className="step-detail">{detail}</span>
              <button type="button" tabIndex={-1} className="icon-button step-off" aria-label={step.off ? 'Turn step on' : 'Skip this step'} title={step.off ? 'Turn step on' : 'Skip this step'} onClick={(e) => { e.stopPropagation(); onToggle(step.id); }}>
                <Icon name={step.off ? 'hide' : 'show'} size={17} />
              </button>
            </div>
          );
        })}
        {drag && !drag.onto && <div className="drop-line" style={{ top: drag.line * ROW - 1, left: drag.depth * INDENT }} />}
      </div>
    </div>
  );
}
