import type { z } from 'zod';
import type { Step } from '../../shared/types';
import type { TOOLS } from './definitions';
import { indexSteps, readOneStep, readSteps, type Known } from './steps';

interface Place {
  list: Step[];
  index: number;
  step: Step;
}
export type Edit = z.infer<typeof TOOLS.edit_steps.input>['edits'][number];

/** Applies every edit to a copy and returns it. Throws on the first edit that does not fit, leaving the original alone. */
export function editSteps(original: readonly Step[], edits: readonly Edit[], apps: Known['apps']): Step[] {
  const root = copy(original);
  const known: Known = { saved: indexSteps(original), apps };
  edits.forEach((edit, i) => {
    try {
      apply(root, edit, known);
    } catch (e) {
      throw new Error(`Edit ${i + 1} (${edit.op}): ${(e as Error).message} Nothing was changed.`);
    }
  });
  return root;
}

function apply(root: Step[], edit: Edit, known: Known): void {
  switch (edit.op) {
    case 'insert':
      insert(root, edit, readSteps(need(edit.steps, 'steps'), known));
      return;
    case 'update': {
      const set = need(edit.set, 'set');
      if ('type' in set || 'id' in set) throw new Error('set cannot change the type or id of a step. Use replace for that.');
      for (const id of ids(edit)) {
        const { list, index, step } = place(root, id);
        list[index] = readOneStep({ ...step, ...set }, known);
      }
      return;
    }
    case 'remove':
      take(root, edit);
      return;
    case 'move': {
      const moved = take(root, edit);
      if (edit.target && indexSteps(moved).find(edit.target)) throw new Error('A step cannot be moved into or next to itself.');
      insert(root, edit, moved);
      return;
    }
    case 'replace': {
      const steps = readSteps(need(edit.steps, 'steps'), known);
      const first = place(root, ids(edit)[0]!);
      // Marks the spot, because removing the old steps shifts everything after them.
      const marker: Step = { id: 'marker', type: 'wait', ms: 0 };
      first.list.splice(first.index, 0, marker);
      take(root, edit);
      const spot = locate(root, marker);
      if (!spot) throw new Error('The first step in ids is inside another step in ids. Give the outer one only.');
      spot.list.splice(spot.index, 1, ...steps);
      return;
    }
  }
}

function insert(root: Step[], edit: Edit, steps: Step[]): void {
  const position = edit.position ?? 'end';
  if (!edit.target) {
    if (position === 'before' || position === 'after') throw new Error(`position "${position}" needs target, the id of a step.`);
    root.splice(position === 'start' ? 0 : root.length, 0, ...steps);
    return;
  }
  const { list, index, step } = place(root, edit.target);
  if (position === 'before' || position === 'after') {
    list.splice(position === 'before' ? index : index + 1, 0, ...steps);
  } else {
    if (step.type !== 'repeat') throw new Error(`position "${position}" only works inside a repeat step, and "${edit.target}" is a ${step.type} step. Use "before" or "after".`);
    step.steps.splice(position === 'start' ? 0 : step.steps.length, 0, ...steps);
  }
}

/** Removes the steps in ids and returns them in the order given. */
function take(root: Step[], edit: Edit): Step[] {
  const steps = ids(edit).map((id) => place(root, id).step);
  return steps.filter((step) => {
    const at = locate(root, step);
    // Missing when it left together with a repeat that is also in ids.
    at?.list.splice(at.index, 1);
    return !!at;
  });
}

function ids(edit: Edit): string[] {
  const list = [...new Set(need(edit.ids, 'ids'))];
  if (!list.length) throw new Error('ids is empty.');
  return list;
}
function place(root: Step[], ref: string): Place {
  // Looked up again for every edit, because earlier edits may have added or moved steps.
  const step = indexSteps(root).find(ref);
  if (!step) throw new Error(`There is no step "${ref}" at this point. Use get_macro to see the ids.`);
  return locate(root, step)!;
}
function locate(list: Step[], step: Step): Place | null {
  const index = list.indexOf(step);
  if (index >= 0) return { list, index, step };
  for (const s of list) {
    const inner = s.type === 'repeat' ? locate(s.steps, step) : null;
    if (inner) return inner;
  }
  return null;
}

function need<T>(value: T | undefined, field: string): T {
  if (value === undefined) throw new Error(`${field} is missing.`);
  return value;
}

/** Copies the tree but shares recorded points, which can be very large and are never changed in place. */
const copy = (steps: readonly Step[]): Step[] =>
  steps.map((s) => (s.type === 'repeat' ? { ...s, steps: copy(s.steps) } : { ...s }));
