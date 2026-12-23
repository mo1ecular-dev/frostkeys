import { newId } from '../../shared/macro';
import type { Hotkey, MouseButton, Step } from '../../shared/types';
import { distance, type KeyEvent, type Modifiers, type MoveEvent, type RawEvent } from './events';

/** Shorter gaps are noise. Their time is carried over to the next wait, so nothing drifts. */
const MIN_WAIT_MS = 5;
/** A hand moves the mouse a little while clicking. */
const CLICK_SLOP_PX = 4;
/** Longer rests split a mouse trail, so the pause can be edited. */
const TRAIL_PAUSE_MS = 300;
/** Smaller movements between two actions are shaking, not a trail. */
const JITTER_PX = 2;
const SCROLL_GAP_MS = 150;
const SCROLL_SPAN_MS = 400;

export interface Region { x: number; y: number; width: number; height: number }

export interface ConvertOptions {
  /** When the recording ended, on the same clock as the events. */
  endedAt: number;
  ignore: readonly Hotkey[];
  /** Codes that were already down at the start. They count only once they are pressed again. */
  heldBefore: readonly string[];
  ignoreRegion?: Region;
}

const MODIFIER_OF: Record<string, keyof Modifiers> = {
  ControlLeft: 'ctrl', ControlRight: 'ctrl', AltLeft: 'alt', AltRight: 'alt',
  ShiftLeft: 'shift', ShiftRight: 'shift', MetaLeft: 'meta', MetaRight: 'meta',
};
export const modifierOf = (code: string): keyof Modifiers | undefined => MODIFIER_OF[code];

const matches = (h: Hotkey, e: KeyEvent): boolean =>
  h.code === e.name && h.ctrl === e.mods.ctrl && h.alt === e.mods.alt && h.shift === e.mods.shift && h.meta === e.mods.meta;

export function toSteps(recorded: readonly RawEvent[], options: ConvertOptions): Step[] {
  const { events, endedAt } = withoutFinalClick(withoutHotkeys(recorded, options), options);
  return buildSteps(withoutJitter([...events, ...missingReleases(events, endedAt)]));
}

/** Drops auto-repeat, releases without a press, and control hotkeys together with the modifiers held only for them. */
function withoutHotkeys(events: readonly RawEvent[], { ignore, heldBefore }: ConvertOptions): RawEvent[] {
  interface Press { code: string; used: boolean; dropped: boolean }
  const heldFromBefore = new Set(heldBefore);
  const open = new Map<string, Press>();
  const openButtons = new Set<MouseButton>();
  const kept: { event: RawEvent; press?: Press }[] = [];
  const useModifiers = () => { for (const p of open.values()) p.used = true; };

  for (const event of events) {
    if (event.kind !== 'key') {
      if (event.kind === 'button') {
        if (event.down) openButtons.add(event.button);
        else if (!openButtons.delete(event.button)) continue;
      }
      if (event.kind === 'wheel' || (event.kind === 'button' && event.down)) useModifiers();
      kept.push({ event });
      continue;
    }
    const press = open.get(event.code);
    if (!event.down) {
      heldFromBefore.delete(event.code);
      open.delete(event.code);
      if (press) kept.push({ event, press });
      continue;
    }
    if (press || heldFromBefore.has(event.code)) continue;
    const hotkey = ignore.some((h) => matches(h, event));
    if (hotkey) {
      for (const p of open.values()) if (modifierOf(p.code) && !p.used) p.dropped = true;
    } else if (!modifierOf(event.code)) {
      useModifiers();
    }
    const next: Press = { code: event.code, used: false, dropped: hotkey };
    open.set(event.code, next);
    kept.push({ event, press: next });
  }
  // The recording can end between the modifiers of the final hotkey and the key itself.
  for (const p of open.values()) {
    const modifier = modifierOf(p.code);
    if (modifier && !p.used && ignore.some((h) => h[modifier])) p.dropped = true;
  }
  return kept.filter((k) => !k.press?.dropped).map((k) => k.event);
}

const inside = (r: Region, p: { x: number; y: number }): boolean =>
  p.x >= r.x && p.y >= r.y && p.x < r.x + r.width && p.y < r.y + r.height;

/** Keys that press the button that has focus. */
const PRESSES_BUTTON = new Set(['Enter', 'NumpadEnter', 'Space']);

/** Cuts off the click on Frostkey's own stop button and the way there, or the key that pressed it. */
function withoutFinalClick(events: RawEvent[], { ignoreRegion, endedAt }: ConvertOptions): { events: RawEvent[]; endedAt: number } {
  const last = events.findLastIndex((e) => e.kind === 'wheel' || (e.kind !== 'move' && e.down));
  const press = events[last];
  if (!ignoreRegion || !press || press.kind === 'move' || press.kind === 'wheel') return { events, endedAt };
  if (press.kind === 'key') {
    if (!PRESSES_BUTTON.has(press.code)) return { events, endedAt };
    return { events: events.filter((e, i) => i < last || (i > last && !(e.kind === 'key' && e.code === press.code))), endedAt: press.t };
  }
  if (press.button !== 'left' || !inside(ignoreRegion, press)) return { events, endedAt };

  let start = last;
  while (events[start - 1]?.kind === 'move') start--;
  if (start === 0) {
    // Nothing but movement was recorded, so only the last stretch can have been the way to the button.
    const rest = events.slice(0, last).findLastIndex((e, i) => i > 0 && e.t - events[i - 1]!.t >= TRAIL_PAUSE_MS);
    start = Math.max(rest, 0);
  }
  const otherReleases = events.slice(last + 1).filter((e) => e.kind === 'key' || (e.kind === 'button' && e.button !== 'left'));
  return { events: [...events.slice(0, start), ...otherReleases], endedAt: events[start]!.t };
}

/** Releases for everything that is still down at the end, last pressed first. */
function missingReleases(events: readonly RawEvent[], endedAt: number): RawEvent[] {
  const open = new Map<string, Extract<RawEvent, { down: boolean }>>();
  let pointer = {};
  for (const e of events) {
    if (e.kind === 'move' || e.kind === 'button') pointer = { x: e.x, y: e.y };
    if (e.kind !== 'key' && e.kind !== 'button') continue;
    const name = e.kind === 'key' ? e.code : e.button;
    if (e.down) open.set(name, e);
    else open.delete(name);
  }
  const t = Math.max(endedAt, events.at(-1)?.t ?? 0);
  return [...open.values()].reverse().map((e) => ({ ...e, ...(e.kind === 'button' && pointer), t, down: false }));
}

/** Drops shaking while the mouse is meant to rest, so it does not split taps and scrolls. */
function withoutJitter(events: readonly RawEvent[]): RawEvent[] {
  const kept: RawEvent[] = [];
  let pointer: { x: number; y: number } | null = null;
  for (let i = 0; i < events.length; ) {
    let end = i;
    while (events[end]?.kind === 'move') end++;
    const trail = events.slice(i, end) as MoveEvent[];
    const from: { x: number; y: number } | null = pointer;
    if (trail.length && !(from && trail.every((p) => distance(p, from) < JITTER_PX))) {
      kept.push(...trail);
      pointer = trail.at(-1)!;
    }
    const next = events[end];
    if (next) kept.push(next);
    if (next?.kind === 'button') pointer = next;
    i = end + 1;
  }
  return kept;
}

function buildSteps(events: readonly RawEvent[]): Step[] {
  const steps: Step[] = [];
  const first = events[0];
  if (!first) return steps;
  /** Recorded time covered by the steps so far. Rounding errors stay in here instead of adding up. */
  let covered = first.t;
  const cover = (until: number): number => {
    const ms = Math.max(0, Math.round(until - covered));
    covered += ms;
    return ms;
  };
  const waitUntil = (t: number): void => {
    if (t - covered >= MIN_WAIT_MS) steps.push({ id: newId(), type: 'wait', ms: cover(t) });
  };

  for (let i = 0; i < events.length; ) {
    const e = events[i]!;
    switch (e.kind) {
      case 'key': {
        waitUntil(e.t);
        const next = events[i + 1];
        const tapped = e.down && next?.kind === 'key' && next.code === e.code;
        steps.push({
          id: newId(), type: 'key', code: e.code,
          action: tapped ? 'tap' : e.down ? 'down' : 'up',
          holdMs: tapped ? cover(next.t) : 0,
        });
        i += tapped ? 2 : 1;
        break;
      }
      case 'button': {
        waitUntil(e.t);
        const release = e.down ? clickRelease(events, i) : null;
        const up = release === null ? null : events[release]!;
        steps.push({
          id: newId(), type: 'click', button: e.button,
          action: up ? 'click' : e.down ? 'down' : 'up',
          at: { x: e.x, y: e.y },
          holdMs: up ? cover(up.t) : 0,
        });
        i = (release ?? i) + 1;
        break;
      }
      case 'wheel': {
        waitUntil(e.t);
        const direction = [Math.sign(e.dx), Math.sign(e.dy)];
        let { dx, dy } = e;
        let end = i + 1;
        for (let next = events[end]; next?.kind === 'wheel'; next = events[++end]) {
          const same = Math.sign(next.dx) === direction[0] && Math.sign(next.dy) === direction[1];
          if (!same || next.t - events[end - 1]!.t > SCROLL_GAP_MS || next.t - e.t > SCROLL_SPAN_MS) break;
          dx += next.dx;
          dy += next.dy;
        }
        steps.push({ id: newId(), type: 'scroll', dx, dy });
        i = end;
        break;
      }
      case 'move': {
        let end = i + 1;
        while (events[end]?.kind === 'move' && events[end]!.t - events[end - 1]!.t < TRAIL_PAUSE_MS) end++;
        const trail = events.slice(i, end) as MoveEvent[];
        waitUntil(e.t);
        steps.push({ id: newId(), type: 'path', points: trail.map((p) => [cover(p.t), p.x, p.y]) });
        i = end;
        break;
      }
    }
  }
  return steps;
}

/** Index of the release that completes a click, or null when it is a drag or something else happened meanwhile. */
function clickRelease(events: readonly RawEvent[], press: number): number | null {
  const down = events[press] as Extract<RawEvent, { kind: 'button' }>;
  for (let i = press + 1; i < events.length; i++) {
    const e = events[i]!;
    if (e.kind === 'key' || e.kind === 'wheel' || distance(e, down) > CLICK_SLOP_PX) return null;
    if (e.kind === 'button') return e.button === down.button && !e.down ? i : null;
  }
  return null;
}
