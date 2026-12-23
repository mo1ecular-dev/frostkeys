import { HELD_SLOTS, Input } from '../../src/main/engine/input';
import type { Backend } from '../../src/main/engine/backend';
import { Runner, type Host } from '../../src/main/engine/runner';
import { Stopped } from '../../src/main/engine/timeline';
import { DEFAULT_PLAYBACK } from '../../src/shared/macro';
import type { Macro, Playback, Step } from '../../src/shared/types';

type Distribute<T> = T extends unknown ? Omit<T, 'id'> : never;
let ids = 0;
export const step = (s: Distribute<Step>): Step => ({ id: `s${++ids}`, ...s }) as Step;

export const macro = (steps: Step[], playback: Partial<Playback> = {}): Macro => ({
  id: 'm', name: 'Test', hotkey: null, playback: { ...DEFAULT_PLAYBACK, ...playback }, steps,
  createdAt: 0, updatedAt: 0, lastRunAt: null, runCount: 0,
});

export interface Action { t: number; what: string }

/** Plays a macro on a simulated clock. `late` adds oversleep, `stopAt` stops the run at that time. */
export function simulate(m: Macro, options: { late?: () => number; stopAt?: number; fail?: (what: string) => void; launch?: (id: string) => void } = {}) {
  let now = 1000;
  const start = now;
  const actions: Action[] = [];
  const progress: number[] = [];
  const steps: number[] = [];
  const rounds: number[] = [];
  let at = { x: 100, y: 100 };
  const log = (what: string) => {
    options.fail?.(what);
    actions.push({ t: now - start, what });
  };
  const backend: Backend = {
    begin() {}, end() {}, close() {},
    key: (k, down) => log(`${k.code} ${down ? 'down' : 'up'}`),
    button: (b, down) => log(`${b} ${down ? 'down' : 'up'}`),
    moveTo(x, y) { log(`to ${x},${y}`); at = { x, y }; },
    moveBy(x, y) { log(`by ${x},${y}`); at = { x: at.x + x, y: at.y + y }; },
    wheel: (dx, dy) => log(`wheel ${dx},${dy}`),
    type: (c) => log(`type ${c}`),
    pointer: () => at,
    isDown: () => false,
    triggers: () => false,
    keyFromHook: () => undefined,
  };
  const held = new Int32Array(new SharedArrayBuffer(HELD_SLOTS * 4));
  const input = new Input(backend, held);
  const host: Host = {
    now: () => now,
    sleepUntil(time) {
      const stopAt = options.stopAt === undefined ? Infinity : start + options.stopAt;
      if (now >= stopAt) throw new Stopped();
      if (time <= now) return;
      now = Math.min(stopAt, time + (options.late?.() ?? 0));
      if (now >= stopAt) throw new Stopped();
    },
    launch: (id) => { log(`launch ${id}`); options.launch?.(id); },
    onRound: (r) => rounds.push(r),
    onStep: (i) => steps.push(i),
    onProgress: (p) => progress.push(p),
  };
  let error: unknown = null;
  try {
    new Runner(m, backend, input, host).run();
  } catch (e) {
    error = e;
  }
  const beforeRelease = actions.length;
  input.releaseAll();
  return { actions, released: actions.slice(beforeRelease).map((a) => a.what), progress, steps, rounds, held, input, error, elapsed: now - start, pass: (ms: number) => { now += ms; } };
}
