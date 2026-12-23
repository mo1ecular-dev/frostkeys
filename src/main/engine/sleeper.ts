import type { Memory } from './shared-memory';
import { Stopped, type Clock } from './timeline';

const SHORTEST_SPIN_MS = 1;
const LONGEST_SPIN_MS = 16;

/**
 * Sleeps most of the way and spins the rest. The spin grows when the system wakes us late, so timing
 * stays right even where the system refuses precise timers.
 */
export function createClock(memory: Memory): Clock {
  let lateness = 0;
  return {
    now: () => performance.now(),
    sleepUntil(time, relaxed = false) {
      for (;;) {
        const seen = memory.signal();
        if (memory.stopped()) throw new Stopped();
        const now = performance.now();
        const left = time - now;
        if (left <= 0) return;
        if (relaxed) {
          memory.sleep(seen, Math.ceil(left));
          continue;
        }
        const nap = left - Math.min(LONGEST_SPIN_MS, SHORTEST_SPIN_MS + 2 * lateness);
        if (nap <= 0) continue;
        if (memory.sleep(seen, nap)) lateness += 0.1 * (Math.max(0, performance.now() - now - nap) - lateness);
      }
    },
  };
}
