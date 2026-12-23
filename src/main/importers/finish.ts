import { DEFAULT_SETTINGS, hotkeyLabel, hotkeyProblem, sameHotkey } from '../../shared/macro';
import { explain, LIMITS, macroDraftSchema } from '../../shared/schema';
import type { Hotkey, MacroDraft } from '../../shared/types';
import type { Notes } from './notes';

const MAX_MACROS = 500;
const MAX_NAME = 80;

/** A macro as an importer produced it. Nothing in it is trusted yet. */
export interface RawDraft {
  name: unknown;
  steps: unknown;
  hotkey?: unknown;
  playback?: unknown;
}

/** Validates drafts, so whatever leaves the importers is safe to save and play. */
export function finishDrafts(raw: readonly RawDraft[], fallbackName: string, notes: Notes): MacroDraft[] {
  if (raw.length > MAX_MACROS) notes.add(`The file has ${raw.length.toLocaleString('en-US')} macros. Only the first ${MAX_MACROS} were added.`);
  const drafts: MacroDraft[] = [];
  raw.slice(0, MAX_MACROS).forEach((entry, i) => {
    const name = cleanLabel(entry.name) || (raw.length > 1 ? `${fallbackName} ${i + 1}` : fallbackName);
    const problem = tooLarge(entry.steps);
    if (problem) return notes.add(`"${name}" was not added. ${problem}`);
    const parsed = macroDraftSchema.safeParse({ ...entry, name });
    if (!parsed.success) return notes.add(`"${name}" was not added. ${explain(parsed.error)}`);
    drafts.push({ ...parsed.data, hotkey: usableHotkey(parsed.data.hotkey, name, drafts, notes) });
  });
  return drafts;
}

/** Rules that hold on every computer. Clashes with the person's own hotkeys are checked when the macro is saved. */
function usableHotkey(hotkey: Hotkey | null | undefined, name: string, earlier: readonly MacroDraft[], notes: Notes): Hotkey | null {
  if (!hotkey) return null;
  const unset = { code: '', ctrl: false, alt: false, shift: false, meta: false };
  const problem = hotkeyProblem(hotkey, [], { ...DEFAULT_SETTINGS, recordHotkey: unset, stopHotkey: unset });
  if (problem) {
    notes.add(`"${name}" was added without its hotkey. ${problem}`);
    return null;
  }
  const other = earlier.find((d) => sameHotkey(d.hotkey ?? null, hotkey));
  if (other) {
    notes.add(`"${name}" was added without its hotkey. "${other.name}" already uses ${hotkeyLabel(hotkey)}.`);
    return null;
  }
  return hotkey;
}

/** One line of text that fits a macro name. */
export function cleanLabel(name: unknown): string {
  if (typeof name !== 'string') return '';
  const line = name.slice(0, 1000).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();
  // Array.from keeps emoji whole.
  let out = '';
  for (const c of Array.from(line)) {
    if (out.length + c.length > MAX_NAME) break;
    out += c;
  }
  return out.trim();
}

/** Checks sizes before the schema runs, because reporting millions of bad entries would freeze the app. */
function tooLarge(steps: unknown): string | null {
  if (!Array.isArray(steps)) return 'It has no list of steps.';
  let total = 0;
  const open: { list: unknown[]; depth: number }[] = [{ list: steps, depth: 1 }];
  for (let next = open.pop(); next; next = open.pop()) {
    total += next.list.length;
    if (total > LIMITS.steps) return `A macro can have ${LIMITS.steps.toLocaleString('en-US')} steps at most.`;
    if (next.depth > LIMITS.depth) return `Repeats can be nested ${LIMITS.depth} levels deep at most.`;
    for (const step of next.list) {
      if (typeof step !== 'object' || step === null) continue;
      if ('points' in step && Array.isArray(step.points) && step.points.length > LIMITS.pathPoints) return 'A mouse trail in it is too long.';
      if ('steps' in step && Array.isArray(step.steps)) open.push({ list: step.steps, depth: next.depth + 1 });
    }
  }
  return null;
}
