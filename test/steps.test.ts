import { describe, expect, it } from 'vitest';
import { flatten, freshIds, insertSteps, moveSteps, nudgeSteps, outline, removeSteps, topmost, unwrapRepeat, wrapInRepeat } from '../src/shared/steps';
import type { Step } from '../src/shared/types';

const w = (id: string): Step => ({ id, type: 'wait', ms: 1 });
const r = (id: string, ...steps: Step[]): Step => ({ id, type: 'repeat', times: 2, steps });
const show = (steps: readonly Step[]): string => steps.map((s) => (s.type === 'repeat' ? `${s.id}(${show(s.steps)})` : s.id)).join(' ');
const tree = [w('a'), r('R', w('b'), r('S', w('c'), w('d'))), w('e')];
const ids = (...x: string[]) => new Set(x);

describe('step tree', () => {
  it('flattens with parent and index', () => {
    expect(flatten(tree).map((f) => [f.step.id, f.depth, f.parentId, f.index])).toEqual([
      ['a', 0, null, 0], ['R', 0, null, 1], ['b', 1, 'R', 0], ['S', 1, 'R', 1], ['c', 2, 'S', 0], ['d', 2, 'S', 1], ['e', 0, null, 2],
    ]);
  });
  it('moves within one list in both directions', () => {
    const flat = [w('a'), w('b'), w('c'), w('d')];
    expect(show(moveSteps(flat, ids('a'), { parentId: null, index: 3 }))).toBe('b c a d');
    expect(show(moveSteps(flat, ids('d'), { parentId: null, index: 0 }))).toBe('d a b c');
    expect(show(moveSteps(flat, ids('b'), { parentId: null, index: 1 }))).toBe('a b c d');
    expect(show(moveSteps(flat, ids('b'), { parentId: null, index: 2 }))).toBe('a b c d');
    expect(show(moveSteps(flat, ids('a', 'c'), { parentId: null, index: 4 }))).toBe('b d a c');
  });
  it('moves into and out of repeats', () => {
    expect(show(moveSteps(tree, ids('a'), { parentId: 'S', index: 1 }))).toBe('R(b S(c a d)) e');
    expect(show(moveSteps(tree, ids('d'), { parentId: null, index: 0 }))).toBe('d a R(b S(c)) e');
  });
  it('nudges one line at a time, into and out of repeats', () => {
    const shape = (steps: Step[]): string => steps.map((s) => (s.type === 'repeat' ? `${s.id}(${shape(s.steps)})` : s.id)).join('');
    const down = (steps: Step[], ids: string[], times: number, by: -1 | 1 = 1) => Array.from({ length: times }).reduce<Step[]>((all) => nudgeSteps(all, new Set(ids), by), steps);
    const start = [w('a'), r('R', w('b'), w('c')), w('d')];
    expect([1, 2, 3, 4, 5, 6].map((n) => shape(down(start, ['a'], n)))).toEqual(['R(abc)d', 'R(bac)d', 'R(bca)d', 'R(bc)ad', 'R(bc)da', 'R(bc)da']);
    expect([1, 2, 3, 4, 5].map((n) => shape(down(start, ['d'], n, -1)))).toEqual(['aR(bcd)', 'aR(bdc)', 'aR(dbc)', 'adR(bc)', 'daR(bc)']);
    expect(shape(down([w('a'), w('b'), w('c')], ['a', 'b'], 1))).toBe('cab');
    // Steps that are apart stay where they are.
    expect(shape(down([w('a'), w('b'), w('c')], ['a', 'c'], 1))).toBe('abc');
  });
  it('never drops a repeat into itself', () => {
    expect(show(moveSteps(tree, ids('R'), { parentId: 'S', index: 0 }))).toBe(show(tree));
    expect(show(moveSteps(tree, ids('R'), { parentId: 'R', index: 0 }))).toBe(show(tree));
  });
  it('takes children along when both parent and child are selected', () => {
    expect(show(topmost(tree, ids('S', 'c', 'e')))).toBe('S(c d) e');
    expect(show(moveSteps(tree, ids('S', 'c'), { parentId: null, index: 0 }))).toBe('S(c d) a R(b) e');
  });
  it('wraps and unwraps', () => {
    const wrapped = wrapInRepeat(tree, ids('a', 'e'))!;
    const out = show(wrapped.steps).replace(wrapped.id, 'N');
    expect(out).toBe('N(a e) R(b S(c d))');
    expect(show(unwrapRepeat(tree, 'S'))).toBe('a R(b c d) e');
    expect(show(unwrapRepeat(tree, 'R'))).toBe('a b S(c d) e');
    expect(wrapInRepeat(tree, ids('missing'))).toBeNull();
  });
  it('says what a macro does, line by line', () => {
    const k = (code: string, action: 'tap' | 'down' | 'up' = 'tap'): Step => ({ id: code + action, type: 'key', code, action, holdMs: 1 });
    const off: Step = { id: 'o', type: 'scroll', dx: 0, dy: 1, off: true };
    const text: Step = { id: 't', type: 'text', text: 'hi', delayMs: 0 };
    const click: Step = { id: 'k', type: 'click', button: 'left', action: 'click', at: { x: 1, y: 2 }, holdMs: 1 };
    expect(outline([off, r('R', text, k('KeyA'), k('KeyB')), click, { id: 'l', type: 'launch', appId: 'gone' }], []))
      .toEqual([expect.stringMatching(/^Repeat /), '    Type: hi', '    Press A, B', 'Left click at 1, 2', 'Open an app']);
    expect(outline([k('ControlLeft', 'down'), k('ShiftLeft', 'down'), k('KeyT'), k('ControlLeft', 'up'), k('ShiftLeft', 'up'), k('KeyW', 'down')], []))
      .toEqual(['Press Ctrl + Shift + T', 'Hold down W']);
    expect(outline([off], [])).toEqual(['Nothing']);
    expect(outline(Array.from({ length: 150 }, () => w('a')), [])).toHaveLength(150);
  });
  it('shows what cannot be seen, and does not call a key let go that is still down', () => {
    const k = (code: string, action: 'tap' | 'down' | 'up' = 'tap'): Step => ({ id: code, type: 'key', code, action, holdMs: 1 });
    const t = (text: string): Step => ({ id: 't', type: 'text', text, delayMs: 0 });
    const family = '\u{1F469}\u200D\u{1F4BB} \u2764\uFE0F';
    expect(outline([t('shutdown /s\r\n'), t('a\tb'), t('x\u202Ey\u200B'), t(`${family} é 日本`)], []))
      .toEqual(['Type: shutdown /s[Enter]', 'Type: a[Tab]b', 'Type: x[U+202E]y[U+200B]', `Type: ${family} é 日本`]);
    expect(outline([k('MetaLeft', 'down'), k('ShiftLeft', 'down'), k('F13'), k('ShiftLeft', 'up'), k('ShiftLeft', 'up'), k('KeyR')], []))
      .toEqual(['Hold down Left Win', 'Press Shift + F13', 'Let go of Left Shift', 'Press R']);
  });
  it('hands back the same steps when nothing would move', () => {
    expect(moveSteps(tree, ids('b'), { parentId: 'R', index: 1 })).toBe(tree);
    expect(nudgeSteps(tree, ids('a'), -1)).toBe(tree);
    expect(nudgeSteps(tree, ids('a'), 1)).not.toBe(tree);
  });
  it('removes, inserts and renews ids without touching the input', () => {
    const before = JSON.stringify(tree);
    expect(show(removeSteps(tree, ids('b', 'e')))).toBe('a R(S(c d))');
    expect(show(insertSteps(tree, { parentId: 'R', index: 2 }, [w('x')]))).toBe('a R(b S(c d) x) e');
    const fresh = flatten(freshIds(tree)).map((f) => f.step.id);
    expect(new Set([...fresh, ...flatten(tree).map((f) => f.step.id)]).size).toBe(14);
    expect(JSON.stringify(tree)).toBe(before);
  });
});
