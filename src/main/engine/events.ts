import type { Hotkey, MouseButton } from '../../shared/types';

export type Modifiers = Pick<Hotkey, 'ctrl' | 'alt' | 'shift' | 'meta'>;

/** What the recorder keeps of a system input event. `t` is in milliseconds. */
export type RawEvent = { t: number } & (
  | {
      kind: 'key';
      /** The key by its place on the keyboard. This is what gets recorded. */
      code: string;
      /** The key as system hotkeys name it. Differs from code on layouts such as AZERTY. */
      name: string;
      down: boolean;
      mods: Modifiers;
    }
  | { kind: 'button'; button: MouseButton; down: boolean; x: number; y: number }
  | { kind: 'move'; x: number; y: number }
  | { kind: 'wheel'; dx: number; dy: number }
);
export type KeyEvent = Extract<RawEvent, { kind: 'key' }>;
export type MoveEvent = Extract<RawEvent, { kind: 'move' }>;

const SAMPLE_MS = 8;
const SAMPLE_PX = 2;
/** A pause this long means the pointer rested at its last position, which must be kept. */
const REST_MS = 3 * SAMPLE_MS;

export const distance = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Adds an event. Mouse moves are thinned out as they come in, because a gaming mouse reports up to
 * 8000 of them per second. The newest position is always kept.
 */
export function addEvent(events: RawEvent[], event: RawEvent): void {
  const last = events.at(-1);
  const before = events.at(-2);
  if (event.kind === 'move' && last?.kind === 'move' && before?.kind === 'move') {
    const tooClose = last.t - before.t < SAMPLE_MS || distance(last, before) < SAMPLE_PX;
    if (tooClose && event.t - last.t < REST_MS) events.pop();
  }
  events.push(event);
}

/** Windows stamps input with a clock that only moves every 16 ms. */
const STAMP_STEP_MS = process.platform === 'win32' ? 16 : 1;
const CLOCK_JUMP_MS = 500;

/**
 * Works out when an event really happened. Arrival times are exact but late whenever the app is busy,
 * and system stamps are never late but coarse, so each one corrects the other.
 */
export function createStamper(stepMs = STAMP_STEP_MS): (arrived: number, stamp: number) => number {
  let offset = Infinity;
  let last = -Infinity;
  return (arrived, stamp) => {
    offset = Math.min(offset, arrived - stamp);
    let t = Math.min(arrived, offset + stamp + stepMs);
    if (arrived - t > CLOCK_JUMP_MS) {
      offset = arrived - stamp;
      t = arrived;
    }
    last = Math.max(last, t);
    return last;
  };
}
