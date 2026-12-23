import { keyByCode, keyByHook } from '../../shared/keys';
import type { Hotkey, Macro, RecordState, RunState, Step } from '../../shared/types';
import { openBackend, type Backend, type Point } from './backend';
import { listen, loadHook, type Hook } from './hook';
import type { RunOutcome } from './messages';
import { createNotifier } from './notifier';
import { Player } from './player';
import { Recorder } from './recorder';
import { roundsOf, stepIds } from './runner';
import type { Region } from './to-steps';

export type { Region, RunOutcome };

export interface Engine {
  readonly run: RunState;
  readonly record: RecordState;
  /**
   * Rejects (readable Error) if something is already running or recording. Resolves when the macro ends.
   * waitForRelease: keys (KeyboardEvent.code) that must be let go before the first step, for at most 1.5 seconds.
   */
  play(macro: Macro, opts: { delayMs: number; waitForRelease?: string[] }): Promise<RunOutcome>;
  stop(): void;
  /** ignore = control hotkeys whose key presses must never end up in the recording. */
  startRecording(opts: { countdownMs: number; mouseMoves: boolean; ignore: Hotkey[] }): Promise<void>;
  /**
   * ignoreRegion: when the recording was ended by clicking inside this region (one of our own windows),
   * that final click and the mouse travel to it are dropped.
   */
  finishRecording(opts?: { ignoreRegion?: Region }): Step[];
  cancelRecording(): void;
  /** Next left click anywhere, or null on Escape or when the signal aborts. */
  pickPoint(signal: AbortSignal): Promise<Point | null>;
  /**
   * Whether a key is down right now, named the way system hotkeys name it (the printed letter on layouts such as AZERTY).
   * Never throws. False for unknown keys and until the system is ready.
   */
  isDown(code: string): boolean;
  /**
   * Whether the macro itself is pressing a key, or let go of it within the last 150 ms. Named like isDown, and just
   * as safe to call. False for keys that only the person presses. Also true for keys that set off the same hotkey,
   * such as Num Enter for Enter.
   */
  isPressing(code: string): boolean;
  /** Run or record state changed. Status changes are reported at once, the rest at most 20 times a second. */
  onChange(listener: () => void): () => void;
  dispose(): Promise<void>;
}

const IDLE_RUN: RunState = {
  status: 'idle', macroId: null, macroName: null, round: 0, rounds: null, stepId: null, progress: 0, startsAt: null,
};
const IDLE_RECORD: RecordState = { status: 'idle', startsAt: null, startedAt: null, events: 0 };
const POLL_MS = 50;

/** Resolves after the time has passed, or as soon as the signal aborts. */
function countdown(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}

export function createEngine(deps: { workerFile: string; launchApp(appId: string): Promise<void> }): Engine {
  const notifier = createNotifier();
  let run = IDLE_RUN;
  let record = IDLE_RECORD;
  let running = new AbortController();
  let recording = new AbortController();
  let picking: AbortController | null = null;

  let backend: Backend | null = null;
  let opening: Promise<Backend> | null = null;
  /** A failure is tried again next time. */
  function backendOnce(): Promise<Backend> {
    opening ??= openBackend().then(
      (opened) => (backend = opened),
      (e: unknown) => {
        opening = null;
        throw e;
      },
    );
    return opening;
  }
  // Opened right away for isDown, and because a crashed worker leaves no time to load anything.
  backendOnce().catch(() => {});

  const player = new Player(deps.workerFile, deps.launchApp, () => backend);
  const recorder = new Recorder(() => {
    if (record.status !== 'recording') return;
    record = { ...record, events: recorder.count };
    notifier.soon();
  });

  function setRun(next: RunState): void {
    run = next;
    notifier.now();
  }
  function setRecord(next: RecordState): void {
    record = next;
    notifier.now();
  }

  function assertFree(): void {
    if (run.status !== 'idle') throw new Error(`"${run.macroName}" is already running.`);
    if (record.status !== 'idle') throw new Error('Finish the recording first.');
    if (picking) throw new Error('Finish picking a point first.');
  }

  function followRun(ids: readonly string[]): () => void {
    const timer = setInterval(() => {
      const { round, step, progress } = player.status();
      const stepId = ids[step] ?? null;
      if (round !== run.round || stepId !== run.stepId || progress !== run.progress) setRun({ ...run, round, stepId, progress });
    }, POLL_MS);
    return () => clearInterval(timer);
  }

  function endRecording(): void {
    recording.abort();
    recorder.stop();
    if (record.status !== 'idle') setRecord(IDLE_RECORD);
  }

  return {
    get run() { return run; },
    get record() { return record; },

    async play(macro, { delayMs, waitForRelease = [] }) {
      assertFree();
      const { signal } = (running = new AbortController());
      const base: RunState = { ...IDLE_RUN, macroId: macro.id, macroName: macro.name, rounds: roundsOf(macro.playback) };
      try {
        if (delayMs > 0) {
          setRun({ ...base, status: 'countdown', startsAt: Date.now() + delayMs });
          await countdown(delayMs, signal);
        }
        if (signal.aborted) return { reason: 'stopped' };
        setRun({ ...base, status: 'running' });
        const unfollow = followRun(stepIds(macro.steps));
        try {
          return await player.play(macro, waitForRelease);
        } finally {
          unfollow();
        }
      } finally {
        setRun(IDLE_RUN);
      }
    },

    stop() {
      running.abort();
      player.stop();
    },

    async startRecording({ countdownMs, mouseMoves, ignore }) {
      assertFree();
      const { signal } = (recording = new AbortController());
      const startsAt = Date.now() + countdownMs;
      setRecord({ ...IDLE_RECORD, status: 'countdown', startsAt });
      try {
        // Opened before the countdown, so nobody counts down to an error.
        const system = await backendOnce();
        const hook = await loadHook();
        await countdown(startsAt - Date.now(), signal);
        if (signal.aborted) return;
        recorder.start(hook, system, { mouseMoves, ignore, keepHeldKeys: countdownMs > 0 });
        setRecord({ status: 'recording', startsAt: null, startedAt: Date.now(), events: recorder.count });
      } catch (e) {
        if (!signal.aborted) endRecording();
        throw e;
      }
    },

    finishRecording({ ignoreRegion } = {}) {
      const steps = record.status === 'recording' ? recorder.finish(ignoreRegion) : [];
      endRecording();
      return steps;
    },

    cancelRecording: endRecording,

    async pickPoint(signal) {
      assertFree();
      const own = (picking = new AbortController());
      const stop = AbortSignal.any([signal, own.signal]);
      try {
        await backendOnce();
        return await nextClick(await loadHook(), stop);
      } finally {
        picking = null;
      }
    },

    isDown(code) {
      const key = keyByCode(code);
      return !!key && !!backend?.isDown(key);
    },

    isPressing(code) {
      const hotkey = keyByCode(code);
      return !!hotkey && player.recentKeys().some((key) => backend?.triggers(key, hotkey) ?? key.code === code);
    },

    onChange: notifier.subscribe,

    async dispose() {
      running.abort();
      endRecording();
      picking?.abort();
      await player.dispose();
      notifier.dispose();
      const open = backend;
      backend = null;
      open?.close();
    },
  };
}

function nextClick(hook: Hook, signal: AbortSignal): Promise<Point | null> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return resolve(null);
    let point: Point | null = null;
    const finish = (result: Point | null) => {
      signal.removeEventListener('abort', cancel);
      stop();
      resolve(result);
    };
    const cancel = () => finish(null);
    let stop = () => {};
    try {
      stop = listen(hook, keyByHook, (event) => {
        if (event.kind === 'key' && event.down && event.code === 'Escape') finish(null);
        if (event.kind !== 'button' || event.button !== 'left') return;
        // The position of the press counts, but wait for the release so the click is over before the app reacts.
        if (event.down) point ??= { x: event.x, y: event.y };
        else if (point) finish(point);
      });
    } catch (e) {
      return reject(e);
    }
    signal.addEventListener('abort', cancel);
  });
}
