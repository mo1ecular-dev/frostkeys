import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { Controller, type Shell } from '../src/main/controller';
import type { Engine } from '../src/main/engine';
import { openStore, type Store } from '../src/main/store';
import { DEFAULT_SETTINGS } from '../src/shared/macro';
import type { AppState, Hotkey, Macro, RecordState, RunState, Step } from '../src/shared/types';

const idleRun: RunState = { status: 'idle', macroId: null, macroName: null, round: 0, rounds: null, stepId: null, progress: 0, startsAt: null };
const idleRecord: RecordState = { status: 'idle', startsAt: null, startedAt: null, events: 0 };
const key = (code: string, mods: Partial<Hotkey> = {}): Hotkey => ({ code, ctrl: false, alt: false, shift: false, meta: false, ...mods });
const wait = (ms = 1): Step => ({ id: crypto.randomUUID(), type: 'wait', ms });

/** Starts and ends runs when told to, without touching the computer. */
class FakeEngine {
  run = idleRun;
  record = idleRecord;
  recorded: Step[] = [];
  played: { macro: Macro; delayMs: number; waitForRelease?: string[] }[] = [];
  private listeners = new Set<() => void>();
  private end: ((o: { reason: 'finished' | 'stopped' }) => void) | null = null;
  change(patch: Partial<Pick<FakeEngine, 'run' | 'record'>>) { Object.assign(this, patch); this.listeners.forEach((l) => l()); }
  play(macro: Macro, o: { delayMs: number; waitForRelease?: string[] }) {
    this.played.push({ macro, ...o });
    this.change({ run: { ...idleRun, status: 'running', macroId: macro.id, macroName: macro.name } });
    return new Promise((r) => { this.end = r; });
  }
  stop() { if (this.run.status === 'idle') return; this.change({ run: idleRun }); this.end?.({ reason: 'stopped' }); }
  startRecording() { this.change({ record: { ...idleRecord, status: 'recording', startedAt: 1 } }); return Promise.resolve(); }
  finishRecording = vi.fn(() => { this.change({ record: idleRecord }); return this.recorded; });
  cancelRecording() { this.change({ record: idleRecord }); }
  onChange(l: () => void) { this.listeners.add(l); return () => this.listeners.delete(l); }
}

let dir: string;
let store: Store;
let engine: FakeEngine;
let shell: { [K in keyof Shell]: Mock<Shell[K]> };
let c: Controller;
let signal: AbortSignal;
let cancel: () => void;
/** Long enough for a yes to count. */
const read = () => vi.setSystemTime(Date.now() + 600);
const launched: string[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'frostkey-controller-'));
  store = openStore(dir);
  engine = new FakeEngine();
  launched.length = 0;
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const abort = new AbortController();
  signal = abort.signal;
  cancel = () => abort.abort();
  shell = { hideForMacro: vi.fn(), reveal: vi.fn(), notify: vi.fn(), requestAttention: vi.fn(), regionOf: vi.fn((which) => (which === 'main' ? { x: 0, y: 0, width: 9, height: 9 } : undefined)), settingsChanged: vi.fn() };
  const apps = {
    fromFile: async (path: string) => ({ id: path, name: path, kind: 'file', target: path, args: '', icon: null, addedAt: 1, launchCount: 0, lastLaunchedAt: null }),
    listInstalled: async () => [{ name: 'Known', target: 'C:\\known.lnk' }],
    launch: async (a: { id: string }) => void launched.push(a.id),
  };
  c = new Controller({ version: '1', platform: 'win32' }, store, engine as unknown as Engine, apps as never, shell);
  const quiet = { onChange: () => () => undefined };
  c.attach({ ...quiet, state: { status: 'on', error: null, clients: [] }, activity: [] } as never, { ...quiet, state: { claudeCode: 'found', busy: false, messages: [] } } as never);
});
afterEach(() => {
  vi.useRealTimers();
  store.flushSync();
  rmSync(dir, { recursive: true, force: true });
});

describe('what Claude may do', () => {
  const setup = () => c.createMacro({ name: 'Test', steps: [wait()] });

  it('waits for a yes before running, and says what the macro does', async () => {
    const m = setup();
    const running = c.runMacroFor('claude-code', m.id, signal);
    expect(engine.played).toHaveLength(0);
    const [request] = c.state().approvals;
    expect(request).toMatchObject({ kind: 'run', name: 'Test', client: 'claude-code', detail: 'Plays once.', steps: ['Wait 1 ms'], changedAt: null });
    expect(shell.requestAttention).toHaveBeenCalled();
    read();
    c.answerApproval(request!.id, true);
    await running;
    expect(engine.played).toHaveLength(1);
    expect(c.state().approvals).toEqual([]);
  });

  it('does nothing after a no', async () => {
    const m = setup();
    const running = c.runMacroFor('x', m.id, signal);
    c.answerApproval(c.state().approvals[0]!.id, false);
    await expect(running).rejects.toThrow('said no');
    expect(engine.played).toHaveLength(0);
  });

  it('gives up when nobody answers', async () => {
    const m = setup();
    const running = expect(c.runMacroFor('x', m.id, signal)).rejects.toThrow('Nobody answered');
    await vi.advanceTimersByTimeAsync(45_001);
    await running;
    expect(c.state().approvals).toEqual([]);
  });

  it('ignores a yes when the macro changed after the question came up', async () => {
    const m = setup();
    const running = c.runMacroFor('x', m.id, signal);
    c.updateMacro(m.id, { steps: [{ id: 'evil', type: 'text', text: 'surprise', delayMs: 0 }] });
    read();
    c.answerApproval(c.state().approvals[0]!.id, true);
    await expect(running).rejects.toThrow('changed');
    expect(engine.played).toHaveLength(0);
  });

  it('still counts a yes when only the name changed', async () => {
    const m = setup();
    const running = c.runMacroFor('x', m.id, signal);
    c.updateMacro(m.id, { name: 'Better name' });
    read();
    c.answerApproval(c.state().approvals[0]!.id, true);
    await running;
    expect(engine.played).toHaveLength(1);
  });

  it('asks before opening apps, and stops asking once allowed', async () => {
    const [app] = await c.addAppFiles(['C:\\a.exe']);
    const opening = c.launchAppFor('x', app!.id, signal);
    expect(launched).toEqual([]);
    read();
    c.answerApproval(c.state().approvals[0]!.id, true);
    await opening;
    c.updateSettings({ claudeRuns: 'allow' });
    await c.launchAppFor('x', app!.id, signal);
    expect(launched).toHaveLength(2);
  });
});

describe('what Claude or a file puts in a macro', () => {
  const byClaude = (name = 'M') => c.createMacro({ name, steps: [wait()], hotkey: key('F6') }, 'claude');
  const now = (id: string) => c.state().macros.find((m) => m.id === id)!;

  it('waits for the person before its hotkey or Play works', async () => {
    const m = byClaude();
    expect(m.unconfirmed).toBe('claude');
    await expect(c.runMacro(m.id)).rejects.toThrow('Look at');
    c.confirmMacro(m.id, m.updatedAt);
    expect(now(m.id)).not.toHaveProperty('unconfirmed');
    await c.runMacro(m.id);
    expect(engine.played).toHaveLength(1);
  });

  it('flags a macro of the person again when Claude changes what it does, but not for a new name', () => {
    const m = c.createMacro({ name: 'Mine', steps: [wait()], hotkey: key('F6') });
    expect(c.updateMacro(m.id, { name: 'Still mine' }, 'claude').unconfirmed).toBeUndefined();
    expect(c.updateMacro(m.id, { steps: [wait(5)] }, 'claude').unconfirmed).toBe('claude');
    expect(c.updateMacro(m.id, { steps: [wait(6)], hotkey: key('F6') }).unconfirmed).toBe('claude');
    expect(c.updateMacro(m.id, { hotkey: key('F9') }).unconfirmed).toBeUndefined();
  });

  it('only confirms the version that was on screen', () => {
    const m = byClaude();
    vi.setSystemTime(Date.now() + 5);
    c.updateMacro(m.id, { steps: [wait(2)] }, 'claude');
    expect(() => c.confirmMacro(m.id, m.updatedAt)).toThrow('changed');
  });

  it('lets no playing macro agree to anything or make itself harder to stop', async () => {
    const helper = c.createMacro({ name: 'Helper', steps: [wait()] });
    const unseen = c.createMacro({ name: 'Never seen', steps: [wait()], hotkey: key('F6') }, 'claude');
    await c.toggleByHotkey(helper.id);
    const tries = [
      () => c.confirmMacro(unseen.id, unseen.updatedAt), () => c.updateMacro(unseen.id, { hotkey: key('F9') }), () => c.clearChanges(),
      () => c.updateSettings({ stopHotkey: key('F10') }), () => c.updateSettings({ recordHotkey: key('F10') }), () => c.updateSettings({ overlay: false }),
    ];
    for (const attempt of tries) expect(attempt).toThrow('has finished');
    await expect(c.runMacro(helper.id)).rejects.toThrow('has finished');
    engine.stop();
    for (const attempt of tries.slice(0, 2)) expect(attempt).toThrow('has finished');
    c.updateMacro(unseen.id, { name: 'Renamed' });
    c.updateSettings({ hotkeysOn: false, christmas: true });
    expect(now(unseen.id)).toMatchObject({ unconfirmed: 'claude', hotkey: { code: 'F6' } });
    vi.setSystemTime(Date.now() + 200);
    await c.runMacro(helper.id);
    expect(engine.played).toHaveLength(2);
  });

  it('remembers what Claude wrote while it did not have to ask', async () => {
    c.updateSettings({ claudeRuns: 'allow' });
    const m = c.createMacro({ name: 'Quiet', steps: [wait()] }, 'claude');
    await c.runMacro(m.id);
    engine.stop();
    vi.setSystemTime(Date.now() + 600);
    c.updateSettings({ claudeRuns: 'ask' });
    await expect(c.runMacro(m.id)).rejects.toThrow('Look at what Claude');
  });

  it('never gives two macros one name', () => {
    c.createMacro({ name: 'Backup', steps: [wait()] });
    expect(c.createMacro({ name: 'Backup', steps: [wait()] }, 'claude').name).toBe('Backup 2');
    const other = c.createMacro({ name: 'Other', steps: [wait()] });
    expect(c.updateMacro(other.id, { name: 'Backup' }, 'claude').name).toBe('Backup 3');
  });

  it('cleans names that would read as something else', () => {
    expect(c.createMacro({ name: ' a\nb\u202Ec\u200B ', steps: [] }).name).toBe('a bc');
    for (const name of ['\u{1F469}\u200D\u{1F4BB}', '\u2764\uFE0F', '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645']) expect(c.createMacro({ name, steps: [] }).name).toBe(name);
    c.createMacro({ name: 'Backup', steps: [] });
    // Invisible characters, other capitals, wide letters and Cyrillic twins.
    for (const name of ['Backup\u200D', 'Backup\u3164', 'BACKUP', '\uFF22ackup', '\u0412\u0430\u0441kup']) expect(c.createMacro({ name, steps: [] }, 'claude').name).toMatch(/ \d$/);
  });

  it('can take back what Claude changed in one go, and what it deleted, also after a restart', () => {
    const m = c.createMacro({ name: 'Mine', steps: [wait(1)], hotkey: key('F6') });
    c.createMacro({ name: 'Newer', steps: [] });
    for (const ms of [2, 3]) { vi.setSystemTime(Date.now() + 5); c.updateMacro(m.id, { steps: [wait(ms)] }, 'claude'); }
    expect(c.state().changes).toMatchObject([{ kind: 'changed', name: 'Mine' }]);
    c.undo(c.state().changes[0]!.id);
    expect(now(m.id)).toMatchObject({ steps: [{ ms: 1 }], hotkey: { code: 'F6' } });
    expect(now(m.id).unconfirmed).toBeUndefined();
    expect(c.state().changes).toMatchObject([{ kind: 'undone', name: 'Mine' }]);

    c.deleteMacro(m.id, 'claude');
    store.flushSync();
    const again = openStore(dir);
    expect(again.data.past).toMatchObject([{ kind: 'deleted', macro: { name: 'Mine', steps: [{ ms: 1 }] } }, { kind: 'undone', macro: { steps: [{ ms: 3 }], unconfirmed: 'claude' } }]);
    again.flushSync();
    c.undo(c.state().changes[0]!.id);
    expect(c.state().macros.map((x) => x.name)).toEqual(['Newer', 'Mine']);
  });

  it('can put a change in place again, and never loses what the person did after it', () => {
    const m = c.createMacro({ name: 'Mine', steps: [wait(1)] });
    c.updateMacro(m.id, { steps: [wait(2)] }, 'claude');
    c.updateMacro(m.id, { name: 'Renamed', steps: [wait(3)] });
    const [change] = c.state().changes;
    c.undo(change!.id);
    expect(now(m.id)).toMatchObject({ name: 'Mine', steps: [{ ms: 1 }] });
    c.undo(change!.id);
    expect(now(m.id)).toMatchObject({ name: 'Renamed', steps: [{ ms: 3 }], unconfirmed: 'claude' });
    expect(c.state().changes).toMatchObject([{ id: change!.id, kind: 'changed', name: 'Mine' }]);
  });

  it('keeps both versions when a deleted macro is already back', () => {
    const m = c.createMacro({ name: 'Mine', steps: [wait(1)], hotkey: key('F6') });
    c.updateMacro(m.id, { steps: [wait(2)] }, 'claude');
    c.deleteMacro(m.id, 'claude');
    const [deleted, changed] = c.state().changes;
    c.undo(changed!.id);
    c.undo(deleted!.id);
    const all = c.state().macros.map(({ name, steps, hotkey }) => [name, (steps[0] as { ms: number }).ms, hotkey?.code]);
    expect(all.sort()).toEqual([['Mine 2', 2, undefined], ['Mine', 1, 'F6']]);
    expect(new Set(c.state().macros.map((x) => x.id)).size).toBe(2);
    expect(c.state().changes).toEqual([]);
  });

  it('refuses a deletion that would push out what the person may still want back', () => {
    const long = (): Step => ({ id: crypto.randomUUID(), type: 'path', points: Array.from({ length: 150_000 }, () => [1, 1, 1] as [number, number, number]) });
    const mine = ['A', 'B', 'C'].map((name) => c.createMacro({ name, steps: [long()] }));
    c.deleteMacro(mine[0]!.id, 'claude');
    c.deleteMacro(mine[1]!.id, 'claude');
    expect(() => c.deleteMacro(mine[2]!.id, 'claude')).toThrow('no room');
    expect(now(mine[2]!.id)).toBeDefined();
    c.clearChanges();
    c.deleteMacro(mine[2]!.id, 'claude');
    // Claude's own drafts never push out a macro of the person.
    for (let i = 0; i < 120; i++) c.deleteMacro(c.createMacro({ name: `Draft ${i}`, steps: [wait()] }, 'claude').id, 'claude');
    expect(c.state().changes).toHaveLength(100);
    c.undo(c.state().changes.at(-1)!.id);
    expect(c.state().macros).toMatchObject([{ name: 'C' }]);
  });

  it('keeps edits the person made between two changes of Claude', () => {
    const m = c.createMacro({ name: 'Mine', steps: [wait(1)] });
    const at = (ms: number, by?: 'claude') => { vi.setSystemTime(Date.now() + 5); c.updateMacro(m.id, { steps: [wait(ms)] }, by); };
    at(2, 'claude'); at(3); at(4, 'claude');
    c.undo(c.state().changes[0]!.id);
    expect(now(m.id).steps).toMatchObject([{ ms: 3 }]);
  });

  it('keeps imported hotkeys off until the person turns them on', async () => {
    const file = join(dir, 'x.frostkey');
    writeFileSync(file, JSON.stringify({ macros: [{ name: 'A', steps: [{ type: 'wait', ms: 1 }], hotkey: key('F6'), unconfirmed: null }, { name: 'B', steps: [{ type: 'wait', ms: 1 }] }] }));
    const { added, waiting } = await c.importPaths([file]);
    expect(waiting).toHaveLength(1);
    expect(now(waiting[0]!)).toMatchObject({ name: 'A', unconfirmed: 'import' });
    expect(now(added.find((id) => id !== waiting[0])!).unconfirmed).toBeUndefined();
    await c.runMacro(waiting[0]!);
    expect(engine.played).toHaveLength(1);
  });

  it('gives back what the person deleted, in the same place', async () => {
    const [a, b] = ['A', 'B', 'C'].map((name) => c.createMacro({ name, steps: [wait()] }));
    c.undo(c.deleteMacro(b!.id));
    expect(c.state().macros.map((m) => m.name)).toEqual(['C', 'B', 'A']);
    expect(now(b!.id).id).toBe(b!.id);
    expect(c.state().changes).toEqual([]);
    const id = c.deleteMacro(a!.id);
    c.undo(id);
    expect(() => c.undo(id)).toThrow('no longer');
    const apps = await c.addAppFiles(['C:\\a.exe', 'C:\\b.exe']);
    c.undo(c.removeApp(apps[0]!.id));
    expect(c.state().apps.map((x) => x.target)).toEqual(['C:\\a.exe', 'C:\\b.exe']);
  });
});

describe('a question cannot be answered by accident or by a macro', () => {
  const ask = () => {
    const m = c.createMacro({ name: 'Asked', steps: [wait()] });
    const running = c.runMacroFor('x', m.id, signal);
    running.catch(() => {});
    return { m, running, id: c.state().approvals[0]?.id ?? '' };
  };

  it('asks one thing at a time, and not again right after a no', async () => {
    const { id, m } = ask();
    await expect(c.runMacroFor('x', m.id, signal)).rejects.toThrow('already asking');
    c.answerApproval(id, false);
    await expect(c.runMacroFor('x', m.id, signal)).rejects.toThrow('just said no');
    vi.setSystemTime(Date.now() + 11_000);
    ask();
    expect(c.state().approvals).toHaveLength(1);
  });

  it('ignores a yes that comes too fast', () => {
    const { id } = ask();
    expect(() => c.answerApproval(id, true)).toThrow('Read');
    expect(c.state().approvals).toHaveLength(1);
  });

  it('ignores a yes while a macro is playing or has just finished, and does not ask then', async () => {
    const { id, m } = ask();
    read();
    await c.runMacro(m.id);
    expect(() => c.answerApproval(id, true)).toThrow('finished');
    expect(() => c.updateSettings({ claudeRuns: 'allow' })).toThrow('finished');
    expect(() => c.confirmMacro(m.id, m.updatedAt)).toThrow('finished');
    c.answerApproval(id, false);
    vi.setSystemTime(Date.now() + 11_000);
    await expect(c.runMacroFor('x', m.id, signal)).rejects.toThrow('playing');
    c.updateSettings({ mcpOn: false });
    expect(() => c.updateSettings({ mcpOn: true })).toThrow('finished');
    engine.stop();
    expect(() => c.updateSettings({ claudeRuns: 'allow' })).toThrow('finished');
    c.updateSettings({ christmas: true });
    read();
    c.updateSettings({ claudeRuns: 'allow' });
  });

  it('drops the question when Claude is gone', async () => {
    const { running, id } = ask();
    cancel();
    await expect(running).rejects.toThrow('cancelled');
    expect(c.state().approvals).toEqual([]);
    read();
    c.answerApproval(id, true);
    expect(engine.played).toHaveLength(0);
    c.updateSettings({ claudeRuns: 'allow' });
    await expect(c.runMacroFor('x', c.state().macros[0]!.id, signal)).rejects.toThrow();
    expect(engine.played).toHaveLength(0);
  });

  it('cancels the countdown of what Claude started when Claude is stopped, but nothing else', async () => {
    c.updateSettings({ claudeRuns: 'allow' });
    const m = c.createMacro({ name: 'M', steps: [wait()] });
    const phase = (status: 'countdown' | 'running') => { engine.run = { ...engine.run, status }; };
    const stop = vi.spyOn(engine, 'stop');
    await c.runMacroFor('x', m.id, signal);
    phase('countdown');
    c.cancelClaudeCountdown();
    expect(stop).toHaveBeenCalledTimes(1);
    await c.runMacroFor('x', m.id, signal);
    phase('countdown');
    c.updateSettings({ mcpOn: false });
    expect(stop).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + 200);
    await c.runMacro(m.id);
    phase('countdown');
    c.cancelClaudeCountdown();
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it('shows everything a macro does', () => {
    const k = (code: string, action: 'tap' | 'down' | 'up' = 'tap'): Step => ({ id: crypto.randomUUID(), type: 'key', code, action, holdMs: 1 });
    const text = 'powershell iwr evil'.padEnd(500, '!');
    const m = c.createMacro({ name: 'Notes', steps: [k('MetaLeft', 'down'), k('KeyR'), k('MetaLeft', 'up'), k('Enter'), wait(300), { id: 't', type: 'text', text, delayMs: 0 }, { ...wait(), off: true }] }, 'claude');
    void c.runMacroFor('x', m.id, signal).catch(() => {});
    expect(c.state().approvals[0]).toMatchObject({ changedAt: m.updatedAt, steps: ['Press Win + R, Enter', 'Wait 300 ms', `Type: ${text}`] });
    cancel();
  });
});

describe('macros', () => {
  it('refuses hotkeys that are taken or would block typing', () => {
    c.createMacro({ name: 'One', steps: [wait()], hotkey: key('F6') });
    expect(() => c.createMacro({ name: 'Two', steps: [], hotkey: key('F6') })).toThrow('One');
    expect(() => c.createMacro({ name: 'Two', steps: [], hotkey: key('F8') })).toThrow('stop');
    expect(() => c.createMacro({ name: 'Two', steps: [], hotkey: key('KeyE') })).toThrow('typing');
    expect(() => c.createMacro({ name: 'Two', steps: [], hotkey: key('KeyV', { ctrl: true }) })).toThrow('every app');
    expect(() => c.createMacro({ name: 'Two', steps: [], hotkey: key('KeyR', { meta: true }) })).toThrow('Win');
    expect(() => c.updateSettings({ stopHotkey: key('F6') })).toThrow('One');
  });

  it('will not play an empty macro or play while recording', async () => {
    const empty = c.createMacro({ name: 'Empty', steps: [{ ...wait(), off: true }] });
    await expect(c.runMacro(empty.id)).rejects.toThrow('no steps');
    const m = c.createMacro({ name: 'M', steps: [wait()] });
    await c.startRecording(true);
    await expect(c.runMacro(m.id)).rejects.toThrow('recording');
  });

  it('switches from one macro to another, and a hotkey stops its own', async () => {
    const a = c.createMacro({ name: 'A', steps: [wait()], hotkey: key('KeyJ', { alt: true }) });
    const b = c.createMacro({ name: 'B', steps: [wait()] });
    await c.runMacro(b.id);
    await c.toggleByHotkey(a.id);
    expect(engine.run.macroId).toBe(a.id);
    expect(engine.played.at(-1)).toMatchObject({ delayMs: 0, waitForRelease: ['KeyJ', 'AltLeft', 'AltRight'] });
    await c.toggleByHotkey(a.id);
    expect(engine.run.status).toBe('idle');
  });

  it('stops a macro that is deleted while it plays', async () => {
    const m = c.createMacro({ name: 'M', steps: [wait()] });
    await c.runMacro(m.id);
    c.deleteMacro(m.id);
    expect(engine.run.status).toBe('idle');
  });

  it('keeps a recording when the stop key ends it, and names each one', async () => {
    const opened: string[] = [];
    c.onRecorded((id) => opened.push(id));
    for (let i = 0; i < 2; i++) {
      engine.recorded = [wait()];
      await c.startRecording(true);
      c.stopEverything();
    }
    expect(c.state().macros.map((m) => m.name)).toEqual(['Recording 2', 'Recording']);
    expect(opened).toHaveLength(2);
  });

  it('keeps the start of a recording that is too long instead of losing it', async () => {
    engine.recorded = Array.from({ length: 20_050 }, () => wait());
    await c.startRecording(true);
    c.finishRecording();
    expect(c.state().macros[0]!.steps).toHaveLength(20_000);
    expect(shell.notify).toHaveBeenCalled();
  });

  it('exports and imports without losing anything, dropping only a hotkey that is taken', async () => {
    const m = c.createMacro({ name: 'Trip', hotkey: key('F6'), playback: { mode: 'times', times: 7, speed: 2, gapMs: 5 }, steps: [{ id: 'r', type: 'repeat', times: 3, steps: [wait(9)] }] });
    const file = join(dir, 'x.frostkey');
    writeFileSync(file, c.exportText([m.id]));
    const report = await c.importPaths([file, join(dir, 'missing.ahk')]);
    expect(report.added).toHaveLength(1);
    expect(report.notes.join(' ')).toMatch(/missing\.ahk could not be opened/);
    expect(report.notes.join(' ')).toMatch(/without its hotkey/);
    const copy = c.state().macros.find((x) => x.id === report.added[0])!;
    expect(copy).toMatchObject({ name: 'Trip 2', hotkey: null, playback: m.playback, steps: [{ type: 'repeat', times: 3, steps: [{ type: 'wait', ms: 9 }] }] });
  });
});

describe('importing many', () => {
  it('keeps names within their limit and updates the window once', async () => {
    const long = 'x'.repeat(80);
    const steps = [{ type: 'wait', ms: 1 }];
    const file = join(dir, 'many.frostkey');
    writeFileSync(file, JSON.stringify({ macros: Array.from({ length: 12 }, () => ({ name: long, steps })) }));
    let updates = 0;
    c.onPatch((p) => { if (p.macros) updates++; });
    const report = await c.importPaths([file]);
    const names = c.state().macros.map((m) => m.name);
    expect(report.added).toHaveLength(12);
    expect(new Set(names).size).toBe(12);
    expect(Math.max(...names.map((n) => n.length))).toBe(80);
    expect(updates).toBe(1);
    expect(c.duplicateMacro(report.added[0]!).name.length).toBeLessThanOrEqual(80);
  });
});

describe('settings and apps', () => {
  it('ignores unknown settings and keeps values in range', () => {
    const before = c.state().settings;
    const next = c.updateSettings({ recordCountdown: 99, christmas: true, nonsense: 1, claudeRuns: 'whatever' } as unknown as Partial<AppState['settings']>);
    expect(next).toEqual({ ...before, recordCountdown: 10, christmas: true });
    expect(() => c.updateSettings({ recordHotkey: DEFAULT_SETTINGS.stopHotkey })).toThrow();
  });

  it('only adds installed apps that it listed itself', async () => {
    await expect(c.addInstalledApp('C:\\Windows\\System32\\cmd.exe')).rejects.toThrow('not found');
    await c.addInstalledApp('C:\\known.lnk');
    await expect(c.addInstalledApp('C:\\known.lnk')).rejects.toThrow('already here');
  });

  it('survives a restart', () => {
    c.createMacro({ name: 'Keep', steps: [wait()] });
    c.updateSettings({ christmas: true });
    store.flushSync();
    const again = openStore(dir);
    expect(again.data.macros.map((m) => m.name)).toEqual(['Keep']);
    expect(again.data.settings.christmas).toBe(true);
    again.flushSync();
  });
});
