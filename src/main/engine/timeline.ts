export interface Clock {
  now(): number;
  /**
   * Returns once `time` has come, or at once when it has passed. Throws Stopped when the run was stopped.
   * `relaxed` may return a little late but leaves the processor alone.
   */
  sleepUntil(time: number, relaxed?: boolean): void;
}

export class Stopped extends Error {
  constructor() {
    super('Stopped.');
  }
}

/** Keeps endless loops without waits from flooding the system. */
export const MIN_ACTION_MS = 1;
/**
 * Small delays are made up for later, so they never add up. After a longer hiccup the rest of the
 * macro shifts instead, because games care about how long things take, not about the clock.
 */
const MAX_DEBT_MS = 8;
/** After this many actions without a wait between them, saving power matters more than being on time. */
const BURST_ACTIONS = 25;
/** Longest stretch without a progress update. */
const TICK_MS = 50;

/** Runs actions against one ideal schedule. */
export class Timeline {
  private due: number;
  private lastAction = -Infinity;
  private burst = 0;

  constructor(private readonly clock: Clock) {
    this.due = clock.now();
  }

  act(action: () => void): void {
    this.clock.sleepUntil(this.lastAction + MIN_ACTION_MS, ++this.burst > BURST_ACTIONS);
    action();
    this.lastAction = this.clock.now();
    this.due = Math.max(this.due, this.lastAction - MAX_DEBT_MS);
  }

  /** Waits, catching up on earlier delays but never by more than half of this wait. */
  pause(ms: number, onTick: (elapsedMs: number) => void): void {
    this.burst = 0;
    this.due += ms;
    const end = Math.max(this.due, this.clock.now() + ms / 2);
    for (let left = end - this.clock.now(); left > TICK_MS; left = end - this.clock.now()) {
      onTick(Math.max(0, ms - left));
      this.clock.sleepUntil(end - left + TICK_MS);
    }
    this.clock.sleepUntil(end);
    onTick(ms);
  }

  /** Forget the schedule after something that takes as long as it takes, such as opening an app. */
  restart(): void {
    this.due = this.clock.now();
  }
}
