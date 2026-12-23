import { KEYS, type KeyDef } from '../../shared/keys';
import type { MouseButton } from '../../shared/types';
import type { Backend } from './backend';

const BUTTONS: readonly MouseButton[] = ['left', 'right', 'middle'];
const slotOfKey = new Map(KEYS.map((k, i) => [k.code, i]));
const slotOfButton = (button: MouseButton): number => KEYS.length + BUTTONS.indexOf(button);

export const HELD_SLOTS = KEYS.length + BUTTONS.length;

/** System hotkeys reach the main process a little after the key press that set them off. */
const RECENT_MS = 150;
const CLOCK_RANGE = 0x7fffffff;
/** Whole milliseconds that mean the same on every thread, unlike performance.now(). Starts over every 24 days. */
const sharedNow = (): number => Number(process.hrtime.bigint() / 1_000_000n) % CLOCK_RANGE;

/**
 * Presses keys and buttons while keeping note of everything that is down. The notes live in shared
 * memory, so the main thread can let go of them even when the worker is gone.
 * A note is above 0 while down (the order of the presses) and below 0 afterwards (the time of the release).
 */
export class Input {
  private presses = 0;

  constructor(
    private readonly backend: Backend,
    private readonly held: Int32Array,
    private readonly now: () => number = sharedNow,
  ) {}

  key(key: KeyDef, down: boolean): void {
    this.change(slotOfKey.get(key.code)!, down, () => this.backend.key(key, down));
  }
  button(button: MouseButton, down: boolean): void {
    this.change(slotOfButton(button), down, () => this.backend.button(button, down));
  }

  private change(slot: number, down: boolean, send: () => void): void {
    // Noted before the press and changed after the release: one release too many is harmless, one too few is not.
    if (down) Atomics.store(this.held, slot, ++this.presses);
    send();
    if (!down) Atomics.store(this.held, slot, -1 - this.now());
  }

  /** Lets go of everything, last pressed first. Whatever the system refuses stays noted for another try. */
  releaseAll(): void {
    const down = Array.from(this.held, (order, slot) => ({ order, slot })).filter((h) => h.order > 0);
    for (const { slot } of down.sort((a, b) => b.order - a.order)) {
      const key = KEYS[slot];
      try {
        if (key) this.key(key, false);
        else this.button(BUTTONS[slot - KEYS.length]!, false);
      } catch {
        // Still noted as held, so the caller can try again.
      }
    }
  }
}

export const anyHeld = (held: Int32Array): boolean => held.some((order) => order > 0);

/** The keys a macro is pressing now or let go of a moment ago. */
export function recentKeys(held: Int32Array, now = sharedNow()): KeyDef[] {
  return KEYS.filter((_, slot) => {
    const note = Atomics.load(held, slot);
    if (note >= 0) return note > 0;
    const age = (now - (-1 - note) + CLOCK_RANGE) % CLOCK_RANGE;
    return age <= RECENT_MS;
  });
}
