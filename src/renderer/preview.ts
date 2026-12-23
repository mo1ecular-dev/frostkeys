import { DEFAULT_PLAYBACK, DEFAULT_SETTINGS, durationOf, newId } from '../shared/macro';
import { flatten, freshIds, outline } from '../shared/steps';
import type { AppItem, AppState, ClaudeChange, FrostkeyApi, Macro, MacroDraft, Result, Step } from '../shared/types';

/**
 * Stands in for the desktop app when the interface is opened in a browser. Edits are real but
 * live only in this page. Playing a macro moves through its steps without touching the computer.
 */
type Loose = Step extends infer S ? (S extends { id: string } ? Omit<S, 'id'> : never) : never;
const step = (s: Loose): Step => ({ ...s, id: newId() }) as Step;
const tap = (code: string, holdMs = 40) => step({ type: 'key', code, action: 'tap', holdMs });
const wait = (ms: number) => step({ type: 'wait', ms });
const plain = (code: string) => ({ code, ctrl: false, alt: false, shift: false, meta: false });

function macro(draft: MacroDraft): Macro {
  const now = Date.now();
  return { id: newId(), hotkey: null, playback: DEFAULT_PLAYBACK, createdAt: now, updatedAt: now, lastRunAt: null, runCount: 0, ...draft };
}
const appItem = (name: string, target: string): AppItem => ({
  id: newId(), name, kind: 'url', target, args: '', icon: null, addedAt: Date.now(), launchCount: 0, lastLaunchedAt: null,
});

export function createPreview(): FrostkeyApi {
  const apps = [appItem('Roblox', 'https://www.roblox.com'), appItem('Discord', 'https://discord.com/app'), appItem('Spotify', 'https://open.spotify.com'), appItem('YouTube', 'https://www.youtube.com')];
  let state: AppState = {
    version: '1.0.0', platform: 'win32', apps,
    macros: [
      macro({
        name: 'Auto fisher', hotkey: plain('F6'), playback: { mode: 'until-stopped', times: 5, speed: 1, gapMs: 500 },
        steps: [
          step({ type: 'click', button: 'left', action: 'click', at: { x: 960, y: 540 }, holdMs: 40 }), wait(1800),
          step({ type: 'repeat', times: 6, steps: [step({ type: 'click', button: 'left', action: 'click', at: null, holdMs: 30 }), wait(120)] }),
          tap('KeyE', 200), wait(800),
        ],
      }),
      macro({ name: 'Daily login', hotkey: { ...plain('KeyL'), ctrl: true, alt: true }, steps: [step({ type: 'launch', appId: apps[0]!.id }), wait(6000), tap('Tab'), step({ type: 'text', text: 'Good morning!', delayMs: 20 }), tap('Enter')] }),
      macro({ name: 'Jump and sprint', hotkey: { ...plain('KeyJ'), alt: true }, playback: { mode: 'times', times: 20, speed: 1.25, gapMs: 0 }, steps: [step({ type: 'key', code: 'KeyW', action: 'down', holdMs: 0 }), wait(900), tap('Space', 60), wait(700), step({ type: 'key', code: 'KeyW', action: 'up', holdMs: 0 })] }),
      macro({ name: 'Look around', steps: [step({ type: 'move', mode: 'relative', x: 600, y: 0, durationMs: 800 }), wait(300), step({ type: 'move', mode: 'relative', x: -600, y: 0, durationMs: 800 }), step({ type: 'scroll', dx: 0, dy: 3 })] }),
    ],
    settings: DEFAULT_SETTINGS,
    run: { status: 'idle', macroId: null, macroName: null, round: 0, rounds: null, stepId: null, progress: 0, startsAt: null },
    record: { status: 'idle', startsAt: null, startedAt: null, events: 0 },
    mcp: { status: 'on', error: null, clients: [] },
    activity: [], approvals: [], changes: [], picking: false,
    assistant: { claudeCode: 'found', busy: false, messages: [] },
    hotkeyConflicts: [],
  };
  const idleRun = state.run;
  const idleRecord = state.record;
  const patches = new Set<(p: Partial<AppState>) => void>();
  const recorded = new Set<(id: string) => void>();
  const set = (patch: Partial<AppState>) => { state = { ...state, ...patch }; patches.forEach((l) => l(patch)); };
  const ok = <T,>(value: T): Result<T> => ({ ok: true, value });
  const done: Result = { ok: true, value: undefined };
  const onlyInApp = { ok: false, error: 'This works in the Windows app. You are looking at the preview.' } as const;
  let pendingRun: string | null = null;
  const undos = new Map<string, () => void>();
  /** The other version of each macro that Claude changed. */
  const swaps = new Map<string, Macro>();
  /** Puts an item back where it was. */
  const back = <T,>(list: T[], at: number, item: T) => [...list.slice(0, at), item, ...list.slice(at)];
  const remember = (undo: () => void) => { const id = newId(); undos.set(id, undo); return id; };
  let ticker: ReturnType<typeof setInterval> | undefined;

  const add = (draft: MacroDraft) => { const m = macro(draft); set({ macros: [m, ...state.macros] }); return m; };
  const find = (id: string) => state.macros.find((m) => m.id === id);
  const stop = () => { clearInterval(ticker); set({ run: idleRun, record: idleRecord }); };

  function play(m: Macro): void {
    clearInterval(ticker);
    const startsAt = Date.now() + state.settings.playCountdown * 1000;
    const steps = flatten(m.steps).filter((f) => !f.step.off);
    const length = Math.max(900, (durationOf(m.steps) + m.playback.gapMs) / m.playback.speed);
    const rounds = m.playback.mode === 'once' ? 1 : m.playback.mode === 'times' ? m.playback.times : null;
    const base = { macroId: m.id, macroName: m.name, rounds };
    set({ run: { ...idleRun, ...base, status: 'countdown', startsAt } });
    ticker = setInterval(() => {
      const t = Date.now() - startsAt;
      if (t < 0) return;
      const round = Math.floor(t / length) + 1;
      if (rounds && round > rounds) return stop();
      const progress = (t % length) / length;
      set({ run: { ...base, status: 'running', round, progress, startsAt: null, stepId: steps[Math.floor(progress * steps.length)]?.step.id ?? null } });
    }, 80);
  }

  return {
    getState: async () => state,
    onPatch: (l) => { patches.add(l); return () => patches.delete(l); },
    createMacro: async (d) => ok(add(d)),
    updateMacro: async (id, patch) => {
      const before = find(id)!;
      const next = { ...before, ...patch, updatedAt: Math.max(Date.now(), before.updatedAt + 1) };
      if (patch.hotkey) delete next.unconfirmed;
      set({ macros: state.macros.map((m) => (m.id === id ? next : m)) });
      return ok(next);
    },
    deleteMacro: async (id) => {
      const at = state.macros.findIndex((m) => m.id === id);
      const gone = state.macros[at]!;
      set({ macros: state.macros.filter((m) => m.id !== id) });
      return ok(remember(() => set({ macros: back(state.macros, at, gone) })));
    },
    undo: async (id) => {
      const other = swaps.get(id);
      if (other) {
        swaps.set(id, find(other.id)!);
        set({
          macros: state.macros.map((m) => (m.id === other.id ? { ...other, updatedAt: Math.max(Date.now(), m.updatedAt + 1) } : m)),
          changes: state.changes.map((c) => (c.id === id ? { ...c, kind: c.kind === 'undone' ? 'changed' : 'undone' } : c)),
        });
      }
      undos.get(id)?.();
      undos.delete(id);
      return done;
    },
    clearChanges: async () => { swaps.clear(); set({ changes: [] }); return done; },
    confirmMacro: async (id, updatedAt) => {
      if (find(id)?.updatedAt !== updatedAt) return { ok: false, error: 'This macro just changed. Look at it again.' };
      set({ macros: state.macros.map((m) => { if (m.id !== id) return m; const { unconfirmed: _, ...rest } = m; return rest; }) });
      return done;
    },
    duplicateMacro: async (id) => { const m = find(id)!; return ok(add({ name: `${m.name} copy`, steps: freshIds(m.steps), playback: m.playback })); },
    importMacros: async () => onlyInApp, importDropped: async () => onlyInApp, exportMacros: async () => onlyInApp,
    runMacro: async (id) => { play(find(id)!); return done; },
    stop: async () => { stop(); return done; },
    startRecording: async () => {
      clearInterval(ticker);
      const startsAt = Date.now() + state.settings.recordCountdown * 1000;
      set({ record: { ...idleRecord, status: 'countdown', startsAt } });
      ticker = setInterval(() => {
        if (Date.now() >= startsAt) set({ record: { status: 'recording', startsAt: null, startedAt: startsAt, events: state.record.events + 1 } });
      }, 200);
      return done;
    },
    finishRecording: async () => {
      const counted = state.record.status === 'countdown';
      stop();
      if (counted) return ok(null);
      const m = add({ name: 'Recording 1', steps: [step({ type: 'path', points: [[0, 400, 300], [90, 620, 380], [120, 860, 520]] }), step({ type: 'click', button: 'left', action: 'click', at: { x: 860, y: 520 }, holdMs: 82 }), wait(640), tap('KeyH', 74), wait(110), tap('KeyI', 80)] });
      recorded.forEach((l) => l(m.id));
      return ok(m);
    },
    cancelRecording: async () => { stop(); return done; },
    onRecorded: (l) => { recorded.add(l); return () => recorded.delete(l); },
    onImported: () => () => undefined, onNotice: () => () => undefined,
    pickPoint: async () => onlyInApp,
    setCapturing: async () => done,
    addAppFromFile: async () => onlyInApp, addDroppedApps: async () => onlyInApp,
    addAppLink: async (name, url) => {
      if (!/^[a-z][a-z0-9+.-]*:|\./i.test(url)) return { ok: false, error: 'That does not look like a link.' };
      const target = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`;
      const made = appItem(name.trim() || target.replace(/^\w+:\/*(www\.)?/, ''), target);
      set({ apps: [...state.apps, made] });
      return ok(made);
    },
    addInstalledApp: async (target) => { const made = appItem(target, target); set({ apps: [...state.apps, made] }); return ok(made); },
    listInstalledApps: async () => ok(['Calculator', 'Discord', 'Google Chrome', 'Minecraft Launcher', 'Notepad', 'OBS Studio', 'Paint', 'Roblox Player', 'Spotify', 'Steam', 'Visual Studio Code'].map((name) => ({ name, target: name }))),
    updateApp: async (id, patch) => {
      const next = { ...state.apps.find((a) => a.id === id)!, ...patch };
      set({ apps: state.apps.map((a) => (a.id === id ? next : a)) });
      return ok(next);
    },
    removeApp: async (id) => {
      const at = state.apps.findIndex((a) => a.id === id);
      const gone = state.apps[at]!;
      set({ apps: state.apps.filter((a) => a.id !== id) });
      return ok(remember(() => set({ apps: back(state.apps, at, gone) })));
    },
    reorderApps: async (ids) => { set({ apps: ids.map((id) => state.apps.find((a) => a.id === id)!) }); return done; },
    launchApp: async () => onlyInApp,
    updateSettings: async (patch) => { const settings = { ...state.settings, ...patch }; set({ settings, ...(patch.mcpOn !== undefined && { mcp: { ...state.mcp, status: patch.mcpOn ? 'on' as const : 'off' as const } }) }); return ok(settings); },
    sendChat: async (text) => {
      const say = (messages: AppState['assistant']['messages'], busy: boolean) => set({ assistant: { ...state.assistant, busy, messages } });
      const mine = { id: newId(), role: 'user' as const, text, actions: [], streaming: false };
      const reply = { id: newId(), role: 'assistant' as const, text: '', actions: [], streaming: true };
      const before = [...state.assistant.messages, mine];
      say([...before, reply], true);
      // "Run <name>" shows how Claude asks first.
      const named = /\brun\b/i.test(text) ? state.macros.find((m) => text.toLowerCase().includes(m.name.toLowerCase())) : undefined;
      if (named) {
        pendingRun = named.id;
        say([...before, { ...reply, streaming: false, text: `I'd like to run ${named.name}.` }], false);
        set({ approvals: [{ id: newId(), at: Date.now(), client: 'claude-code', kind: 'run', name: named.name, detail: 'Plays once.', steps: outline(named.steps, state.apps), changedAt: named.unconfirmed === 'claude' ? named.updatedAt : null }] });
        return done;
      }
      // "Change <name>" shows what it looks like when Claude edits a macro.
      const changed = /\bchange\b/i.test(text) ? state.macros.find((m) => text.toLowerCase().includes(m.name.toLowerCase())) : undefined;
      if (changed) {
        const id = newId();
        swaps.set(id, changed);
        const entry: ClaudeChange = { id, at: Date.now(), kind: 'changed', name: changed.name };
        set({
          macros: state.macros.map((m) => (m.id === changed.id ? { ...m, steps: [...m.steps, wait(1000)], updatedAt: Math.max(Date.now(), m.updatedAt + 1), unconfirmed: 'claude' as const } : m)),
          changes: [entry, ...state.changes],
          activity: [{ id: newId(), at: Date.now(), client: 'claude-code', text: `Changed "${changed.name}"`, ok: true }, ...state.activity],
        });
        say([...before, { ...reply, streaming: false, actions: [`Changed "${changed.name}"`], text: `I added a one second wait to the end of ${changed.name}.` }], false);
        return done;
      }
      setTimeout(() => say([...before, { ...reply, streaming: false, text: 'This is the preview, so Claude is not connected here. In the Windows app I can make, change and run your macros.' }], false), 1400);
      return done;
    },
    stopChat: async () => { set({ assistant: { ...state.assistant, busy: false } }); return done; },
    clearChat: async () => { set({ assistant: { ...state.assistant, messages: [], busy: false } }); return done; },
    answerApproval: async (id, allow) => {
      set({ approvals: state.approvals.filter((a) => a.id !== id) });
      const m = allow && pendingRun ? find(pendingRun) : undefined;
      if (m) play(m);
      return done;
    },
    getConnectInfo: async () => ok({ claudeCodeCommand: 'claude mcp add --transport http frostkey http://127.0.0.1:4817/mcp', configJson: '{\n  "mcpServers": {\n    "frostkey": { "url": "http://127.0.0.1:4817/mcp" }\n  }\n}' }),
    connectClaudeDesktop: async () => onlyInApp, connectClaudeCode: async () => onlyInApp,
    onClosing: () => () => undefined,
    window: { minimize: () => undefined, toggleMaximize: () => undefined, close: () => undefined },
    openExternal: async (url) => { window.open(url, '_blank', 'noopener'); return done; },
  };
}
