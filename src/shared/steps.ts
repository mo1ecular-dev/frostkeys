import { formatDuration, newId } from './macro';
import { keyLabel, MODIFIER_CODES } from './keys';
import { spellOut } from './text';
import type { AppItem, RepeatStep, Step } from './types';

/** Pure edits on a step tree. They leave the input alone, and moving hands it back when nothing would move. */

export interface FlatStep { step: Step; depth: number; parentId: string | null; index: number }
/** A gap in the tree: before the child at `index` of `parentId`, or of the top level when null. */
export interface Place { parentId: string | null; index: number }

export function flatten(steps: readonly Step[], parentId: string | null = null, depth = 0, out: FlatStep[] = []): FlatStep[] {
  steps.forEach((step, index) => {
    out.push({ step, depth, parentId, index });
    if (step.type === 'repeat') flatten(step.steps, step.id, depth + 1, out);
  });
  return out;
}

export function updateStep(steps: readonly Step[], id: string, change: (step: Step) => Step): Step[] {
  return steps.map((s) => {
    if (s.id === id) return change(s);
    return s.type === 'repeat' ? { ...s, steps: updateStep(s.steps, id, change) } : s;
  });
}

export function removeSteps(steps: readonly Step[], ids: ReadonlySet<string>): Step[] {
  return steps.filter((s) => !ids.has(s.id)).map((s) => (s.type === 'repeat' ? { ...s, steps: removeSteps(s.steps, ids) } : s));
}

export function insertSteps(steps: readonly Step[], at: Place, items: readonly Step[]): Step[] {
  if (at.parentId === null) return [...steps.slice(0, at.index), ...items, ...steps.slice(at.index)];
  return updateStep(steps, at.parentId, (s) => (s.type === 'repeat' ? { ...s, steps: insertSteps(s.steps, { parentId: null, index: at.index }, items) } : s));
}

/** Selected steps in order, leaving out any whose parent is selected too, since they travel with it. */
export function topmost(steps: readonly Step[], ids: ReadonlySet<string>): Step[] {
  return steps.flatMap((s) => (ids.has(s.id) ? [s] : s.type === 'repeat' ? topmost(s.steps, ids) : []));
}

const contains = (steps: readonly Step[], id: string): boolean =>
  steps.some((s) => s.id === id || (s.type === 'repeat' && contains(s.steps, id)));

export function moveSteps(steps: Step[], ids: ReadonlySet<string>, to: Place): Step[] {
  const moving = topmost(steps, ids);
  const parent = to.parentId;
  // A repeat cannot be dropped into itself.
  if (!moving.length || (parent !== null && contains(moving, parent))) return steps;
  const siblings = parent === null ? steps : (findStep(steps, parent) as RepeatStep | undefined)?.steps;
  if (!siblings) return steps;
  const gone = siblings.slice(0, to.index).filter((s) => ids.has(s.id)).length;
  const moved = insertSteps(removeSteps(steps, ids), { parentId: parent, index: to.index - gone }, moving);
  const before = flatten(steps);
  return flatten(moved).some((f, i) => f.step.id !== before[i]!.step.id || f.parentId !== before[i]!.parentId) ? moved : steps;
}

/** Moves neighbouring steps one line up or down, which leads into and out of repeats. */
export function nudgeSteps(steps: Step[], ids: ReadonlySet<string>, by: -1 | 1): Step[] {
  const flat = flatten(steps);
  const chosen = topmost(steps, ids).map((s) => flat.find((f) => f.step.id === s.id)!);
  const edge = by < 0 ? chosen[0] : chosen.at(-1);
  if (!edge || chosen.some((f, i) => f.parentId !== edge.parentId || f.index !== chosen[0]!.index + i)) return steps;
  const next = flat.find((f) => f.parentId === edge.parentId && f.index === edge.index + by);
  if (next?.step.type === 'repeat') return moveSteps(steps, ids, { parentId: next.step.id, index: by < 0 ? next.step.steps.length : 0 });
  if (next) return moveSteps(steps, ids, { parentId: edge.parentId, index: by < 0 ? edge.index - 1 : edge.index + 2 });
  const parent = flat.find((f) => f.step.id === edge.parentId);
  return parent ? moveSteps(steps, ids, { parentId: parent.parentId, index: by < 0 ? parent.index : parent.index + 1 }) : steps;
}

export function findStep(steps: readonly Step[], id: string): Step | undefined {
  for (const s of steps) {
    if (s.id === id) return s;
    const inner = s.type === 'repeat' ? findStep(s.steps, id) : undefined;
    if (inner) return inner;
  }
  return undefined;
}

export const freshIds = (steps: readonly Step[]): Step[] =>
  steps.map((s) => (s.type === 'repeat' ? { ...s, id: newId(), steps: freshIds(s.steps) } : { ...s, id: newId() }));

/** Wraps the selected steps in a repeat placed where the first of them was. */
export function wrapInRepeat(steps: readonly Step[], ids: ReadonlySet<string>, times = 2): { steps: Step[]; id: string } | null {
  const first = flatten(steps).find((f) => ids.has(f.step.id));
  if (!first) return null;
  const repeat: RepeatStep = { id: newId(), type: 'repeat', times, steps: topmost(steps, ids) };
  return { steps: insertSteps(removeSteps(steps, ids), { parentId: first.parentId, index: first.index }, [repeat]), id: repeat.id };
}

export function unwrapRepeat(steps: readonly Step[], id: string): Step[] {
  return steps.flatMap((s): Step[] => {
    if (s.type !== 'repeat') return [s];
    return s.id === id ? s.steps : [{ ...s, steps: unwrapRepeat(s.steps, id) }];
  });
}

const BUTTON = { left: 'Left', right: 'Right', middle: 'Middle' } as const;
const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;

export function describeStep(s: Step, apps: readonly AppItem[]): { title: string; detail: string } {
  switch (s.type) {
    case 'key': {
      const verb = { tap: 'Press', down: 'Hold down', up: 'Let go of' }[s.action];
      return { title: `${verb} ${keyLabel(s.code)}`, detail: s.action === 'tap' ? `${s.holdMs} ms` : '' };
    }
    case 'text':
      return { title: s.text ? `Type "${spellOut(s.text)}"` : 'Type nothing yet', detail: plural([...s.text].length, 'character') };
    case 'click': {
      const verb = { click: 'click', double: 'double-click', down: 'button down', up: 'button up' }[s.action];
      return { title: `${BUTTON[s.button]} ${verb}`, detail: s.at ? `at ${s.at.x}, ${s.at.y}` : 'at the pointer' };
    }
    case 'move':
      return { title: s.mode === 'absolute' ? `Move to ${s.x}, ${s.y}` : `Move by ${s.x}, ${s.y}`, detail: s.durationMs ? `over ${formatDuration(s.durationMs)}` : 'instantly' };
    case 'path':
      return { title: 'Recorded mouse movement', detail: `${plural(s.points.length, 'point')}, ${formatDuration(s.points.reduce((t, p) => t + p[0], 0))}` };
    case 'scroll': {
      const parts = [s.dy && `${s.dy > 0 ? 'down' : 'up'} ${Math.abs(s.dy)}`, s.dx && `${s.dx > 0 ? 'right' : 'left'} ${Math.abs(s.dx)}`].filter(Boolean);
      return { title: parts.length ? `Scroll ${parts.join(', ')}` : 'Scroll nothing yet', detail: '' };
    }
    case 'wait':
      return { title: `Wait ${formatDuration(s.ms)}`, detail: '' };
    case 'repeat':
      return { title: `Repeat ${plural(s.times, 'time')}`, detail: s.steps.length ? plural(s.steps.length, 'step') : 'Drag steps in here' };
    case 'launch': {
      const app = apps.find((a) => a.id === s.appId);
      return { title: app ? `Open ${app.name}` : 'Open an app', detail: app ? '' : 'Choose which app' };
    }
  }
}

/** What a macro will do, one line for each thing, for someone deciding whether to allow it. Nothing is left out. */
export function outline(steps: readonly Step[], apps: readonly AppItem[]): string[] {
  const lines: string[] = [];
  const walk = (list: readonly Step[], indent: string): void => {
    const on = list.filter((s) => !s.off);
    for (let i = 0; i < on.length; i++) {
      const s = on[i]!;
      if (s.type === 'key') {
        // Keys that follow each other read best on one line: "Press Win + R, Enter".
        const parts: string[] = [];
        for (let next = chord(on, i); next; next = chord(on, i)) {
          parts.push(next.label);
          i = next.end;
        }
        if (parts.length) lines.push(`${indent}Press ${parts.join(', ')}`);
        if (parts.length) i--;
        else lines.push(`${indent}${describeStep(s, apps).title}`);
      } else if (s.type === 'text') {
        lines.push(`${indent}Type: ${spellOut(s.text)}`);
      } else if (s.type === 'repeat') {
        lines.push(`${indent}Repeat ${plural(s.times, 'time')}:`);
        walk(s.steps, `${indent}    `);
      } else {
        const { title, detail } = describeStep(s, apps);
        lines.push(`${indent}${title}${s.type === 'click' ? ` ${detail}` : ''}`);
      }
    }
  };
  walk(steps, '');
  return lines.length ? lines : ['Nothing'];
}

/** Everybody says Ctrl, not Left Ctrl. */
const modifier = (code: string): string => keyLabel(code).replace(/^Left /, '');

/** Reads one key press starting at `from`, with the modifiers held around it. null for a key that is only held or let go. */
function chord(steps: readonly Step[], from: number): { label: string; end: number } | null {
  const first = steps[from];
  if (first?.type !== 'key') return null;
  const held: string[] = [];
  let i = from;
  for (let s = steps[i]; s?.type === 'key' && s.action === 'down' && MODIFIER_CODES.has(s.code); s = steps[++i]) held.push(s.code);
  const main = steps[i];
  if (held.length && main?.type === 'key' && main.action === 'tap') {
    const ups = steps.slice(i + 1, i + 1 + held.length).map((s) => (s.type === 'key' && s.action === 'up' ? s.code : ''));
    // Each of them once, or one would stay down and change what the next keys do.
    if (new Set(held).size === held.length && held.every((code) => ups.includes(code))) {
      return { label: [...held.map(modifier), keyLabel(main.code)].join(' + '), end: i + 1 + held.length };
    }
  }
  return first.action === 'tap' ? { label: keyLabel(first.code), end: from + 1 } : null;
}
