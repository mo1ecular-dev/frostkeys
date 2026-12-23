import type { Macro, Step } from '../../shared/types';
import type { RawDraft } from './finish';
import type { Notes } from './notes';

const FORMAT = 'frostkey-macros';
const VERSION = 1;

export function exportMacros(macros: Macro[]): string {
  // One macro per line. Indenting every mouse trail point would make files many times larger.
  const list = macros.map(({ name, hotkey, playback, steps }) => JSON.stringify({ name, hotkey, playback, steps: steps.map(withoutId) }));
  return `{"format":"${FORMAT}","version":${VERSION},"macros":[\n${list.join(',\n')}\n]}\n`;
}

/** Step ids only matter inside one saved macro. New ones are made on import. */
function withoutId(step: Step): object {
  const { id: _, ...rest } = step;
  return step.type === 'repeat' ? { ...rest, steps: step.steps.map(withoutId) } : rest;
}

/** Reads an export, a plain list of macros, or a single macro. */
export function readJson(text: string, notes: Notes): RawDraft[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    notes.add('The file is damaged or is not a Frostkey file.');
    return [];
  }
  const list = Array.isArray(data) ? data : isRecord(data) && Array.isArray(data.macros) ? data.macros : [data];
  if (isRecord(data) && typeof data.version === 'number' && data.version > VERSION && data.format === FORMAT) {
    notes.add('The file was made with a newer version of Frostkey. Some of it may be missing.');
  }
  const macros = list.filter((m): m is RawDraft & Record<string, unknown> => isRecord(m) && Array.isArray(m.steps));
  if (!macros.length) notes.add(list.length ? 'The file does not contain any Frostkey macros.' : 'The file is empty.');
  else if (macros.length < list.length) notes.add('Some entries in the file are not macros, so they were skipped.');
  return macros.map(({ name, steps, hotkey, playback }) => ({ name, steps, hotkey: hotkey ?? null, playback: playback ?? undefined }));
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
