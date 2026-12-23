import {
  closeSync, constants, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { DEFAULT_PLAYBACK, DEFAULT_SETTINGS, newId } from '../shared/macro';
import { hotkeySchema, macroDraftSchema } from '../shared/schema';
import type { AppItem, ClaudeChange, Macro, Settings } from '../shared/types';

/** An earlier version of a macro that Claude changed or deleted. */
export interface PastMacro extends ClaudeChange {
  index: number;
  macro: Macro;
  /** Claude made this macro itself and the person never touched it, so losing it matters least. */
  own?: true;
}
export interface StoredData { macros: Macro[]; apps: AppItem[]; settings: Settings; past: PastMacro[] }

export interface Store {
  readonly data: StoredData;
  /** Set when the saved file was damaged; a copy was kept at this path. */
  readonly recoveredFrom: string | null;
  /** Change the data in place or return new data. It is saved a moment later. */
  update(change: (data: StoredData) => StoredData | void): void;
  /** Rejects with a readable error when the file cannot be written. */
  flush(): Promise<void>;
  /** For quitting. Never throws, because that would keep the app from closing. */
  flushSync(): void;
}

const FILE = 'frostkey.json';
const BACKUP = 'frostkey.backup.json';
const VERSION = 1;
const SAVE_DELAY_MS = 400;
const SAVE_RETRY_MS = 5000;
/** Virus scanners and search indexers on Windows hold files open for a moment. */
const LOCKED = new Set(['EPERM', 'EBUSY', 'EACCES']);
const LOCK_WAITS_MS = [10, 20, 40, 80, 150, 300, 500];

export function openStore(dir: string): Store {
  const file = join(dir, FILE);
  const backup = join(dir, BACKUP);
  prepareFolder(dir);

  const main = load(file);
  const source = main.data ? main : load(backup);
  let data: StoredData = source.data ?? { macros: [], apps: [], settings: structuredClone(DEFAULT_SETTINGS), past: [] };

  /** False while a damaged file still has no copy. It must not be overwritten before that. */
  let safeToReplace = main.state === 'good' || main.state === 'missing';
  let recoveredFrom: string | null = null;
  /** Only a file known to be good may become the backup. */
  let mainIsGood = main.state === 'good';

  let revision = 0;
  let savedRevision = 0;
  let writes = 0;
  let timer: NodeJS.Timeout | null = null;
  let queue: Promise<void> = Promise.resolve();

  if (!safeToReplace) recoveredFrom = keepCopy() ?? file;
  if (recoveredFrom || (main.state === 'missing' && source.data)) {
    // Put a clean file back in place, so the next start does not go through this again.
    revision++;
    schedule(SAVE_DELAY_MS);
  }

  function keepCopy(): string | null {
    const copy = join(dir, `frostkey.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    try {
      copyFileSync(file, copy, constants.COPYFILE_EXCL);
    } catch {
      return null;
    }
    safeToReplace = true;
    return copy;
  }

  function schedule(delay: number): void {
    timer ??= setTimeout(() => {
      timer = null;
      flush().catch((e: unknown) => {
        console.error(e);
        schedule(SAVE_RETRY_MS);
      });
    }, delay);
  }
  function unschedule(): void {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  const serialise = () => JSON.stringify({ version: VERSION, ...data });
  const tempName = () => `${file}.${process.pid}-${++writes}.tmp`;

  /** Puts a finished temp file in place. Synchronous, so an older save can never land after a newer one. */
  function commit(temp: string, rev: number): void {
    if (savedRevision >= rev) return discard(temp);
    if (!safeToReplace) {
      recoveredFrom = keepCopy() ?? recoveredFrom;
      if (!safeToReplace) throw new Error('the damaged file could not be copied first');
    }
    if (mainIsGood) rotateBackup();
    renameSync(temp, file);
    mainIsGood = true;
    savedRevision = rev;
  }
  function rotateBackup(): void {
    const temp = `${backup}.tmp`;
    try {
      copyFileSync(file, temp);
      renameSync(temp, backup);
    } catch {
      // An older backup is still there, and saving the new data matters more.
      discard(temp);
    }
  }

  async function write(): Promise<void> {
    if (savedRevision >= revision) return;
    const rev = revision;
    const temp = tempName();
    try {
      const handle = await open(temp, 'w', 0o600);
      try {
        await handle.writeFile(serialise());
        await handle.sync();
      } finally {
        await handle.close();
      }
      for (const wait of [...LOCK_WAITS_MS, null]) {
        try {
          return commit(temp, rev);
        } catch (e) {
          if (wait === null || !isLocked(e)) throw e;
          await sleep(wait);
        }
      }
    } catch (e) {
      discard(temp);
      throw new Error(`Frostkey couldn't save your macros: ${reason(e)}.`);
    }
  }

  function flush(): Promise<void> {
    unschedule();
    queue = queue.catch(() => {}).then(write);
    return queue;
  }

  function flushSync(): void {
    unschedule();
    if (savedRevision >= revision) return;
    const temp = tempName();
    try {
      const fd = openSync(temp, 'w', 0o600);
      try {
        writeFileSync(fd, serialise());
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      for (const wait of [...LOCK_WAITS_MS, null]) {
        try {
          return commit(temp, revision);
        } catch (e) {
          if (wait === null || !isLocked(e)) throw e;
          sleepSync(wait);
        }
      }
    } catch (e) {
      discard(temp);
      console.error(`Frostkey couldn't save your macros: ${reason(e)}.`);
    }
  }

  return {
    get data() { return data; },
    get recoveredFrom() { return recoveredFrom; },
    update(change) {
      const before = { macros: [...data.macros], apps: [...data.apps], settings: { ...data.settings }, past: [...data.past] };
      try {
        data = change(data) ?? data;
      } catch (e) {
        data = before;
        throw e;
      }
      revision++;
      schedule(SAVE_DELAY_MS);
    },
    flush,
    flushSync,
  };
}

function discard(temp: string): void {
  try {
    rmSync(temp, { force: true });
  } catch {
    // Left for the next start to clean up.
  }
}

function prepareFolder(dir: string): void {
  try {
    mkdirSync(dir, { recursive: true });
    for (const name of readdirSync(dir)) {
      if (name.startsWith('frostkey.') && name.endsWith('.tmp')) rmSync(join(dir, name), { force: true });
    }
  } catch {
    // Saving reports the problem. Starting must still work.
  }
}

interface Loaded {
  /** partial: readable, but some entries were broken. */
  state: 'good' | 'partial' | 'damaged' | 'missing';
  data: StoredData | null;
}

function load(file: string): Loaded {
  for (const wait of [...LOCK_WAITS_MS, null]) {
    try {
      return parseStored(readFileSync(file, 'utf8'));
    } catch (e) {
      if (!existsSync(file)) return { state: 'missing', data: null };
      if (wait === null || !isLocked(e)) return { state: 'damaged', data: null };
      sleepSync(wait);
    }
  }
  return { state: 'damaged', data: null };
}

function parseStored(text: string): Loaded {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return { state: 'damaged', data: null };
  }
  if (!isRecord(raw) || !Array.isArray(raw.macros)) return { state: 'damaged', data: null };
  // A newer version may hold data this one does not know, so its file is kept as well.
  let complete = raw.version === VERSION;
  const readList = <T extends { id: string }>(list: unknown, read: (entry: unknown) => { value: T | null; whole: boolean }): T[] => {
    if (!Array.isArray(list)) {
      complete = false;
      return [];
    }
    const seen = new Set<string>();
    const out: T[] = [];
    for (const entry of list) {
      const { value, whole } = read(entry);
      if (!whole) complete = false;
      if (!value) continue;
      if (seen.has(value.id)) value.id = newId();
      seen.add(value.id);
      out.push(value);
    }
    return out;
  };
  const macros = readList(raw.macros, readMacro);
  const apps = readList(raw.apps, readApp);
  const settings = readSettings(raw.settings);
  return { state: complete && settings.whole ? 'good' : 'partial', data: { macros, apps, settings: settings.value, past: readPast(raw.past) } };
}

const time = z.number().min(0);
const count = z.number().int().min(0);
const recordId = z.string().min(1).max(100).catch(() => newId());

const macroMeta = z.object({
  id: recordId,
  createdAt: time.catch(() => Date.now()),
  updatedAt: time.catch(() => Date.now()),
  lastRunAt: time.nullable().catch(null),
  runCount: count.catch(0),
  unconfirmed: z.enum(['claude', 'import']).optional().catch('import'),
});

function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

function readMacro(entry: unknown): { value: Macro | null; whole: boolean } {
  try {
    const whole = macroDraftSchema.safeParse(entry);
    // Losing a hotkey is better than losing the steps with it.
    const draft = whole.success || !isRecord(entry) ? whole : macroDraftSchema.safeParse({ name: entry.name, steps: entry.steps });
    if (!draft.success) return { value: null, whole: false };
    const { name, steps, hotkey, playback } = draft.data;
    const meta = macroMeta.parse(entry);
    return {
      value: { ...withoutUndefined(meta), name, steps, hotkey: hotkey ?? null, playback: playback ?? { ...DEFAULT_PLAYBACK } },
      whole: whole.success,
    };
  } catch {
    // Absurdly deep nesting overflows the stack while validating.
    return { value: null, whole: false };
  }
}

const pastSchema = z.object({ id: recordId, at: time, kind: z.enum(['changed', 'deleted', 'undone']), name: z.string(), index: count, macro: z.unknown(), own: z.literal(true).optional().catch(undefined) });

/** Only a convenience, so a broken entry is dropped without a word. */
function readPast(raw: unknown): PastMacro[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const past = pastSchema.safeParse(entry);
    const macro = past.success ? readMacro(past.data.macro).value : null;
    return past.success && macro ? [{ ...past.data, macro }] : [];
  });
}

const appSchema = z.object({
  id: recordId,
  name: z.string().trim().min(1).max(200),
  kind: z.enum(['file', 'url']),
  target: z.string().min(1).max(32_767),
  args: z.string().max(32_767).catch(''),
  icon: z.string().startsWith('data:image/').nullable().catch(null),
  addedAt: time.catch(() => Date.now()),
  launchCount: count.catch(0),
  lastLaunchedAt: time.nullable().catch(null),
});

function readApp(entry: unknown): { value: AppItem | null; whole: boolean } {
  const app = appSchema.safeParse(entry);
  return { value: app.success ? app.data : null, whole: app.success };
}

const seconds = z.number().min(0).max(60);
const settingSchemas = {
  hotkeysOn: z.boolean(),
  recordHotkey: hotkeySchema,
  stopHotkey: hotkeySchema,
  recordMouseMoves: z.boolean(),
  recordCountdown: seconds,
  playCountdown: seconds,
  overlay: z.boolean(),
  christmas: z.boolean(),
  reduceMotion: z.boolean(),
  launchAtLogin: z.boolean(),
  closeToTray: z.boolean(),
  mcpOn: z.boolean(),
  claudeRuns: z.enum(['ask', 'allow']),
} satisfies Record<keyof Settings, z.ZodType>;

/** Settings that are missing were added in a later version. Only wrong values count as damage. */
function readSettings(raw: unknown): { value: Settings; whole: boolean } {
  const value = structuredClone(DEFAULT_SETTINGS);
  if (!isRecord(raw)) return { value, whole: raw === undefined };
  let whole = true;
  for (const [key, schema] of Object.entries(settingSchemas)) {
    if (!Object.hasOwn(raw, key)) continue;
    const parsed = schema.safeParse(raw[key]);
    if (parsed.success) Object.assign(value, { [key]: parsed.data });
    else whole = false;
  }
  return { value, whole };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const codeOf = (e: unknown): string => (isRecord(e) && typeof e.code === 'string' ? e.code : '');
const isLocked = (e: unknown): boolean => LOCKED.has(codeOf(e));

function reason(e: unknown): string {
  switch (codeOf(e)) {
    case 'ENOSPC': return 'the disk is full';
    case 'EROFS': case 'EPERM': case 'EACCES': return 'Windows did not allow it';
    case 'EBUSY': return 'another program is using the file';
    case 'ENOENT': return 'the data folder is missing';
    default: return e instanceof Error ? e.message : String(e);
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
