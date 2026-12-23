import { DOUBLE_CLICK_GAP_MS, durationOf } from '../../shared/macro';
import type { Macro, Playback, Step } from '../../shared/types';
import type { Backend } from './backend';
import type { Input } from './input';
import { framesFor, glide } from './motion';
import { MIN_ACTION_MS, Timeline, type Clock } from './timeline';
import { requireKey } from './virtual-keys';

export interface Host extends Clock {
  /** Opens an app and returns when that is done. */
  launch(appId: string): void;
  onRound(round: number): void;
  /** Position of the step in stepIds, or -1 between rounds. */
  onStep(index: number): void;
  /** 0 to 1 through the current round. */
  onProgress(progress: number): void;
}

const RELEASE_POLL_MS = 5;
const RELEASE_TIMEOUT_MS = 1500;

/** Ids of all steps including nested ones. The worker reports steps by their place in this list. */
export function stepIds(steps: readonly Step[]): string[] {
  return steps.flatMap((s) => [s.id, ...(s.type === 'repeat' ? stepIds(s.steps) : [])]);
}

/** null means until stopped. */
export const roundsOf = (p: Playback): number | null =>
  p.mode === 'once' ? 1 : p.mode === 'times' ? Math.max(1, Math.round(p.times)) : null;

/** How many steps one round plays, counting every repetition. */
function countPlayed(steps: readonly Step[]): number {
  return steps.reduce((n, s) => n + (s.off ? 0 : s.type === 'repeat' ? s.times * countPlayed(s.steps) : 1), 0);
}

/** The keys of the hotkey that started the macro must be let go first, or they would change what it types. */
export function waitForRelease(codes: readonly string[], backend: Backend, clock: Clock): void {
  const keys = codes.map(requireKey);
  const deadline = clock.now() + RELEASE_TIMEOUT_MS;
  while (clock.now() < deadline && keys.some((k) => backend.isDown(k))) clock.sleepUntil(clock.now() + RELEASE_POLL_MS);
}

export class Runner {
  private readonly speed: number;
  private readonly timeline: Timeline;
  private readonly places = new Map<Step, number>();
  /** One round measured in milliseconds, or in steps when it takes no time at all. */
  private readonly size: number;
  private readonly timed: boolean;
  private played = 0;
  /** Whether the current step has taken any time yet. */
  private busy = false;

  constructor(
    private readonly macro: Macro,
    private readonly backend: Backend,
    private readonly input: Input,
    private readonly host: Host,
  ) {
    this.speed = Math.min(4, Math.max(0.25, macro.playback.speed || 1));
    this.timeline = new Timeline(host);
    const place = (steps: readonly Step[]) => steps.forEach((s) => {
      this.places.set(s, this.places.size);
      if (s.type === 'repeat') place(s.steps);
    });
    place(macro.steps);
    const duration = durationOf(macro.steps) / this.speed;
    this.timed = duration > 0;
    this.size = this.timed ? duration : countPlayed(macro.steps);
  }

  run(): void {
    if (countPlayed(this.macro.steps) === 0) return;
    const rounds = roundsOf(this.macro.playback);
    for (let round = 1; rounds === null || round <= rounds; round++) {
      if (round > 1 && this.macro.playback.gapMs > 0) {
        this.host.onStep(-1);
        this.timeline.pause(this.macro.playback.gapMs / this.speed, () => {});
      }
      this.played = 0;
      this.host.onRound(round);
      this.host.onProgress(0);
      this.playAll(this.macro.steps);
      this.host.onProgress(1);
    }
  }

  private playAll(steps: readonly Step[]): void {
    for (const step of steps) {
      if (step.off) continue;
      this.host.onStep(this.places.get(step)!);
      this.busy = false;
      this.play(step);
      // Steps that turn out to do nothing still take the minimum time, so looping them stays harmless.
      if (!this.busy) this.act(() => {});
      if (!this.timed && step.type !== 'repeat') this.advance(1);
    }
  }

  private play(step: Step): void {
    const { input, backend } = this;
    switch (step.type) {
      case 'key': {
        const key = requireKey(step.code);
        if (step.action !== 'up') this.act(() => input.key(key, true));
        if (step.action === 'tap') this.pause(step.holdMs);
        if (step.action !== 'down') this.act(() => input.key(key, false));
        break;
      }
      case 'text':
        for (const char of step.text.replace(/\r\n?/g, '\n')) {
          // Apps expect these two as real keys.
          if (char === '\n') this.act(() => this.tap('Enter'));
          else if (char === '\t') this.act(() => this.tap('Tab'));
          else this.act(() => backend.type(char));
          this.pause(step.delayMs);
        }
        break;
      case 'click': {
        const { at, button, action } = step;
        const press = () => {
          this.act(() => input.button(button, true));
          this.pause(step.holdMs);
          this.act(() => input.button(button, false));
        };
        if (at) this.act(() => backend.moveTo(at.x, at.y));
        if (action === 'down') this.act(() => input.button(button, true));
        else if (action === 'up') this.act(() => input.button(button, false));
        else press();
        if (action === 'double') {
          this.pause(DOUBLE_CLICK_GAP_MS);
          press();
        }
        break;
      }
      case 'move': {
        const relative = step.mode === 'relative';
        const from = relative ? { x: 0, y: 0 } : backend.pointer();
        const frames = framesFor(step.durationMs / this.speed);
        let last = { x: 0, y: 0 };
        for (const point of glide(step.x - from.x, step.y - from.y, frames)) {
          this.pause(step.durationMs / frames);
          if (point.x === last.x && point.y === last.y) continue;
          this.act(() => (relative ? backend.moveBy(point.x - last.x, point.y - last.y) : backend.moveTo(from.x + point.x, from.y + point.y)));
          last = point;
        }
        break;
      }
      case 'path':
        for (const [ms, x, y] of step.points) {
          this.pause(ms);
          this.act(() => backend.moveTo(x, y));
        }
        break;
      case 'scroll':
        // One notch at a time, like a real wheel. Many games ignore the size of a single wheel message.
        this.notches(step.dy, (n) => backend.wheel(0, n));
        this.notches(step.dx, (n) => backend.wheel(n, 0));
        break;
      case 'wait':
        this.pause(step.ms);
        break;
      case 'repeat':
        if (countPlayed(step.steps) > 0) for (let i = 0; i < step.times; i++) this.playAll(step.steps);
        break;
      case 'launch':
        this.act(() => this.host.launch(step.appId));
        this.timeline.restart();
        break;
    }
  }

  private tap(code: string): void {
    this.input.key(requireKey(code), true);
    this.input.key(requireKey(code), false);
  }

  private notches(amount: number, send: (notch: number) => void): void {
    for (let left = Math.abs(amount); left > 0; left--) this.act(() => send(Math.sign(amount) * Math.min(1, left)));
  }

  private act(action: () => void): void {
    this.timeline.act(action);
    this.busy = true;
  }

  /** `ms` is at normal speed. */
  private pause(ms: number): void {
    if (ms <= 0) return;
    const scaled = ms / this.speed;
    this.timeline.pause(scaled, (elapsed) => this.host.onProgress(Math.min(1, (this.played + elapsed) / this.size)));
    if (this.timed) this.advance(scaled);
    if (scaled >= MIN_ACTION_MS) this.busy = true;
  }

  private advance(amount: number): void {
    this.played += amount;
    this.host.onProgress(Math.min(1, this.played / this.size));
  }
}
