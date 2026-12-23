import { importFile, type ImportResult } from '../../src/main/importers';
import { macroDraftSchema } from '../../src/shared/schema';
import type { Macro, MacroDraft, Step } from '../../src/shared/types';

export const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

/** Steps in one readable line, so tests can compare whole macros. "~" marks steps that are turned off. */
export const brief = (steps: readonly Step[]): string => steps.map((s) => (s.off ? '~' : '') + one(s)).join('; ');
function one(s: Step): string {
  switch (s.type) {
    case 'key': return `${s.action} ${s.code}`;
    case 'text': return `text ${JSON.stringify(s.text)}`;
    case 'click': return `${s.action} ${s.button}${s.at ? ` ${s.at.x},${s.at.y}` : ''}`;
    case 'move': return `move${s.mode === 'relative' ? ' by' : ''} ${s.x},${s.y}`;
    case 'path': return `path ${s.points.map((p) => p.join(':')).join(' ')}`;
    case 'scroll': return `scroll ${s.dx},${s.dy}`;
    case 'wait': return `wait ${s.ms}`;
    case 'repeat': return `${s.times}x[${brief(s.steps)}]`;
    case 'launch': return `launch ${s.appId}`;
  }
}

export function ahk(script: string, name = 'script.ahk'): ImportResult {
  const result = importFile(name, bytesOf(script));
  for (const draft of result.drafts) macroDraftSchema.parse(draft);
  return result;
}
/** The only macro of a script. */
export function only(script: string): MacroDraft & { brief: string; notes: string[] } {
  const { drafts, notes } = ahk(script);
  if (drafts.length !== 1) throw new Error(`Expected one macro, got ${drafts.length}: ${notes.join(' | ')}`);
  return { ...drafts[0]!, brief: brief(drafts[0]!.steps), notes };
}
/** Steps of a Send command in version 1 syntax. */
export const sent = (keys: string): string => only(`F1::Send, ${keys}`).brief;

export const macro = (over: Partial<Macro> = {}): Macro => ({
  id: crypto.randomUUID(), name: 'Test', hotkey: null, playback: { mode: 'once', times: 5, speed: 1, gapMs: 0 },
  steps: [{ id: crypto.randomUUID(), type: 'key', code: 'KeyE', action: 'tap', holdMs: 40 }],
  createdAt: 1, updatedAt: 2, lastRunAt: null, runCount: 0, ...over,
});
