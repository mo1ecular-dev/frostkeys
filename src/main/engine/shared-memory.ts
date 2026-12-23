import { HELD_SLOTS } from './input';

/** Numbers both threads read and write directly, so neither ever has to wait for the other's event loop. */
const WORD = { signal: 0, stop: 1, busy: 2, round: 3, step: 4, progress: 5 };
const HEADER = Object.keys(WORD).length;
const PROGRESS_SCALE = 1_000_000;

export const newMemory = (): SharedArrayBuffer => new SharedArrayBuffer((HEADER + HELD_SLOTS) * Int32Array.BYTES_PER_ELEMENT);

export function openMemory(buffer: SharedArrayBuffer) {
  const words = new Int32Array(buffer, 0, HEADER);
  const get = (word: number) => Atomics.load(words, word);
  const set = (word: number, value: number) => void Atomics.store(words, word, value);
  /** Wakes the worker so it looks at the stop flag and its messages. */
  const wake = () => {
    Atomics.add(words, WORD.signal, 1);
    Atomics.notify(words, WORD.signal);
  };
  return {
    held: new Int32Array(buffer, HEADER * Int32Array.BYTES_PER_ELEMENT, HELD_SLOTS),

    // Main side
    prepare(): void {
      set(WORD.stop, 0);
      set(WORD.round, 0);
      set(WORD.step, -1);
      set(WORD.progress, 0);
      set(WORD.busy, 1);
    },
    stop(): void {
      set(WORD.stop, 1);
      wake();
    },
    wake,
    /** Blocks until the worker has finished and let go of its keys. */
    waitUntilIdle(timeoutMs: number): void {
      Atomics.wait(words, WORD.busy, 1, timeoutMs);
    },
    status: () => ({ round: get(WORD.round), step: get(WORD.step), progress: get(WORD.progress) / PROGRESS_SCALE }),

    // Worker side
    signal: () => get(WORD.signal),
    /** Sleeps until woken by the main thread. Pass the signal read before checking for news, so none is missed. */
    sleep: (seen: number, ms: number): boolean => Atomics.wait(words, WORD.signal, seen, ms) === 'timed-out',
    stopped: () => get(WORD.stop) === 1,
    setRound: (round: number) => set(WORD.round, round),
    setStep: (step: number) => set(WORD.step, step),
    setProgress: (progress: number) => set(WORD.progress, Math.round(progress * PROGRESS_SCALE)),
    setIdle(): void {
      set(WORD.busy, 0);
      Atomics.notify(words, WORD.busy);
    },
  };
}
export type Memory = ReturnType<typeof openMemory>;
