import { keyLabel } from '../../shared/keys';
import { countSteps, durationOf, formatDuration } from '../../shared/macro';
import { LIMITS, stepsSchema } from '../../shared/schema';
import type { AppItem, PathStep, Step } from '../../shared/types';
import { stepInput, type StepInput } from './definitions';
import { toKeyCode } from './keys';
import { problem } from './problem';

/** Trails and repeats longer than this are shown to Claude in short form. */
const FULL_PATH_POINTS = 12;
const FULL_REPEAT_STEPS = 300;

// Finding steps. Claude sees ids shortened to save space, so the short form is accepted as well.

const SHORT_ID = 8;
const shorten = (id: string): string => id.slice(0, SHORT_ID);

export interface StepIndex {
  find(ref: string): Step | undefined;
  /** The short form of an id, or all of it when two steps would look the same. */
  short(id: string): string;
}
export function indexSteps(steps: readonly Step[]): StepIndex {
  const byId = new Map<string, Step>();
  const byShort = new Map<string, Step | null>();
  const walk = (list: readonly Step[]) => {
    for (const s of list) {
      const short = shorten(s.id);
      byId.set(s.id, s);
      byShort.set(short, byShort.has(short) ? null : s);
      if (s.type === 'repeat') walk(s.steps);
    }
  };
  walk(steps);
  return {
    find: (ref) => byId.get(ref) ?? byShort.get(ref) ?? undefined,
    short: (id) => (byShort.get(shorten(id)) ? shorten(id) : id),
  };
}

// Reading steps Claude sends

export interface Known {
  /** Steps the macro already has. Used to fill in contents that were shown in short form. */
  saved: StepIndex;
  apps: readonly AppItem[];
}

/** Checks steps, fills in defaults and turns friendly names into the ones Frostkey stores. */
export function readSteps(input: readonly unknown[], known: Known): Step[] {
  return finish(input.map((raw, i) => readStep(raw, known, [i])));
}
/** The same for one step that is being changed. */
export function readOneStep(input: unknown, known: Known): Step {
  return finish([readStep(input, known, [])])[0]!;
}
function finish(steps: unknown[]): Step[] {
  const result = stepsSchema.safeParse(steps);
  if (!result.success) throw new Error(problem(result.error));
  return result.data;
}

/** position is where the step sits, such as [2, 0] for the first step inside the third one. */
function readStep(raw: unknown, known: Known, position: number[]): unknown {
  const parsed = stepInput.safeParse(raw);
  const where = position.length ? `Step ${position.map((n) => n + 1).join('.')}` : '';
  if (!parsed.success) {
    const text = problem(parsed.error);
    throw new Error(where ? `${where}: ${text}` : text);
  }
  const step = keepFullId(parsed.data, known.saved);
  if (step.type === 'repeat' && step.steps) {
    if (position.length >= LIMITS.depth) throw new Error(`Repeats can be nested ${LIMITS.depth} levels deep at most.`);
    return { ...step, steps: step.steps.map((s, i) => readStep(s, known, [...position, i])) };
  }
  try {
    switch (step.type) {
      case 'key':
        return { ...step, code: toKeyCode(step.code) };
      case 'launch':
        return { ...step, appId: findApp(known.apps, step.appId).id };
      case 'path':
        return { ...step, points: step.points ?? savedStep(step, known.saved).points };
      case 'repeat':
        return { ...step, steps: savedStep(step, known.saved).steps };
      default:
        return step;
    }
  } catch (e) {
    throw new Error(where ? `${where}: ${(e as Error).message}` : (e as Error).message);
  }
}

const keepFullId = (step: StepInput, saved: StepIndex): StepInput => (step.id ? { ...step, id: saved.find(step.id)?.id ?? step.id } : step);

function savedStep<T extends 'path' | 'repeat'>(step: { type: T; id?: string | undefined }, saved: StepIndex): Extract<Step, { type: T }> {
  const found = step.id ? saved.find(step.id) : undefined;
  if (found?.type === step.type) return found as Extract<Step, { type: T }>;
  const missing = step.type === 'path' ? 'points' : 'steps';
  throw new Error(`This ${step.type} step has no ${missing}. Add ${missing}, or use the id of a ${step.type} step that is already in the macro.`);
}

/** Finds something by id, or by name when exactly one has it. */
export function findByName<T extends { id: string; name: string }>(items: readonly T[], ref: string): T | undefined {
  const wanted = ref.trim().toLowerCase();
  const named = items.filter((i) => i.name.trim().toLowerCase() === wanted);
  return items.find((i) => i.id === ref) ?? (named.length === 1 ? named[0] : undefined);
}
export function findApp(apps: readonly AppItem[], ref: string): AppItem {
  const app = findByName(apps, ref);
  if (!app) throw new Error(`There is no app "${ref}" in Frostkey. Use list_apps to see them. Only the person can add apps, on the Apps tab.`);
  return app;
}

// Showing steps

/** One line of JSON per top level step. index covers the whole macro, so ids stay unique within it. */
export function showSteps(steps: readonly Step[], index: StepIndex, options: { pathPoints?: boolean | undefined } = {}): string {
  const show = (s: Step): object => {
    const { id, type, ...rest } = s;
    const base = { id: index.short(id), type };
    if (s.type === 'path' && !options.pathPoints && s.points.length > FULL_PATH_POINTS) {
      return { ...base, ...(s.off && { off: true }), summary: pathSummary(s) };
    }
    if (s.type === 'repeat') {
      const count = countSteps(s.steps);
      const head = { ...base, ...(s.off && { off: true }), times: s.times };
      return count > FULL_REPEAT_STEPS
        ? { ...head, summary: `${count} steps. Use get_macro with inside to see them.` }
        : { ...head, steps: s.steps.map(show) };
    }
    return { ...base, ...rest };
  };
  return steps.map((s) => JSON.stringify(show(s))).join('\n');
}

function pathSummary(path: PathStep): string {
  const [first, last] = [path.points[0]!, path.points.at(-1)!];
  return `Recorded mouse trail with ${path.points.length} points over ${formatDuration(durationOf([path]))}, from ${first[1]},${first[2]} to ${last[1]},${last[2]}.`;
}

/** Keys and buttons that are pressed down and never let go, as labels. */
export function neverReleased(steps: readonly Step[]): string[] {
  const held = new Set<string>();
  const walk = (list: readonly Step[]) => {
    for (const s of list) {
      if (s.off) continue;
      if (s.type === 'repeat') walk(s.steps);
      const name = s.type === 'key' ? keyLabel(s.code) : s.type === 'click' ? `the ${s.button} mouse button` : null;
      if (name && 'action' in s && s.action === 'down') held.add(name);
      else if (name) held.delete(name);
    }
  };
  walk(steps);
  return [...held];
}
