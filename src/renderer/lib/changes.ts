import type { ClaudeChange } from '../../shared/types';
import { run } from './state';
import { toast } from './toast';

/** Takes back something Claude did, or puts it in place again, and offers the way back. */
export async function takeBack({ id, name, kind, at }: ClaudeChange): Promise<void> {
  const result = await window.frostkey.undo(id);
  if (!result.ok) return void run(Promise.resolve(result));
  if (kind === 'deleted') return toast(`"${name}" is back.`);
  const undone = kind === 'changed';
  toast(undone ? `"${name}" is as it was before Claude changed it.` : `"${name}" has Claude's change again.`, {
    action: { label: undone ? 'Redo' : 'Undo', run: () => void takeBack({ id, name, at, kind: undone ? 'undone' : 'changed' }) },
  });
}
