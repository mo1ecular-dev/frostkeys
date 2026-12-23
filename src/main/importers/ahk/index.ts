import type { RawDraft } from '../finish';
import type { Notes } from '../notes';
import { isVersion2, logicalLines } from './lines';
import { parseScript } from './parse';
import { ImportStop } from './stop';
import { translateScript } from './translate';

/** Longer scripts hold far more steps than one macro can. */
const MAX_CHARS = 2_000_000;

/** Reads the part of AutoHotkey that presses keys and moves the mouse. The script is never run. */
export function readAhk(source: string, name: string, notes: Notes): RawDraft[] {
  if (source.length > MAX_CHARS) {
    notes.add('The script is too large to import.');
    return [];
  }
  const lines = source.split(/\r\n|\n|\r/);
  const v2 = isVersion2(lines);
  try {
    const drafts = translateScript(parseScript(logicalLines(lines, v2), v2), v2, name, notes);
    if (!drafts.length) notes.add('Nothing in this script can be played by Frostkey.');
    return drafts;
  } catch (e) {
    if (!(e instanceof ImportStop)) throw e;
    notes.add(e.message);
    return [];
  }
}
