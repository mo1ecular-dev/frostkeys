import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAYBACK, DEFAULT_SETTINGS } from '../src/shared/macro';
import type { Hotkey, Macro, RunState } from '../src/shared/types';

const system = vi.hoisted(() => ({ keys: new Map<string, () => void>(), taken: new Set<string>(), registered: 0 }));
vi.mock('electron', () => ({
  globalShortcut: {
    register: (a: string, run: () => void) => {
      if (system.taken.has(a)) return false;
      system.registered++;
      system.keys.set(a, run);
      return true;
    },
    unregister: (a: string) => system.keys.delete(a),
    unregisterAll: () => system.keys.clear(),
  },
}));
const { createHotkeys, whileHolding } = await import('../src/main/hotkeys');

const key = (code: string, mods: Partial<Hotkey> = {}): Hotkey => ({ code, ctrl: false, alt: false, shift: false, meta: false, ...mods });
const macro = (id: string, hotkey: Hotkey | null): Macro => ({ id, name: id, hotkey, playback: DEFAULT_PLAYBACK, steps: [], createdAt: 0, updatedAt: 0, lastRunAt: null, runCount: 0 });
const idle: RunState = { status: 'idle', macroId: null, macroName: null, round: 0, rounds: null, stepId: null, progress: 0, startsAt: null };
const playing = (macroId: string): RunState => ({ ...idle, status: 'running', macroId });

let down: boolean;
let pressing: string[];
const actions = { macro: vi.fn(), record: vi.fn(), stop: vi.fn(), conflicts: vi.fn(), isDown: () => down, isPressing: (code: string) => pressing.includes(code) };
const press = async (a: string) => {
  system.keys.get(a)?.();
  await vi.advanceTimersByTimeAsync(1);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setImmediate'] });
  system.keys.clear();
  system.taken.clear();
  system.registered = 0;
  down = false;
  pressing = [];
  vi.clearAllMocks();
});

describe('hotkeys', () => {
  it('lists every other mix of modifiers', () => {
    expect(whileHolding(key('F8'))).toHaveLength(15);
    expect(whileHolding(key('KeyL', { ctrl: true, alt: true })).map((h) => [h.ctrl, h.alt, h.shift, h.meta].map(Number).join(''))).toEqual(['1110', '1101', '1111']);
  });

  it('can stop a macro that holds modifiers, and only listens for those mixes while it plays', async () => {
    const h = createHotkeys(actions);
    const state = { macros: [macro('a', key('F6'))], settings: DEFAULT_SETTINGS };
    h.sync({ ...state, run: idle });
    expect([...system.keys.keys()]).toEqual(['F8', 'F7', 'F6']);
    h.sync({ ...state, run: playing('a') });
    await press('Shift+F8');
    await press('Control+Shift+F6');
    expect(actions.stop).toHaveBeenCalledTimes(2);
    h.sync({ ...state, run: idle });
    expect([...system.keys.keys()]).toEqual(['F8', 'F7', 'F6']);
  });

  it('leaves unchanged hotkeys registered', () => {
    const h = createHotkeys(actions);
    h.sync({ macros: [], settings: DEFAULT_SETTINGS, run: idle });
    h.sync({ macros: [macro('new', null)], settings: DEFAULT_SETTINGS, run: idle });
    h.sync({ macros: [macro('new', key('F9'))], settings: DEFAULT_SETTINGS, run: idle });
    expect(system.registered).toBe(3);
  });

  it('runs the macro that holds the hotkey now', async () => {
    const h = createHotkeys(actions);
    h.sync({ macros: [macro('a', key('F6'))], settings: DEFAULT_SETTINGS, run: idle });
    h.sync({ macros: [macro('b', key('F6'))], settings: DEFAULT_SETTINGS, run: idle });
    await press('F6');
    expect(actions.macro.mock.calls).toEqual([['b']]);
  });

  it('counts a held key once, but never holds back stop', async () => {
    const h = createHotkeys(actions);
    h.sync({ macros: [macro('a', key('F6'))], settings: DEFAULT_SETTINGS, run: idle });
    down = true;
    for (let i = 0; i < 5; i++) await press('F6');
    expect(actions.macro).toHaveBeenCalledTimes(1);
    down = false;
    await vi.advanceTimersByTimeAsync(60);
    await press('F6');
    expect(actions.macro).toHaveBeenCalledTimes(2);
    down = true;
    await press('F8');
    await press('F8');
    expect(actions.stop).toHaveBeenCalledTimes(2);
  });

  it('ignores hotkeys the running macro presses itself, except stop', async () => {
    const h = createHotkeys(actions);
    h.sync({ macros: [macro('a', key('KeyE', { ctrl: true })), macro('b', key('F9'))], settings: DEFAULT_SETTINGS, run: playing('a') });
    pressing = ['KeyE', 'F9', 'F7', 'F8'];
    for (const a of ['Control+E', 'Control+Shift+E', 'F9', 'F7']) await press(a);
    expect([actions.macro, actions.record, actions.stop].map((f) => f.mock.calls.length)).toEqual([0, 0, 0]);
    await press('F8');
    expect(actions.stop).toHaveBeenCalledTimes(1);
    // The person can still stop it with its own hotkey while it is busy with other keys.
    pressing = ['F9'];
    await press('Control+Shift+E');
    expect(actions.stop).toHaveBeenCalledTimes(2);
  });

  it('leaves out hotkeys nobody has agreed to', () => {
    const h = createHotkeys(actions);
    h.sync({ macros: [{ ...macro('a', key('F6')), unconfirmed: 'claude' }, { ...macro('b', key('F9')), unconfirmed: 'import' }], settings: DEFAULT_SETTINGS, run: playing('a') });
    expect([...system.keys.keys()].filter((k) => /F6|F9/.test(k))).toEqual([]);
    h.sync({ macros: [{ ...macro('a', key('F6')), unconfirmed: 'claude' }], settings: { ...DEFAULT_SETTINGS, claudeRuns: 'allow' }, run: idle });
    expect([...system.keys.keys()]).toContain('F6');
  });

  it('reports hotkeys another app owns, and lets go of all of them while one is being picked', () => {
    system.taken.add('F6');
    const h = createHotkeys(actions);
    h.sync({ macros: [macro('a', key('F6'))], settings: DEFAULT_SETTINGS, run: idle });
    expect(actions.conflicts).toHaveBeenLastCalledWith(['F6']);
    h.setCapturing(true);
    expect(system.keys.size).toBe(0);
    system.taken.clear();
    h.setCapturing(false);
    expect([...system.keys.keys()]).toContain('F6');
    expect(actions.conflicts).toHaveBeenLastCalledWith([]);
  });

  it('does not set off a hotkey with the press that chose it', async () => {
    const h = createHotkeys(actions);
    h.setCapturing(true);
    down = true;
    h.setCapturing(false);
    h.sync({ macros: [macro('a', key('F9'))], settings: DEFAULT_SETTINGS, run: idle });
    await press('F9');
    expect(actions.macro).not.toHaveBeenCalled();
    down = false;
    await vi.advanceTimersByTimeAsync(50);
    await press('F9');
    expect(actions.macro).toHaveBeenCalledTimes(1);
  });

  it('switches macro hotkeys off but keeps stop and record', () => {
    const h = createHotkeys(actions);
    h.sync({ macros: [macro('a', key('F6'))], settings: { ...DEFAULT_SETTINGS, hotkeysOn: false }, run: idle });
    expect([...system.keys.keys()]).toEqual(['F8', 'F7']);
  });
});
