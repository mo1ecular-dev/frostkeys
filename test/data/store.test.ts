import { spawn } from 'node:child_process';
import { once } from 'node:events';
import * as realFs from 'node:fs';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/shared/macro';
import type { AppItem, Step } from '../../src/shared/types';
import { macro } from './helpers';

/** Lets a test make single file operations fail. */
const faults = vi.hoisted(() => ({
  rename: null as null | ((from: string, to: string) => void),
  copy: null as null | ((from: string, to: string) => void),
}));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => { faults.rename?.(from, to); fs.renameSync(from, to); },
    copyFileSync: (from: string, to: string, mode?: number) => { faults.copy?.(from, to); fs.copyFileSync(from, to, mode); },
  };
});
const { openStore } = await import('../../src/main/store');

const failure = (code: string) => Object.assign(new Error(code), { code });
const app = (over: Partial<AppItem> = {}): AppItem => ({
  id: crypto.randomUUID(), name: 'Game', kind: 'file', target: 'C:\\Games\\game.exe', args: '', icon: null, addedAt: 1, launchCount: 0, lastLaunchedAt: null, ...over,
});

let dir: string;
let file: string;
let backup: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'frostkey-store-'));
  file = join(dir, 'frostkey.json');
  backup = join(dir, 'frostkey.backup.json');
});
afterEach(() => {
  faults.rename = faults.copy = null;
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});
const saved = (path = file) => JSON.parse(readFileSync(path, 'utf8'));
const copies = () => readdirSync(dir).filter((f) => f.startsWith('frostkey.damaged-'));
const temps = () => readdirSync(dir).filter((f) => f.endsWith('.tmp'));
const names = (macros: { name: string }[]) => macros.map((m) => m.name);

describe('saving', () => {
  test('a first start gives defaults and writes nothing', async () => {
    const store = openStore(join(dir, 'new', 'folder'));
    expect(store.data).toEqual({ macros: [], apps: [], settings: DEFAULT_SETTINGS, past: [] });
    expect(store.recoveredFrom).toBeNull();
    await store.flush();
    expect(readdirSync(join(dir, 'new', 'folder'))).toEqual([]);
  });
  test('everything comes back after a restart', async () => {
    const store = openStore(dir);
    const steps: Step[] = [{ id: 'r', type: 'repeat', times: 2, off: true, steps: [{ id: 'p', type: 'path', points: [[0, 1, 2], [3.5, 4, 5]] }] }];
    const data = {
      macros: [macro({ name: 'One', steps, runCount: 3, lastRunAt: 77, hotkey: { code: 'F9', ctrl: true, alt: false, shift: false, meta: false } }), macro({ name: 'Two' })],
      apps: [app({ icon: 'data:image/png;base64,AAAA', args: '--fast', launchCount: 2, lastLaunchedAt: 5 }), app({ kind: 'url', target: 'steam://rungameid/1' })],
      settings: { ...DEFAULT_SETTINGS, christmas: true, claudeRuns: 'allow' as const, recordCountdown: 5 },
      past: [{ id: 'p1', at: 5, kind: 'deleted' as const, name: 'Old', index: 1, macro: macro({ name: 'Old', unconfirmed: 'claude' as const }) }],
    };
    store.update(() => structuredClone(data));
    await store.flush();
    const again = openStore(dir);
    expect(again.data).toEqual(data);
    expect(again.recoveredFrom).toBeNull();
    expect(temps()).toEqual([]);
  });
  test('changes can be made in place or returned', async () => {
    const store = openStore(dir);
    store.update((d) => { d.macros.push(macro({ name: 'In place' })); });
    store.update((d) => ({ ...d, macros: [...d.macros, macro({ name: 'Returned' })] }));
    expect(names(store.data.macros)).toEqual(['In place', 'Returned']);
    await store.flush();
    expect(names(saved().macros)).toEqual(['In place', 'Returned']);
  });
  test('a change that throws is undone', () => {
    const store = openStore(dir);
    store.update((d) => { d.macros.push(macro({ name: 'Kept' })); });
    expect(() => store.update((d) => { d.macros.pop(); d.settings.christmas = true; throw new Error('no'); })).toThrow('no');
    expect(names(store.data.macros)).toEqual(['Kept']);
    expect(store.data.settings.christmas).toBe(false);
  });
  test('saves by itself, once for many changes, even while changes keep coming', async () => {
    let writes = 0;
    faults.rename = (_, to) => { if (to === file) writes++; };
    const store = openStore(dir);
    const started = Date.now();
    while (Date.now() - started < 1000) {
      store.update((d) => { d.macros = [macro({ name: String(Date.now()) })]; });
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(writes).toBeGreaterThanOrEqual(1);
    expect(writes).toBeLessThanOrEqual(3);
    await vi.waitFor(() => expect(saved().macros[0].name).toBe(store.data.macros[0]!.name), 2000);
  });
  test('the previous version stays as a backup', async () => {
    const store = openStore(dir);
    for (const name of ['first', 'second', 'third']) {
      store.update((d) => { d.macros = [macro({ name })]; });
      await store.flush();
    }
    expect(names(saved().macros)).toEqual(['third']);
    expect(names(saved(backup).macros)).toEqual(['second']);
  });
  test('overlapping saves end with the newest data', async () => {
    const store = openStore(dir);
    const flushes: Promise<void>[] = [];
    for (let i = 0; i < 60; i++) {
      store.update((d) => { d.macros.push(macro({ name: `m${i}` })); });
      flushes.push(store.flush());
      if (i % 7 === 0) store.flushSync();
      if (i % 5 === 0) await new Promise((r) => setTimeout(r, 1));
    }
    store.flushSync();
    expect(saved().macros).toHaveLength(60);
    await Promise.all(flushes);
    expect(saved().macros).toHaveLength(60);
    expect(temps()).toEqual([]);
    expect(openStore(dir).data.macros).toHaveLength(60);
  });
  test('a synchronous save on quit beats an older one still being written', async () => {
    const store = openStore(dir);
    store.update((d) => { d.macros = [macro({ name: 'x'.repeat(80), steps: Array.from({ length: 5000 }, (_, i) => ({ id: `${i}`, type: 'wait' as const, ms: i })) })]; });
    const slow = store.flush();
    await new Promise((r) => setImmediate(r));
    store.update((d) => { d.macros = [macro({ name: 'newest' })]; });
    store.flushSync();
    expect(names(saved().macros)).toEqual(['newest']);
    await slow;
    expect(names(saved().macros)).toEqual(['newest']);
  });
});

describe('locked and failing files', () => {
  test.each(['EPERM', 'EBUSY', 'EACCES'])('a short %s lock is waited out', async (code) => {
    const store = openStore(dir);
    let left = 3;
    faults.rename = (_, to) => { if (to === file && left-- > 0) throw failure(code); };
    store.update((d) => { d.macros.push(macro({ name: 'A' })); });
    await store.flush();
    expect(names(saved().macros)).toEqual(['A']);
    left = 3;
    store.update((d) => { d.macros.push(macro({ name: 'B' })); });
    store.flushSync();
    expect(names(saved().macros)).toEqual(['A', 'B']);
    expect(temps()).toEqual([]);
  });
  test('a lasting failure is reported, keeps the old file and is tried again', async () => {
    const store = openStore(dir);
    store.update((d) => { d.macros.push(macro({ name: 'old' })); });
    await store.flush();
    faults.rename = (_, to) => { if (to === file) throw failure('EBUSY'); };
    store.update((d) => { d.macros.push(macro({ name: 'new' })); });
    await expect(store.flush()).rejects.toThrow("Frostkey couldn't save your macros: another program is using the file.");
    expect(names(saved().macros)).toEqual(['old']);
    expect(temps()).toEqual([]);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => store.flushSync()).not.toThrow();
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
    faults.rename = null;
    await store.flush();
    expect(names(saved().macros)).toEqual(['old', 'new']);
  });
  test('a failing backup does not stop the save', async () => {
    const store = openStore(dir);
    store.update((d) => { d.macros.push(macro({ name: 'a' })); });
    await store.flush();
    faults.copy = () => { throw failure('ENOSPC'); };
    store.update((d) => { d.macros.push(macro({ name: 'b' })); });
    await store.flush();
    expect(saved().macros).toHaveLength(2);
  });
  test('a folder that cannot be used does not stop the start', async () => {
    writeFileSync(join(dir, 'taken'), 'a file');
    const store = openStore(join(dir, 'taken'));
    expect(store.data.macros).toEqual([]);
    store.update((d) => { d.macros.push(macro()); });
    await expect(store.flush()).rejects.toThrow(/couldn't save/);
    expect(store.data.macros).toHaveLength(1);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    store.flushSync();
    log.mockRestore();
  });
  test('a process that is killed while saving never leaves a broken file', async () => {
    const script = join(dir, 'crash.ts');
    writeFileSync(script, `
      import { openStore } from ${JSON.stringify(join(process.cwd(), 'src/main/store.ts'))};
      const store = openStore(${JSON.stringify(dir)});
      const steps = Array.from({ length: 4000 }, (_, i) => ({ id: String(i), type: 'wait', ms: i }));
      (async () => { for (let n = 0; ; n++) { store.update((d) => { d.macros = [{ id: 'm', name: 'n' + n, steps, hotkey: null, playback: { mode: 'once', times: 1, speed: 1, gapMs: 0 }, createdAt: 1, updatedAt: 1, lastRunAt: null, runCount: n }]; }); await store.flush(); if (n === 0) console.log('ready'); } })();
    `);
    for (const wait of [3, 11, 24, 41, 77]) {
      const child = spawn(process.execPath, ['--import', 'tsx', script], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'inherit'] });
      await once(child.stdout, 'data');
      await new Promise((r) => setTimeout(r, wait));
      child.kill('SIGKILL');
      await once(child, 'exit');
      const store = openStore(dir);
      expect(store.recoveredFrom).toBeNull();
      expect(store.data.macros[0]!.steps).toHaveLength(4000);
      expect(temps()).toEqual([]);
    }
  }, 30_000);
});

describe('damaged files', () => {
  const broken: Record<string, string> = {
    empty: '', 'cut off': '{"version":1,"macros":[{"id":"a","na', 'not JSON': 'hello', 'zero bytes': '\0'.repeat(500), 'wrong shape': '[]', 'only null': 'null', 'macros missing': '{"version":1}',
    'nested absurdly': `{"version":1,"macros":${'['.repeat(200_000)}`,
  };
  test.each(Object.entries(broken))('%s: a copy is kept and the backup is used', async (_, text) => {
    const first = openStore(dir);
    first.update((d) => { d.macros = [macro({ name: 'good' })]; d.settings.christmas = true; });
    await first.flush();
    first.update((d) => { d.macros.push(macro({ name: 'later' })); });
    await first.flush();
    writeFileSync(file, text);

    const store = openStore(dir);
    expect(names(store.data.macros)).toEqual(['good']);
    expect(store.data.settings.christmas).toBe(true);
    expect(copies()).toHaveLength(1);
    expect(store.recoveredFrom).toBe(join(dir, copies()[0]!));
    expect(readFileSync(store.recoveredFrom!, 'utf8')).toBe(text);
    // The damaged file must not replace the good backup.
    await store.flush();
    expect(names(saved(backup).macros)).toEqual(['good']);
    expect(names(saved().macros)).toEqual(['good']);
    // The next start is an ordinary one.
    expect(openStore(dir).recoveredFrom).toBeNull();
    expect(copies()).toHaveLength(1);
  });
  test('damaged without a backup starts empty but keeps the copy', async () => {
    writeFileSync(file, '{oops');
    const store = openStore(dir);
    expect(store.data).toEqual({ macros: [], apps: [], settings: DEFAULT_SETTINGS, past: [] });
    expect(readFileSync(store.recoveredFrom!, 'utf8')).toBe('{oops');
    await store.flush();
    expect(openStore(dir).recoveredFrom).toBeNull();
  });
  test('both files damaged', () => {
    writeFileSync(file, 'x');
    writeFileSync(backup, 'y');
    expect(openStore(dir).data.macros).toEqual([]);
  });
  test('a missing file with a backup uses the backup', async () => {
    const first = openStore(dir);
    for (const name of ['a', 'b']) { first.update((d) => { d.macros = [macro({ name })]; }); await first.flush(); }
    rmSync(file);
    const store = openStore(dir);
    expect(names(store.data.macros)).toEqual(['a']);
    expect(store.recoveredFrom).toBeNull();
    await store.flush();
    expect(names(saved().macros)).toEqual(['a']);
  });
  test('one broken entry does not take the others with it', async () => {
    const good = macro({ name: 'Good' });
    const badHotkey = { ...macro({ name: 'Bad hotkey', runCount: 9 }), hotkey: { code: 'Nope' } };
    const deep = `{"name":"Deep","steps":${'[{"type":"repeat","times":1,"steps":'.repeat(50_000)}[]${'}]'.repeat(50_000)}}`;
    const text = JSON.stringify({
      version: 1,
      macros: [good, { ...macro(), steps: [{ type: 'key', code: 'Nope' }] }, null, 7, badHotkey, 'DEEP', { ...good, name: 'Same id' }],
      apps: [app({ name: 'Fine' }), { name: 'No target' }, { ...app({ name: 'Odd icon' }), icon: 'http://example.com/x.png', launchCount: -4 }],
      settings: { christmas: true, recordCountdown: 'soon', playCountdown: 4, stopHotkey: { code: 'F10' }, unknown: 1 },
    }).replace('"DEEP"', deep);
    writeFileSync(file, text);
    const store = openStore(dir);
    expect(names(store.data.macros)).toEqual(['Good', 'Bad hotkey', 'Same id']);
    expect(store.data.macros[1]).toMatchObject({ hotkey: null, runCount: 9 });
    expect(new Set(store.data.macros.map((m) => m.id)).size).toBe(3);
    expect(store.data.apps.map((a) => [a.name, a.icon, a.launchCount])).toEqual([['Fine', null, 0], ['Odd icon', null, 0]]);
    expect(store.data.settings).toEqual({ ...DEFAULT_SETTINGS, christmas: true, playCountdown: 4, stopHotkey: { code: 'F10', ctrl: false, alt: false, shift: false, meta: false } });
    expect(readFileSync(store.recoveredFrom!, 'utf8')).toBe(text);
    await store.flush();
    expect(openStore(dir).recoveredFrom).toBeNull();
  });
  test('settings from an older version are completed quietly', () => {
    writeFileSync(file, JSON.stringify({ version: 1, macros: [], apps: [], settings: { christmas: true } }));
    const store = openStore(dir);
    expect(store.data.settings).toEqual({ ...DEFAULT_SETTINGS, christmas: true });
    expect(store.recoveredFrom).toBeNull();
    store.data.settings.recordHotkey.code = 'F1';
    expect(DEFAULT_SETTINGS.recordHotkey.code).toBe('F7');
  });
  test('a file from a newer version is copied before it is replaced', () => {
    writeFileSync(file, JSON.stringify({ version: 2, macros: [macro({ name: 'future' })], apps: [], settings: {} }));
    const store = openStore(dir);
    expect(names(store.data.macros)).toEqual(['future']);
    expect(store.recoveredFrom).toMatch(/damaged-/);
  });
  test('a damaged file that cannot be copied is never overwritten', async () => {
    writeFileSync(file, '{precious');
    faults.copy = (from) => { if (from === file) throw failure('EACCES'); };
    const store = openStore(dir);
    expect(store.recoveredFrom).toBe(file);
    store.update((d) => { d.macros.push(macro({ name: 'new' })); });
    await expect(store.flush()).rejects.toThrow(/damaged file could not be copied/);
    expect(readFileSync(file, 'utf8')).toBe('{precious');
    faults.copy = null;
    await store.flush();
    expect(readFileSync(store.recoveredFrom!, 'utf8')).toBe('{precious');
    expect(names(saved().macros)).toEqual(['new']);
  });
  test('random damage never throws and never loses the original', () => {
    const base = JSON.stringify({ version: 1, macros: [macro(), macro({ name: 'b' })], apps: [app()], settings: DEFAULT_SETTINGS });
    let seed = 42;
    const next = (max: number) => (seed = (seed * 48_271) % 2_147_483_647) % max;
    for (let i = 0; i < 400; i++) {
      const at = next(base.length);
      const text = base.slice(0, at) + ['', '"', '{', '0', 'null', '\u0000', '}'][next(7)] + base.slice(at + next(30));
      writeFileSync(file, text);
      const store = openStore(dir);
      if (store.recoveredFrom) expect(readFileSync(store.recoveredFrom, 'utf8')).toBe(text);
      // Losing "},{" merges two macros into one valid object, which nobody can tell apart from a real one.
      else expect(store.data.macros.length).toBeGreaterThanOrEqual(1);
      store.flushSync();
      expect(realFs.existsSync(file)).toBe(true);
      expect(openStore(dir).recoveredFrom).toBeNull();
      for (const c of copies()) rmSync(join(dir, c));
      rmSync(backup, { force: true });
    }
  });
});
