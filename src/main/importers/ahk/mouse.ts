import { newId } from '../../../shared/macro';
import { LIMITS } from '../../../shared/schema';
import type { MouseButton, Step } from '../../../shared/types';

export interface MouseAction {
  button: MouseButton | 'wheel';
  /** Direction per notch, for the wheel. */
  dx: number;
  dy: number;
  x: number | null;
  y: number | null;
  count: number;
  action: 'click' | 'down' | 'up';
  relative: boolean;
}

const BUTTONS: Record<string, Partial<MouseAction> | 'unsupported'> = {
  left: { button: 'left' }, l: { button: 'left' }, right: { button: 'right' }, r: { button: 'right' }, middle: { button: 'middle' }, m: { button: 'middle' },
  lbutton: { button: 'left' }, rbutton: { button: 'right' }, mbutton: { button: 'middle' },
  wheelup: { button: 'wheel', dy: -1 }, wu: { button: 'wheel', dy: -1 }, wheeldown: { button: 'wheel', dy: 1 }, wd: { button: 'wheel', dy: 1 },
  wheelleft: { button: 'wheel', dx: -1 }, wl: { button: 'wheel', dx: -1 }, wheelright: { button: 'wheel', dx: 1 }, wr: { button: 'wheel', dx: 1 },
  x1: 'unsupported', x2: 'unsupported', xbutton1: 'unsupported', xbutton2: 'unsupported',
};
const OPTIONS: Record<string, Partial<MouseAction>> = {
  down: { action: 'down' }, d: { action: 'down' }, up: { action: 'up' }, u: { action: 'up' }, rel: { relative: true }, relative: { relative: true },
  screen: {}, window: {}, client: {},
};

/** Names Send uses for the mouse. {Left} and {Right} are arrow keys there. */
export const isMouseName = (name: string): boolean => /^([lrm]button|xbutton[12]|wheel(up|down|left|right))$/i.test(name);

/** Reads options such as "100, 200 Right 2". Returns a sentence when they cannot be used. */
export function readClick(options: string): MouseAction | string {
  const action: MouseAction = { button: 'left', dx: 0, dy: 0, x: null, y: null, count: 1, action: 'click', relative: false };
  const numbers: number[] = [];
  for (const word of options.toLowerCase().split(/[\s,]+/)) {
    if (!word) continue;
    if (/^[+-]?(\d+(\.\d*)?|0x[0-9a-f]+)$/.test(word)) {
      numbers.push(Number(word));
      continue;
    }
    const button = Object.hasOwn(BUTTONS, word) ? BUTTONS[word] : undefined;
    if (button === 'unsupported') return "Frostkey can't press the side buttons of a mouse, so the click was skipped.";
    const option = button ?? (Object.hasOwn(OPTIONS, word) ? OPTIONS[word] : undefined);
    if (!option) return `The click option "${word.slice(0, 40)}" isn't known, so the click was skipped.`;
    Object.assign(action, option);
  }
  // Two numbers are a position, a single one is how often to click.
  if (numbers.length >= 2) [action.x, action.y] = numbers as [number, number];
  const count = numbers.length === 1 ? numbers[0] : numbers[2];
  if (count !== undefined) action.count = count;
  return checked(action);
}

export function checked(action: MouseAction): MouseAction | string {
  const { x, y } = action;
  if ((x !== null && !isPosition(x)) || (y !== null && !isPosition(y))) return "The position isn't on any screen, so it was skipped.";
  return { ...action, count: Math.min(Math.max(Math.trunc(action.count), 0), action.button === 'wheel' ? 1000 : LIMITS.times) };
}
const isPosition = (n: number): boolean => Number.isFinite(n) && Math.abs(n) <= 100_000;

export function clickSteps(a: MouseAction, holdMs: number): Step[] {
  const out: Step[] = [];
  const at = a.x !== null && a.y !== null ? { x: Math.round(a.x), y: Math.round(a.y) } : null;
  const moveFirst = at && (a.relative || a.button === 'wheel' || (a.count === 0 && a.action === 'click'));
  if (moveFirst) out.push(moveStep(at.x, at.y, 0, a.relative));
  const point = moveFirst ? null : at;
  if (a.button === 'wheel') {
    if (a.count) out.push({ id: newId(), type: 'scroll', dx: a.dx * a.count || 0, dy: a.dy * a.count || 0 });
    return out;
  }
  const click = (action: 'click' | 'double' | 'down' | 'up'): Step => ({ id: newId(), type: 'click', button: a.button as MouseButton, action, at: point, holdMs });
  if (a.action !== 'click') out.push(click(a.action));
  else if (a.count === 1) out.push(click('click'));
  else if (a.count === 2) out.push(click('double'));
  else if (a.count > 2) out.push({ id: newId(), type: 'repeat', times: a.count, steps: [click('click')] });
  return out;
}

export const moveStep = (x: number, y: number, durationMs: number, relative: boolean): Step => (
  { id: newId(), type: 'move', mode: relative ? 'relative' : 'absolute', x: Math.round(x), y: Math.round(y), durationMs }
);

/**
 * How long AutoHotkey takes to glide the pointer. It covers 1/speed of the remaining way per step,
 * never less than 32 units, with 10 ms after each step. The distance is assumed to be a third of the screen.
 */
export function moveDuration(speed: number): number {
  const s = Math.min(Math.max(speed, 0), 100);
  if (!s) return 0;
  const distance = 65_535 / 3;
  return Math.round(10 * (s * Math.log(Math.max(distance / (32 * s), 1)) + s));
}
