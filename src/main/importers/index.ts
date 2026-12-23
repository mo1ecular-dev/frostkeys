import { extname } from 'node:path';
import type { MacroDraft, Step } from '../../shared/types';
import { readAhk } from './ahk';
import { cleanLabel, finishDrafts, type RawDraft } from './finish';
import { readJson } from './json';
import { Notes } from './notes';
import { decodeText, looksBinary } from './text';
import { readTinyTask } from './tinytask';

export { exportMacros } from './json';

export interface ImportResult {
  drafts: MacroDraft[];
  /** Plain sentences about anything skipped or approximated. */
  notes: string[];
}

/** Without dots, as file dialogs want them. */
export const IMPORT_EXTENSIONS: string[] = ['frostkey', 'json', 'ahk', 'rec'];
const MAX_BYTES = 20 * 1024 * 1024;

/** Reads macros from a file. Never throws: a file that cannot be read gives no drafts and a note that says why. */
export function importFile(fileName: string, bytes: Uint8Array): ImportResult {
  const notes = new Notes();
  const base = fileName.split(/[\\/]/).at(-1) ?? '';
  const extension = extname(base).toLowerCase();
  const name = cleanLabel(extension ? base.slice(0, -extension.length) : base) || 'Imported macro';
  let drafts: MacroDraft[] = [];
  try {
    drafts = finishDrafts(read(extension, bytes, name, notes), name, notes);
    if (drafts.some((d) => opensApp(d.steps))) notes.add('Some steps open an app. Choose the app again if the macro was made on another computer.');
  } catch {
    // Everything expected is handled above. A file must still never bring the app down.
    notes.add('The file could not be read.');
  }
  return { drafts, notes: notes.list() };
}

function read(extension: string, bytes: Uint8Array, name: string, notes: Notes): RawDraft[] {
  const refuse = (reason: string): RawDraft[] => {
    notes.add(reason);
    return [];
  };
  if (!bytes.length) return refuse('The file is empty.');
  if (bytes.length > MAX_BYTES) return refuse('The file is larger than 20 MB, so it was not opened.');
  if (extension === '.rec') {
    const steps = readTinyTask(bytes, notes);
    return steps ? withSteps(name, steps) : refuse('This is not a TinyTask recording Frostkey can read.');
  }
  if (!IMPORT_EXTENSIONS.includes(extension.slice(1))) return refuse('Frostkey can import .frostkey, .json, .ahk and .rec files.');
  const text = decodeText(bytes);
  if (looksBinary(text)) return refuse('This is not a text file, so it could not be read.');
  return extension === '.ahk' ? readAhk(text, name, notes) : readJson(text, notes);
}

const withSteps = (name: string, steps: Step[]): RawDraft[] => (steps.length ? [{ name, steps }] : []);
const opensApp = (steps: readonly Step[]): boolean => steps.some((s) => s.type === 'launch' || (s.type === 'repeat' && opensApp(s.steps)));
