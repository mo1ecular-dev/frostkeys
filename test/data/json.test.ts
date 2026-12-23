import { describe, expect, test } from 'vitest';
import { exportMacros, importFile, IMPORT_EXTENSIONS } from '../../src/main/importers';
import { LIMITS } from '../../src/shared/schema';
import type { Step } from '../../src/shared/types';
import { bytesOf, macro } from './helpers';

const read = (value: unknown, name = 'macros.frostkey') => importFile(name, bytesOf(typeof value === 'string' ? value : JSON.stringify(value)));
const id = () => crypto.randomUUID();
const withoutIds = (steps: readonly Step[]): unknown[] => steps.map(({ id: _, ...s }) => (s.type === 'repeat' ? { ...s, steps: withoutIds(s.steps) } : s));

const everything: Step[] = [
  { id: id(), type: 'key', code: 'KeyE', action: 'tap', holdMs: 33 },
  { id: id(), type: 'key', code: 'ShiftLeft', action: 'down', holdMs: 40, off: true },
  { id: id(), type: 'text', text: 'Hé "quoted"\n😀 \u2028', delayMs: 5 },
  { id: id(), type: 'click', button: 'right', action: 'double', at: { x: -10, y: 2000 }, holdMs: 12 },
  { id: id(), type: 'click', button: 'left', action: 'click', at: null, holdMs: 40 },
  { id: id(), type: 'move', mode: 'relative', x: -40, y: 3, durationMs: 120 },
  { id: id(), type: 'path', points: [[0, 1, 2], [16, 3, 4], [16.5, 5, 6]] },
  { id: id(), type: 'scroll', dx: 0, dy: -3 },
  { id: id(), type: 'wait', ms: 0.5 },
  { id: id(), type: 'repeat', times: 4, steps: [{ id: id(), type: 'repeat', times: 2, off: true, steps: [{ id: id(), type: 'wait', ms: 10 }] }, { id: id(), type: 'launch', appId: 'app-1' }] },
];

describe('export and import', () => {
  test('every kind of step survives a round trip', () => {
    const one = macro({ name: 'All of it 😀', steps: everything, hotkey: { code: 'KeyE', ctrl: true, alt: false, shift: true, meta: false }, playback: { mode: 'times', times: 7, speed: 1.5, gapMs: 250 } });
    const two = macro({ name: 'Second', hotkey: { code: 'F9', ctrl: false, alt: false, shift: false, meta: false } });
    const { drafts, notes } = read(exportMacros([one, two]));
    expect(notes).toEqual(['Some steps open an app. Choose the app again if the macro was made on another computer.']);
    expect(drafts).toHaveLength(2);
    for (const [i, source] of [one, two].entries()) {
      expect(drafts[i]).toMatchObject({ name: source.name, hotkey: source.hotkey, playback: source.playback });
      expect(withoutIds(drafts[i]!.steps)).toEqual(withoutIds(source.steps));
    }
    const ids = drafts.flatMap((d) => d.steps.map((s) => s.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.some((v) => everything.some((s) => s.id === v))).toBe(false);
  });
  test('exports hold no private data', () => {
    const text = exportMacros([macro({ id: 'secret-id', runCount: 4242, lastRunAt: 1_777_777_777_777, createdAt: 1_666_666_666_666, updatedAt: 1_555_555_555_555 })]);
    for (const secret of ['secret-id', '4242', '1777777777777', '1666666666666', '1555555555555', 'runCount', 'createdAt', '"id"']) expect(text).not.toContain(secret);
  });
  test('an empty export and an empty macro', () => {
    expect(read(exportMacros([]))).toEqual({ drafts: [], notes: ['The file is empty.'] });
    expect(read(exportMacros([macro({ steps: [] })])).drafts[0]!.steps).toEqual([]);
  });
});

describe('Frostkey files', () => {
  const steps = [{ type: 'key', code: 'KeyE' }];
  test('a single macro, a list, or a wrapper, with defaults filled in', () => {
    for (const value of [{ name: 'A', steps }, [{ name: 'A', steps }], { macros: [{ name: 'A', steps }] }]) {
      const { drafts, notes } = read(value, 'x.json');
      expect(notes).toEqual([]);
      expect(drafts).toMatchObject([{ name: 'A', hotkey: null, steps: [{ type: 'key', code: 'KeyE', action: 'tap', holdMs: 40 }] }]);
    }
  });
  test('names are cleaned or taken from the file', () => {
    expect(read({ steps }, 'My farm.json').drafts[0]!.name).toBe('My farm');
    expect(read([{ steps }, { name: '  ', steps }], 'pack.json').drafts.map((d) => d.name)).toEqual(['pack 1', 'pack 2']);
    expect(read({ name: ` a\n\tb\u0000 `, steps }).drafts[0]!.name).toBe('a b');
    const long = read({ name: '😀'.repeat(60), steps }).drafts[0]!.name;
    expect(long).toBe('😀'.repeat(40));
    expect(read({ steps }, `${'n'.repeat(300)}.json`).drafts[0]!.name).toHaveLength(80);
  });
  test('one broken macro does not stop the others', () => {
    const { drafts, notes } = read({ macros: [{ name: 'Bad', steps: [{ type: 'key', code: 'Nope' }] }, { name: 'Good', steps }, 5, null, { name: 'No steps' }] });
    expect(drafts.map((d) => d.name)).toEqual(['Good']);
    expect(notes).toEqual(['Some entries in the file are not macros, so they were skipped.', expect.stringMatching(/^"Bad" was not added\. steps\.0\.code: Unknown key/)]);
  });
  test('hotkeys that cannot work or repeat are dropped with a note', () => {
    const key = (code: string) => ({ code, ctrl: false, alt: false, shift: false, meta: false });
    const { drafts, notes } = read([{ name: 'A', steps, hotkey: key('F9') }, { name: 'B', steps, hotkey: key('F9') }, { name: 'C', steps, hotkey: key('KeyW') }, { name: 'D', steps, hotkey: key('ShiftLeft') }, { name: 'E', steps, hotkey: key('F8') }]);
    expect(drafts.map((d) => d.hotkey?.code ?? null)).toEqual(['F9', null, null, null, 'F8']);
    expect(notes).toHaveLength(3);
  });
  test('not JSON, not macros, wrong type', () => {
    expect(read('{"macros": [').notes).toEqual(['The file is damaged or is not a Frostkey file.']);
    expect(read({ hello: 1 }).notes).toEqual(['The file does not contain any Frostkey macros.']);
    expect(read('"text"').drafts).toEqual([]);
    expect(importFile('photo.png', bytesOf('x')).notes).toEqual(['Frostkey can import .frostkey, .json, .ahk and .rec files.']);
    expect(importFile('photo.ahk', new Uint8Array([0x89, 0x50, 0, 0, 1, 2, 3, 0, 9])).notes).toEqual(['This is not a text file, so it could not be read.']);
    expect(importFile('', bytesOf('x')).drafts).toEqual([]);
    expect(IMPORT_EXTENSIONS).toEqual(['frostkey', 'json', 'ahk', 'rec']);
  });
  test('names from the file cannot reach object prototypes', () => {
    const text = '{"macros":[{"name":"P","__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"steps":[{"type":"wait","ms":5,"__proto__":{"polluted":true}}]}],"__proto__":{"polluted":true}}';
    const { drafts } = read(text);
    expect(drafts).toHaveLength(1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(drafts[0]!).sort()).toEqual(['hotkey', 'name', 'steps', ...('playback' in drafts[0]! ? ['playback'] : [])].sort());
    expect((drafts[0]!.steps[0] as unknown as Record<string, unknown>).polluted).toBeUndefined();
  });
  test('files made to freeze the app are refused quickly', () => {
    const nested = (depth: number) => `{"name":"x","steps":${'[{"type":"repeat","times":2,"steps":'.repeat(depth)}[]${'}]'.repeat(depth)}}`;
    const cases = [
      nested(LIMITS.depth), nested(100_000),
      `{"steps":[${'{},'.repeat(3_000_000)}{}]}`,
      `{"steps":[{"type":"path","points":[${'0,'.repeat(4_000_000)}0]}]}`,
      `[${'{"steps":[]},'.repeat(200_000)}{"steps":[]}]`,
      `{"steps":[{"type":"text","text":"${'x'.repeat(5_000_000)}"}]}`,
      '['.repeat(1_000_000),
    ];
    for (const text of cases) {
      const started = performance.now();
      const { drafts, notes } = read(text);
      expect(performance.now() - started, text.slice(0, 40)).toBeLessThan(5000);
      expect(drafts.length).toBeLessThanOrEqual(500);
      expect(notes.length).toBeGreaterThan(0);
    }
    expect(importFile('big.json', new Uint8Array(20 * 1024 * 1024 + 1)).notes).toEqual(['The file is larger than 20 MB, so it was not opened.']);
  });
  test('the deepest allowed nesting works', () => {
    const nest = (depth: number): unknown => (depth ? [{ type: 'repeat', times: 2, steps: nest(depth - 1) }] : [{ type: 'wait', ms: 1 }]);
    expect(read({ name: 'ok', steps: nest(LIMITS.depth - 1) }).drafts).toHaveLength(1);
    expect(read({ name: 'no', steps: nest(LIMITS.depth) }).notes.join()).toMatch(/6 levels deep/);
  });
  test('UTF-16 and byte order marks', () => {
    const text = JSON.stringify({ name: 'Ünï', steps });
    expect(importFile('a.json', bytesOf(`\ufeff${text}`)).drafts[0]!.name).toBe('Ünï');
    expect(importFile('a.json', new Uint8Array(Buffer.from(`\ufeff${text}`, 'utf16le'))).drafts[0]!.name).toBe('Ünï');
  });
});
