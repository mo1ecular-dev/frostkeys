import { describe, expect, it } from 'vitest';
import { KEYS } from '../../src/shared/keys';
import { hotkeyLabel } from '../../src/shared/macro';
import type { Step } from '../../src/shared/types';
import { INSTRUCTIONS, stepInput, toolList, TOOLS } from '../../src/main/mcp/definitions';
import { editSteps, type Edit } from '../../src/main/mcp/edit';
import { parseHotkey, toKeyCode } from '../../src/main/mcp/keys';
import { indexSteps, neverReleased, readSteps, showSteps } from '../../src/main/mcp/steps';
import { app } from './fake-control';

const known = { saved: indexSteps([]), apps: [app('Roblox')] };
const wait = (id: string, ms = 10): Step => ({ id, type: 'wait', ms });
const trail = (id: string, n: number): Step => ({ id, type: 'path', points: Array.from({ length: n }, (_, i) => [8, i, i * 2]) });

describe('key names', () => {
  it.each([
    ['e', 'KeyE'], ['E', 'KeyE'], ['KeyE', 'KeyE'], ['ctrl', 'ControlLeft'], ['Right Ctrl', 'ControlRight'], ['enter', 'Enter'], ['return', 'Enter'],
    ['space', 'Space'], [' ', 'Space'], ['up', 'ArrowUp'], ['arrow_up', 'ArrowUp'], ['5', 'Digit5'], ['num5', 'Numpad5'], ['Num +', 'NumpadAdd'],
    ['Num -', 'NumpadSubtract'], ['numpad 5', 'Numpad5'], ['-', 'Minus'], ['page-up', 'PageUp'], ['PgDn', 'PageDown'], ['f6', 'F6'], ['win', 'MetaLeft'],
    ['esc', 'Escape'], ['ShiftLeft', 'ShiftLeft'], ["'", 'Quote'], ['\\', 'Backslash'], ['+', 'Equal'],
  ])('reads %j as %s', (name, code) => expect(toKeyCode(name)).toBe(code));

  it('accepts every code and label of the key table', () => {
    for (const k of KEYS) {
      expect(toKeyCode(k.code)).toBe(k.code);
      expect(toKeyCode(k.label)).toBe(k.code);
      expect(toKeyCode(k.label.toLowerCase())).toBe(k.code);
    }
  });
  it('explains what to do about names it does not know', () => {
    expect(() => toKeyCode('banana')).toThrow(/Unknown key "banana".*list_keys/);
    expect(() => toKeyCode('ctrl+c')).toThrow(/more than one key/);
    expect(() => toKeyCode('left click')).toThrow(/click step/);
  });
  it('reads hotkeys, including the way Frostkey writes them', () => {
    expect(parseHotkey('F6')).toEqual({ code: 'F6', ctrl: false, alt: false, shift: false, meta: false });
    expect(parseHotkey('ctrl+shift+k')).toEqual({ code: 'KeyK', ctrl: true, alt: false, shift: true, meta: false });
    for (const text of ['Ctrl + Alt + Num +', 'Ctrl + Num -', 'Win + Up', 'Ctrl + =', 'Alt + -']) expect(hotkeyLabel(parseHotkey(text))).toBe(text);
    expect(parseHotkey('Ctrl++').code).toBe('Equal');
    expect(() => parseHotkey('Ctrl+')).toThrow(/Unknown key/);
  });
});

describe('tool descriptions', () => {
  it('stay within the length Claude Code reads', () => {
    expect(INSTRUCTIONS.length).toBeLessThan(2048);
    for (const t of toolList()) expect(t.description!.length, t.name).toBeLessThan(2048);
  });
  it('are plain JSON Schema objects without references', () => {
    for (const t of toolList()) {
      expect(t.inputSchema.type).toBe('object');
      expect(JSON.stringify(t.inputSchema)).not.toMatch(/\$ref|oneOf|\$schema/);
      expect(t.title && t.annotations?.readOnlyHint !== undefined).toBe(true);
    }
  });
  it('teach with an example that works', () => {
    const example = /: (\[\{.*\])$/m.exec(TOOLS.create_macro.description)![1]!;
    const steps = readSteps(JSON.parse(example), known);
    expect(steps.map((s) => s.type)).toEqual(['key', 'wait', 'key', 'repeat']);
    expect(neverReleased(steps)).toEqual([]);
  });
  it('only show step forms that work', () => {
    const shown = [...TOOLS.create_macro.description.matchAll(/^- (\{.*?\})(?: |$)/gm)].map((m) => m[1]!).filter((s) => !s.includes('...'));
    expect(shown.length).toBeGreaterThanOrEqual(5);
    for (const s of shown) expect(stepInput.safeParse(JSON.parse(s)).success, s).toBe(true);
  });
});

describe('reading steps', () => {
  it('fills in defaults and normalises names at every level', () => {
    const [key, repeat] = readSteps([{ type: 'key', code: 'e' }, { type: 'repeat', times: 2, steps: [{ type: 'launch', appId: 'roblox' }] }], known);
    expect(key).toMatchObject({ code: 'KeyE', action: 'tap', holdMs: 40 });
    expect(repeat).toMatchObject({ steps: [{ type: 'launch', appId: known.apps[0]!.id }] });
  });
  it.each<[unknown, RegExp]>([
    [{ type: 'press', key: 'e' }, /^Step 1: type must be key, text, click/],
    [{ type: 'key' }, /^Step 1: code is missing\.$/],
    [{ type: 'wait', ms: '5' }, /^Step 1: ms must be a number\.$/],
    [{ type: 'wait', ms: -5 }, /^Step 1: ms must be at least 0\.$/],
    [{ type: 'key', code: 'nope' }, /^Step 1: Unknown key "nope"/],
    [{ type: 'repeat', times: 2, steps: [{ type: 'wait', ms: 1 }, { type: 'wait' }] }, /^Step 1\.2: ms is missing\.$/],
    [{ type: 'repeat', times: 0, steps: [] }, /^Step 1: times must be at least 1\.$/],
    [{ type: 'repeat', times: 2 }, /^Step 1: This repeat step has no steps/],
    [{ type: 'path' }, /^Step 1: This path step has no points/],
    [{ type: 'path', points: [[1, 2]] }, /^Step 1: points 1 needs 3 values\.$/],
    [{ type: 'launch', appId: 'Steam' }, /^Step 1: There is no app "Steam"/],
    [{ type: 'wait', ms: 1e12 }, /^Step 1: ms must be at most 86400000\.$/],
    ['wait', /^Step 1: must be an object\.$/],
    [null, /^Step 1: must be an object\.$/],
  ])('explains what is wrong with %j', (step, message) => expect(() => readSteps([step], known)).toThrow(message));

  it('refuses very deep repeats', () => {
    let step: unknown = { type: 'wait', ms: 1 };
    for (let i = 0; i < 50; i++) step = { type: 'repeat', times: 1, steps: [step] };
    expect(() => readSteps([step], known)).toThrow('Repeats can be nested 6 levels deep at most.');
  });
});

describe('showing steps', () => {
  const steps: Step[] = [trail('aaaaaaaa-1', 500), trail('bbbbbbbb-1', 3), { id: 'cccccccc-1', type: 'repeat', times: 2, steps: [trail('dddddddd-1', 40)] }];

  it('summarises long mouse trails unless asked for the points', () => {
    const text = showSteps(steps, indexSteps(steps));
    expect(text.length).toBeLessThan(600);
    expect(text).toContain('Recorded mouse trail with 500 points over 4 s, from 0,0 to 499,998.');
    expect(text).toContain('"points":[[8,0,0],[8,1,2],[8,2,4]]');
    expect(showSteps(steps, indexSteps(steps), { pathPoints: true })).toContain('[8,499,998]');
  });
  it('gives back the saved contents when the short form is sent back', () => {
    const shown = showSteps(steps, indexSteps(steps)).split('\n').map((l) => JSON.parse(l));
    expect(shown[0].id).toBe('aaaaaaaa');
    expect(readSteps(shown, { ...known, saved: indexSteps(steps) })).toEqual(steps);
  });
  it('keeps full ids when short ones would be the same', () => {
    const twins = [wait('aaaaaaaa-1'), wait('aaaaaaaa-2')];
    expect(showSteps(twins, indexSteps(twins))).toContain('"aaaaaaaa-2"');
  });
  it('notices keys that stay down', () => {
    const held = readSteps([{ type: 'key', code: 'w', action: 'down' }, { type: 'click', action: 'down' }, { type: 'click', action: 'up' }], known);
    expect(neverReleased(held)).toEqual(['W']);
  });
});

describe('editing steps', () => {
  it('stays fast with a very long recording', () => {
    const inner = Array.from({ length: 15_000 }, (_, i) => wait(`${String(i).padStart(8, '0')}-xxxx`));
    const steps: Step[] = [{ id: 'loop', type: 'repeat', times: 1, steps: inner }];
    const started = Date.now();
    const next = editSteps(steps, [
      { op: 'update', ids: ['loop'], set: { times: 5 } },
      { op: 'update', ids: inner.slice(0, 50).map((s) => s.id.slice(0, 8)), set: { ms: 1 } },
    ], []);
    expect(next).toMatchObject([{ times: 5 }]);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  const original: Step[] = [wait('a'), { id: 'r', type: 'repeat', times: 2, steps: [wait('r1'), trail('r2', 100)] }, wait('b'), trail('p', 300)];
  const ids = (steps: Step[]): string => steps.map((s) => (s.type === 'repeat' ? `${s.id}(${ids(s.steps)})` : s.id)).join(' ');
  const edit = (...edits: Edit[]) => editSteps(original, edits, known.apps);

  it.each<[string, Edit[], string]>([
    ['insert at the end', [{ op: 'insert', steps: [{ type: 'wait', ms: 1, id: 'n' }] }], 'a r(r1 r2) b p n'],
    ['insert at the start', [{ op: 'insert', position: 'start', steps: [{ type: 'wait', ms: 1, id: 'n' }] }], 'n a r(r1 r2) b p'],
    ['insert before', [{ op: 'insert', position: 'before', target: 'r2', steps: [{ type: 'wait', ms: 1, id: 'n' }] }], 'a r(r1 n r2) b p'],
    ['insert into a repeat', [{ op: 'insert', target: 'r', steps: [{ type: 'wait', ms: 1, id: 'n' }] }], 'a r(r1 r2 n) b p'],
    ['remove', [{ op: 'remove', ids: ['a', 'r2'] }], 'r(r1) b p'],
    ['remove a step and its parent', [{ op: 'remove', ids: ['r', 'r1'] }], 'a b p'],
    ['move into a repeat', [{ op: 'move', ids: ['p', 'a'], position: 'start', target: 'r' }], 'r(p a r1 r2) b'],
    ['move out of a repeat', [{ op: 'move', ids: ['r1'], position: 'after', target: 'b' }], 'a r(r2) b r1 p'],
    ['move a step with its parent once', [{ op: 'move', ids: ['r', 'r1'] }], 'a b p r(r1 r2)'],
    ['replace several', [{ op: 'replace', ids: ['b', 'a'], steps: [{ type: 'wait', ms: 1, id: 'n' }] }], 'r(r1 r2) n p'],
    ['edits that build on each other', [
      { op: 'insert', steps: [{ type: 'repeat', times: 3, steps: [], id: 'new' }] },
      { op: 'move', ids: ['a', 'b'], target: 'new' },
    ], 'r(r1 r2) p new(a b)'],
  ])('%s', (_, edits, expected) => expect(ids(edit(...edits))).toBe(expected));

  it('updates fields of several steps, also inside a step updated in the same edit', () => {
    const next = edit({ op: 'update', ids: ['r'], set: { times: 9 } }, { op: 'update', ids: ['a', 'b', 'r1'], set: { ms: 200 } });
    expect(next).toMatchObject([{ ms: 200 }, { times: 9, steps: [{ ms: 200 }, { type: 'path' }] }, { ms: 200 }, { type: 'path' }]);
    expect(edit({ op: 'update', ids: ['r', 'r1'], set: { off: true } })).toMatchObject([{}, { off: true, steps: [{ off: true }, {}] }, {}, {}]);
  });
  it('keeps recorded trails untouched', () => {
    const next = edit({ op: 'update', ids: ['p', 'r'], set: { off: true } }, { op: 'move', ids: ['r2'] });
    expect(next.find((s) => s.id === 'p')).toMatchObject({ off: true, points: (original[3] as { points: unknown }).points });
    expect(next.at(-1)).toEqual((original[1] as { steps: Step[] }).steps[1]);
  });
  it.each<[Edit, RegExp]>([
    [{ op: 'remove', ids: ['zzz'] }, /^Edit 2 \(remove\): There is no step "zzz".*Nothing was changed\.$/],
    [{ op: 'remove' }, /ids is missing/],
    [{ op: 'remove', ids: [] }, /ids is empty/],
    [{ op: 'insert' }, /steps is missing/],
    [{ op: 'insert', position: 'before', steps: [] }, /needs target/],
    [{ op: 'insert', position: 'end', target: 'a', steps: [] }, /only works inside a repeat step/],
    [{ op: 'move', ids: ['r'], target: 'r' }, /cannot be moved into or next to itself/],
    [{ op: 'move', ids: ['r'], target: 'r1', position: 'after' }, /cannot be moved into or next to itself/],
    [{ op: 'replace', ids: ['r1', 'r'], steps: [] }, /outer one only/],
    [{ op: 'update', ids: ['b'], set: { type: 'key' } }, /cannot change the type/],
    [{ op: 'update', ids: ['b'], set: { ms: 'long' } }, /^Edit 2 \(update\): ms must be a number\. Nothing/],
  ])('refuses %j and leaves the original alone', (bad, message) => {
    const before = structuredClone(original);
    expect(() => edit({ op: 'update', ids: ['r1', 'a'], set: { ms: 999 } }, bad)).toThrow(message);
    expect(original).toEqual(before);
  });
});
