import { newId } from '../../../shared/macro';
import { LIMITS } from '../../../shared/schema';
import type { RepeatStep, Step } from '../../../shared/types';
import type { Notes } from '../notes';

/** A loop without an end. A macro can only repeat like that as a whole. */
export interface Endless {
  type: 'endless';
  line: number;
  /** Made with SetTimer. */
  timer: boolean;
  off?: boolean;
  steps: Draft[];
}
export type Draft = Exclude<Step, RepeatStep> | (Omit<RepeatStep, 'steps'> & { steps: Draft[] }) | Endless;

export const isEndless = (s: Draft): s is Endless => s.type === 'endless';
export const turnedOff = (s: Draft): Draft => ({ ...s, off: true });
const isRelease = (s: Draft): boolean => (s.type === 'key' || s.type === 'click') && s.action === 'up';
export const onlyReleases = (list: readonly Draft[]): boolean => list.some(isRelease) && list.every((s) => isRelease(s) || s.type === 'wait');

export interface Settled {
  steps: Step[];
  /** The whole macro repeats until it is stopped. */
  endless: boolean;
}

/** Turns the steps of a script into a macro. An endless loop becomes "repeat until stopped" when nothing comes before it. */
export function settle(list: readonly Draft[], line: number, notes: Notes): Settled {
  const at = list.findIndex((s) => isEndless(s) && !s.off);
  if (at < 0) return keepHolding(finite(list, notes), line, notes);
  const loop = list[at] as Endless;
  const before = list.slice(0, at);
  const after = list.slice(at + 1);
  for (const s of after) {
    if (!s.off && isEndless(s) && s.timer) notes.at(s.line, 'A macro can only have one timer that repeats, so this one was left out.');
  }
  if (after.some((s) => !s.off && !isEndless(s))) notes.at(loop.line, 'This loop repeats until you stop it, so the steps after it were left out.');

  const unused = finite(after.filter((s) => s.off), notes);
  const started = before.filter((s) => !s.off);
  if (started.some((s) => s.type !== 'wait')) return { steps: [...finite([...before, loop], notes), ...unused], endless: false };
  if (started.length) notes.at(loop.line, 'The pause before this loop was left out, so the whole macro can repeat until you stop it.');
  return { steps: [...finite(before.filter((s) => s.off), notes), ...finite(loop.steps, notes), ...unused], endless: true };
}

/** Scripts can press a key and leave it down. Frostkey lets go of everything when a macro ends, so such a macro must not end by itself. */
function keepHolding(steps: Step[], line: number, notes: Notes): Settled {
  const held = new Set<string>();
  const follow = (list: readonly Step[]) => {
    for (const s of list) {
      if (s.off) continue;
      if (s.type === 'repeat') follow(s.steps);
      if (s.type !== 'key' && s.type !== 'click') continue;
      const name = s.type === 'key' ? s.code : s.button;
      if (s.action === 'down') held.add(name);
      else held.delete(name);
    }
  };
  follow(steps);
  if (!held.size) return { steps, endless: false };
  notes.at(line, 'The script leaves a key or button pressed. The macro holds it until you stop it.');
  return { steps: [...steps, { id: newId(), type: 'wait', ms: LIMITS.waitMs }], endless: true };
}

function finite(list: readonly Draft[], notes: Notes): Step[] {
  const out: Step[] = [];
  for (const step of list) {
    const last = out.at(-1);
    if (step.type === 'endless') {
      if (!step.off) notes.at(step.line, `Only a whole macro can repeat without end. This loop follows other steps, so it repeats ${LIMITS.times.toLocaleString('en-US')} times instead.`);
      out.push({ id: newId(), type: 'repeat', times: LIMITS.times, steps: finite(step.steps, notes), ...(step.off && { off: true }) });
    } else if (step.type === 'repeat') {
      out.push({ ...step, steps: finite(step.steps, notes) });
    } else if (step.type === 'wait' && last?.type === 'wait' && !last.off === !step.off && last.ms + step.ms <= LIMITS.waitMs) {
      out[out.length - 1] = { ...last, ms: last.ms + step.ms };
    } else {
      out.push(step);
    }
  }
  return out;
}
