import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { Macro, MacroPatch, Step } from '../../shared/types';
import { beforeClosing } from '../lib/closing';
import { run } from '../lib/state';
import { toast } from '../lib/toast';

const SAVE_AFTER_MS = 350;
const MAX_UNDO = 200;
/** Changes to the same field undo together only while they follow each other this closely. */
const SAME_EDIT_MS = 1000;

/**
 * The steps being edited, with undo. Edits save themselves shortly after the last change.
 * When the macro changes elsewhere, for example because Claude edited it, the new steps are
 * taken over as one undoable change.
 */
export function useDraft(macro: Macro) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const steps = useRef(macro.steps);
  const past = useRef<Step[][]>([]);
  const future = useRef<Step[][]>([]);
  const lastKey = useRef<string | null>(null);
  const lastAt = useRef(0);
  const pending = useRef<MacroPatch>({});
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const known = useRef(macro.updatedAt);
  const saving = useRef(0);
  const latest = useRef(macro);
  latest.current = macro;

  /** Takes over steps that were changed elsewhere. */
  const catchUp = useCallback(() => {
    const theirs = latest.current;
    if (theirs.updatedAt <= known.current || saving.current) return;
    known.current = theirs.updatedAt;
    if (JSON.stringify(theirs.steps) === JSON.stringify(steps.current)) return;
    lastKey.current = null;
    future.current = [];
    if (pending.current.steps) {
      // Both at the same moment. What the person just did wins, and the other version is one undo away.
      past.current = [...past.current, theirs.steps].slice(-MAX_UNDO);
      toast('Claude changed this macro at the same moment. Your version was kept, and Undo shows the other one.');
    } else {
      past.current = [...past.current, steps.current].slice(-MAX_UNDO);
      steps.current = theirs.steps;
    }
    redraw();
  }, []);

  /** Saves what is waiting and resolves to the saved macro, or undefined when there was nothing to save. */
  const flush = useCallback(async (): Promise<Macro | undefined> => {
    clearTimeout(timer.current);
    const patch = pending.current;
    if (!Object.keys(patch).length) return undefined;
    pending.current = {};
    saving.current++;
    const saved = await run(window.frostkey.updateMacro(macro.id, patch));
    saving.current--;
    if (saved) known.current = Math.max(known.current, saved.updatedAt);
    catchUp();
    return saved;
  }, [macro.id, catchUp]);

  const save = useCallback((patch: MacroPatch) => {
    pending.current = { ...pending.current, ...patch };
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), SAVE_AFTER_MS);
  }, [flush]);

  useEffect(() => {
    const forget = beforeClosing(flush);
    return () => { forget(); void flush(); };
  }, [flush]);
  useEffect(catchUp, [macro, catchUp]);

  /** Changes that share a key, such as typing in one field, undo together. */
  const change = useCallback((next: Step[], key: string | null = null) => {
    if (next === steps.current) return;
    const now = Date.now();
    if (key === null || key !== lastKey.current || now - lastAt.current > SAME_EDIT_MS) past.current = [...past.current, steps.current].slice(-MAX_UNDO);
    lastKey.current = key;
    lastAt.current = now;
    future.current = [];
    steps.current = next;
    save({ steps: next });
    redraw();
  }, [save]);

  const travel = useCallback((from: typeof past, to: typeof past) => {
    const next = from.current.at(-1);
    if (!next) return;
    from.current = from.current.slice(0, -1);
    to.current = [...to.current, steps.current];
    lastKey.current = null;
    steps.current = next;
    save({ steps: next });
    redraw();
  }, [save]);

  return {
    steps: steps.current,
    change, save, flush,
    undo: useCallback(() => travel(past, future), [travel]),
    redo: useCallback(() => travel(future, past), [travel]),
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
  };
}
