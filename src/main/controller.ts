import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import type { z } from 'zod';
import { hotkeyProblem, needsLook, newId, sameHotkey, DEFAULT_PLAYBACK } from '../shared/macro';
import { flatten, outline } from '../shared/steps';
import { lookOf } from '../shared/text';
import { explain, hotkeySchema, LIMITS, macroDraftSchema, macroPatchSchema } from '../shared/schema';
import type {
  AppItem, AppState, ApprovalRequest, ClaudeChange, Hotkey, ImportReport, InstalledApp, Macro, MacroDraft, MacroPatch, Settings,
} from '../shared/types';
import type { createApps } from './apps';
import type { Assistant } from './assistant';
import type { Control } from './control';
import type { Engine, Region } from './engine';
import { exportMacros, importFile } from './importers';
import type { McpService } from './mcp/server';
import type { PastMacro, Store } from './store';

const APPROVAL_TIMEOUT_MS = 45_000;
/** A question must be on screen this long before a yes counts, so a double click cannot answer the next one. */
const READ_FIRST_MS = 500;
/** Clicks and keys of a macro may still arrive just after it ended. */
const SETTLE_MS = 500;
/** Enough when nothing is agreed to. Someone who stops a macro may want to play it again at once. */
const SETTLE_PLAY_MS = 150;
/** How long Claude has to wait before it asks again, by how the last question ended. */
const PAUSE_MS = { yes: 0, no: 10_000, timeout: 10_000, gone: 3_000 };
/** Questions nobody answers must not turn into a stream of notifications. */
const ATTENTION_MS = 30_000;
/** Changes Claude makes in one go are taken back in one go. */
const SAME_CHANGE_MS = 2 * 60_000;
const PAST_MACROS = 100;
const PAST_STEPS = 400_000;
/** Claude may not push an earlier version out of the list while it is younger than this. */
const PAST_SAFE_MS = 7 * 24 * 3_600_000;
const DELETED = 20;
const MAX_IMPORT_BYTES = 20 * 1024 * 1024;

export type OwnWindow = 'main' | 'overlay';

/** The parts of the desktop the controller needs. Kept small so tests can fake it. */
export interface Shell {
  /** Gets Frostkey out of the way so the previous window has focus again. */
  hideForMacro(): void;
  /** Brings the main window back. */
  reveal(): void;
  /** Tells the person something: inside the window when they are looking at it, else through the system. */
  notify(title: string, body: string): void;
  /** Lets the person know a question is waiting, without stealing focus. */
  requestAttention(title: string, body: string): void;
  /** Where one of Frostkey's windows is on screen, if it is. */
  regionOf(which: OwnWindow): Region | undefined;
  settingsChanged(settings: Settings, before: Settings): void;
}

type Patch = Partial<AppState>;

export class Controller implements Control {
  private readonly listeners = new Set<(patch: Patch) => void>();
  private readonly recordedListeners = new Set<(macroId: string) => void>();
  private readonly approvals = new Map<string, { request: ApprovalRequest; settle: (allow: boolean) => void }>();
  private readonly removedApps = new Map<string, { app: AppItem; index: number }>();
  private readonly deleted = new Map<string, PastMacro>();
  /** updatedAt of each macro as Claude last left it. */
  private readonly byClaude = new Map<string, number>();
  /** Macros Claude made that the person has not touched yet. */
  private readonly ownOfClaude = new Set<string>();
  private conflicts: string[] = [];
  private picking: AbortController | null = null;
  private playedUntil = 0;
  private runByClaude = false;
  private lastAnswer: keyof typeof PAUSE_MS = 'yes';
  private quietUntil = 0;
  private attentionAt = 0;
  private mcp!: McpService;
  private assistant!: Assistant;

  constructor(
    private readonly info: Pick<AppState, 'version' | 'platform'>,
    private readonly store: Store,
    private readonly engine: Engine,
    private readonly apps: ReturnType<typeof createApps>,
    private readonly shell: Shell,
  ) {
    let playing = false;
    engine.onChange(() => {
      if (playing && engine.run.status === 'idle') this.playedUntil = Date.now();
      playing = engine.run.status !== 'idle';
      this.emit({ run: engine.run, record: engine.record });
    });
  }

  /** The MCP server and assistant need the controller first, so they are attached afterwards. */
  attach(mcp: McpService, assistant: Assistant): void {
    this.mcp = mcp;
    this.assistant = assistant;
    mcp.onChange(() => this.emit({ mcp: mcp.state, activity: mcp.activity }));
    assistant.onChange(() => this.emit({ assistant: assistant.state }));
  }

  state(): AppState {
    const { macros, apps, settings } = this.store.data;
    return {
      ...this.info,
      macros, apps, settings,
      run: this.engine.run,
      record: this.engine.record,
      mcp: this.mcp.state,
      activity: this.mcp.activity,
      approvals: this.pendingApprovals(),
      changes: this.changes(),
      assistant: this.assistant.state,
      picking: this.picking !== null,
      hotkeyConflicts: this.conflicts,
    };
  }

  onPatch(listener: (patch: Patch) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  onRecorded(listener: (macroId: string) => void): () => void {
    this.recordedListeners.add(listener);
    return () => this.recordedListeners.delete(listener);
  }
  private emit(patch: Patch): void {
    for (const l of this.listeners) l(patch);
  }

  // Macros

  private macro(id: string): Macro {
    const found = this.store.data.macros.find((m) => m.id === id);
    if (!found) throw new Error('That macro no longer exists.');
    return found;
  }
  private setMacros(macros: Macro[]): void {
    this.store.update((d) => ({ ...d, macros }));
    this.emit({ macros });
  }
  private checkHotkey(hotkey: Hotkey | null | undefined, selfId?: string): void {
    if (!hotkey) return;
    const problem = hotkeyProblem(hotkey, this.store.data.macros, this.store.data.settings, selfId);
    if (problem) throw new Error(problem);
  }

  /** Whether something Claude puts in a macro has to wait for the person. */
  private get claudeAsks(): boolean {
    return this.store.data.settings.claudeRuns === 'ask';
  }

  createMacro(draft: MacroDraft, by?: 'claude'): Macro {
    const macro = newMacro(draft, by);
    // Two macros with one name would make it unclear which of them Claude wants to run.
    if (by === 'claude') macro.name = this.freeName(macro.name);
    this.checkHotkey(macro.hotkey);
    if (by === 'claude') this.ownOfClaude.add(macro.id);
    this.setMacros([macro, ...this.store.data.macros]);
    return macro;
  }

  updateMacro(id: string, patch: MacroPatch, by?: 'claude'): Macro {
    const current = this.macro(id);
    const input = parse(macroPatchSchema, patch);
    this.checkHotkey(input.hotkey, id);
    // Keys that were not sent come back as undefined and must not clear the saved value.
    const set = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) as MacroPatch;
    const next: Macro = { ...current, ...set, updatedAt: after(current) };
    if (by === 'claude') {
      const others = this.store.data.macros.filter((m) => m.id !== id);
      next.name = this.freeName(next.name, others);
      if (set.steps || set.playback || set.hotkey) next.unconfirmed = 'claude';
      this.remember('changed', current);
      this.byClaude.set(id, next.updatedAt);
    } else {
      if (next.unconfirmed && set.hotkey && !sameHotkey(set.hotkey, current.hotkey)) {
        // Choosing a hotkey while looking at the steps says yes to them.
        this.onlyThePerson();
        delete next.unconfirmed;
      }
      this.ownOfClaude.delete(id);
    }
    this.setMacros(this.store.data.macros.map((m) => (m.id === id ? next : m)));
    return next;
  }

  /** The person agrees to what Claude or a file put in the macro. updatedAt is the version they saw. */
  confirmMacro(id: string, updatedAt: number): void {
    this.onlyThePerson();
    const macro = this.macro(id);
    if (macro.updatedAt !== updatedAt) throw new Error('This macro just changed. Look at it again.');
    const { unconfirmed: _, ...rest } = macro;
    this.ownOfClaude.delete(id);
    this.setMacros(this.store.data.macros.map((m) => (m.id === id ? rest : m)));
  }

  /** A running macro presses keys and clicks too. It must never agree to anything in the person's name. */
  onlyThePerson(settle = SETTLE_MS): void {
    if (this.engine.run.status !== 'idle' || Date.now() - this.playedUntil < settle) {
      throw new Error('Wait until the macro has finished, then try again.');
    }
  }

  deleteMacro(id: string, by?: 'claude'): string {
    const macro = this.macro(id);
    if (this.engine.run.macroId === id) this.engine.stop();
    const index = this.store.data.macros.indexOf(macro);
    let undo: string;
    if (by === 'claude') undo = this.remember('deleted', macro);
    else {
      undo = newId();
      keepLatest(this.deleted, undo, { id: undo, at: Date.now(), kind: 'deleted', name: macro.name, index, macro });
    }
    this.setMacros(this.store.data.macros.filter((m) => m.id !== id));
    return undo;
  }

  /** Keeps the version from before Claude touched it. Saved, because the person may only notice tomorrow. */
  private remember(kind: 'changed' | 'deleted', macro: Macro): string {
    const { macros, past } = this.store.data;
    const now = Date.now();
    const same = kind === 'changed' ? past.find((p) => p.kind === kind && p.macro.id === macro.id && now - p.at < SAME_CHANGE_MS) : undefined;
    // Only while nobody else changed the macro in between, else their work would be lost by taking this back.
    if (same && this.byClaude.get(macro.id) === macro.updatedAt) {
      this.setPast(past.map((p) => (p === same ? { ...p, at: now } : p)));
      return same.id;
    }
    const entry: PastMacro = {
      id: newId(), at: now, kind, name: macro.name, index: macros.findIndex((m) => m.id === macro.id), macro,
      ...(this.ownOfClaude.has(macro.id) && { own: true as const }),
    };
    // What only Claude ever worked on is the first to go when there is no room.
    let room = PAST_STEPS;
    const kept = new Set([entry, ...past.filter((p) => !p.own), ...past.filter((p) => p.own)]
      .slice(0, PAST_MACROS).filter((p, i) => (room -= size(p.macro)) >= 0 || i === 0));
    if (past.some((p) => !p.own && !kept.has(p) && now - p.at < PAST_SAFE_MS)) {
      throw new Error('Frostkey has no room to keep the earlier version, so the person could not undo this. Ask them to look at "Changed by Claude" on the Assistant page and clear the list, then try again.');
    }
    this.setPast([entry, ...past].filter((p) => kept.has(p)));
    return entry.id;
  }
  private setPast(past: PastMacro[]): void {
    this.store.update((d) => ({ ...d, past }));
    this.emit({ changes: this.changes() });
  }
  private changes(): ClaudeChange[] {
    return this.store.data.past.map(({ id, at, kind, name }) => ({ id, at, kind, name }));
  }
  clearChanges(): void {
    this.onlyThePerson();
    this.setPast([]);
  }

  /** Takes back a deletion, or something Claude changed. Nothing gets lost: a change trades places with the current version. */
  undo(changeId: string): void {
    const app = this.removedApps.get(changeId);
    if (app) {
      this.removedApps.delete(changeId);
      return this.setApps(insertAt(this.store.data.apps, app.index, app.app));
    }
    const past = this.deleted.get(changeId) ?? this.store.data.past.find((p) => p.id === changeId);
    if (!past) throw new Error('This can no longer be taken back.');
    const { macros, settings } = this.store.data;
    const current = macros.find((m) => m.id === past.macro.id);
    const replaces = past.kind === 'deleted' ? undefined : current;
    const others = macros.filter((m) => m !== replaces);
    // Deleted, but back already in another version. Then both are kept.
    const id = current && !replaces ? newId() : past.macro.id;
    if (replaces && this.engine.run.macroId === id) this.engine.stop();
    const taken = past.macro.hotkey && hotkeyProblem(past.macro.hotkey, others, settings, id);
    const back: Macro = {
      ...past.macro, id, name: this.freeName(past.macro.name, others), hotkey: taken ? null : past.macro.hotkey,
      updatedAt: replaces ? after(replaces) : Date.now(),
      ...(replaces && { runCount: replaces.runCount, lastRunAt: replaces.lastRunAt }),
    };
    this.setMacros(replaces ? macros.map((m) => (m === replaces ? back : m)) : insertAt(macros, past.index, back));
    if (!this.deleted.delete(changeId)) {
      const { past: list } = this.store.data;
      this.setPast(replaces
        ? list.map((p) => (p === past ? { ...p, kind: p.kind === 'undone' ? 'changed' : 'undone', name: replaces.name, macro: replaces } : p))
        : list.filter((p) => p !== past));
    }
    if (taken) this.shell.notify(`"${back.name}" is back`, `Its hotkey is off. ${taken}`);
  }

  duplicateMacro(id: string): Macro {
    const { name, steps, playback, unconfirmed } = this.macro(id);
    const copy = newMacro({ name: this.freeName(`${name.slice(0, LIMITS.name - 5)} copy`), steps, playback }, unconfirmed);
    this.setMacros(insertAt(this.store.data.macros, this.store.data.macros.findIndex((m) => m.id === id) + 1, copy));
    return copy;
  }

  private freeName(base: string, macros = this.store.data.macros): string {
    // Names that only look the same count too, so nobody mistakes one macro for another.
    const taken = new Set(macros.map((m) => lookOf(m.name)));
    let name = base;
    for (let n = 2; taken.has(lookOf(name)); n++) name = `${base.slice(0, LIMITS.name - 1 - String(n).length).trimEnd()} ${n}`;
    return name;
  }

  async importPaths(paths: string[]): Promise<ImportReport> {
    const files: { name: string; bytes: Uint8Array }[] = [];
    const notes: string[] = [];
    for (const path of paths.slice(0, 50)) {
      const name = basename(path);
      try {
        if ((await stat(path)).size > MAX_IMPORT_BYTES) notes.push(`${name} is too large to be a macro.`);
        else files.push({ name, bytes: await readFile(path) });
      } catch {
        notes.push(`${name} could not be opened.`);
      }
    }
    const report = this.importFiles(files);
    return { ...report, notes: [...notes, ...report.notes] };
  }

  private importFiles(files: { name: string; bytes: Uint8Array }[]): ImportReport {
    const report: ImportReport = { added: [], notes: [], waiting: [] };
    let macros = this.store.data.macros;
    for (const file of files) {
      const { drafts, notes } = importFile(file.name, file.bytes);
      report.notes.push(...notes.map((n) => (files.length > 1 ? `${file.name}: ${n}` : n)));
      for (const draft of drafts) {
        const problem = draft.hotkey && hotkeyProblem(draft.hotkey, macros, this.store.data.settings);
        if (problem) report.notes.push(`"${draft.name}" was added without its hotkey. ${problem}`);
        const hotkey = problem ? null : draft.hotkey ?? null;
        // A downloaded file must not be able to arm a hotkey on its own.
        const macro = newMacro({ ...draft, name: this.freeName(draft.name, macros), hotkey }, hotkey ? 'import' : undefined);
        if (macro.unconfirmed) report.waiting.push(macro.id);
        macros = [macro, ...macros];
        report.added.push(macro.id);
      }
    }
    if (report.added.length) this.setMacros(macros);
    return report;
  }

  exportText(ids: string[]): string {
    return exportMacros(ids.map((id) => this.macro(id)));
  }

  // Playing

  /** Claude going away also cancels what it was about to start. */
  cancelClaudeCountdown(): void {
    if (this.runByClaude && this.engine.run.status === 'countdown') this.engine.stop();
  }

  private async play(id: string, delayMs: number, { waitForRelease, byClaude = false }: { waitForRelease?: string[]; byClaude?: boolean } = {}): Promise<void> {
    const macro = this.macro(id);
    if (!macro.steps.some((s) => !s.off)) throw new Error(`"${macro.name}" has no steps to play yet.`);
    if (this.engine.record.status !== 'idle') throw new Error('Finish the recording first.');
    if (this.engine.run.status !== 'idle') await this.stopAndWait();
    this.runByClaude = byClaude;
    if (!byClaude || this.claudeAsks) this.ownOfClaude.delete(id);
    const done = this.engine.play(macro, { delayMs, waitForRelease });
    this.setMacros(this.store.data.macros.map((m) => (m.id === id ? { ...m, lastRunAt: Date.now(), runCount: m.runCount + 1 } : m)));
    void done.then(
      (outcome) => { if (outcome.reason === 'error') this.shell.notify(`"${macro.name}" stopped`, outcome.error ?? 'Something went wrong.'); },
      (e: unknown) => this.shell.notify(`"${macro.name}" could not start`, message(e)),
    );
  }

  private stopAndWait(): Promise<void> {
    return new Promise((resolve) => {
      const off = this.engine.onChange(() => {
        if (this.engine.run.status !== 'idle') return;
        off();
        resolve();
      });
      this.engine.stop();
    });
  }

  /** Started from a button inside the app, so the target window needs time to come back to the front. */
  async runMacro(id: string): Promise<void> {
    this.onlyThePerson(SETTLE_PLAY_MS);
    const macro = this.macro(id);
    if (macro.unconfirmed === 'claude' && needsLook(macro, this.store.data.settings)) throw new Error('Look at what Claude put in this macro first.');
    await this.playFromApp(id);
  }

  private async playFromApp(id: string, byClaude = false): Promise<void> {
    const delay = this.store.data.settings.playCountdown * 1000;
    await this.play(id, Math.max(delay, 300), { byClaude });
    this.shell.hideForMacro();
  }

  /** The same hotkey starts and stops a macro. */
  async toggleByHotkey(id: string): Promise<void> {
    if (this.picking) return;
    if (this.engine.run.macroId === id) return this.engine.stop();
    const { hotkey } = this.macro(id);
    await this.play(id, 0, { waitForRelease: hotkey ? heldKeys(hotkey) : undefined });
  }

  stopRun(): void {
    this.engine.stop();
  }

  // Requests from Claude

  async runMacroFor(client: string, id: string, signal: AbortSignal): Promise<void> {
    const macro = this.macro(id);
    const rounds = macro.playback.mode === 'once' ? 'Plays once.'
      : macro.playback.mode === 'times' ? `Plays ${macro.playback.times.toLocaleString()} times.` : 'Plays until you stop it.';
    await this.approve({
      client, kind: 'run', name: macro.name, detail: rounds,
      steps: outline(macro.steps, this.store.data.apps), changedAt: macro.unconfirmed === 'claude' ? macro.updatedAt : null,
    }, signal);
    // The yes was for the macro as it was when the question came up.
    const now = this.macro(id);
    if (now.steps !== macro.steps || now.playback !== macro.playback) throw new Error('The macro changed while Frostkey was asking for permission. Ask again.');
    await this.playFromApp(id, true);
  }

  async launchAppFor(client: string, id: string, signal: AbortSignal): Promise<AppItem> {
    const app = this.app(id);
    await this.approve({ client, kind: 'launch', name: app.name, detail: [app.target, app.args].filter(Boolean).join(' '), steps: [], changedAt: null }, signal);
    const now = this.app(id);
    if (now.target !== app.target || now.args !== app.args) throw new Error('The app changed while Frostkey was asking for permission. Ask again.');
    await this.launchApp(id);
    return this.app(id);
  }

  private pendingApprovals(): ApprovalRequest[] {
    return [...this.approvals.values()].map((a) => a.request);
  }

  private async approve(about: Omit<ApprovalRequest, 'id' | 'at'>, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (!this.claudeAsks) return;
    if (this.engine.run.status !== 'idle') throw new Error('A macro is playing. Ask again when it has finished, or stop it with stop_macro.');
    if (this.approvals.size) throw new Error('Frostkey is already asking the person something. Wait for that answer first.');
    if (Date.now() < this.quietUntil) {
      throw new Error(this.lastAnswer === 'no' ? 'The person just said no. Only ask again if they tell you to.' : 'Frostkey asked a moment ago and nobody answered. Wait a little before you ask again.');
    }
    const request: ApprovalRequest = { ...about, id: newId(), at: Date.now() };
    const answer = await new Promise<keyof typeof PAUSE_MS>((resolve) => {
      const finish = (a: keyof typeof PAUSE_MS) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', gone);
        this.quietUntil = Date.now() + PAUSE_MS[a];
        this.lastAnswer = a;
        this.approvals.delete(request.id);
        this.emit({ approvals: this.pendingApprovals() });
        resolve(a);
      };
      const gone = () => finish('gone');
      const timer = setTimeout(() => finish('timeout'), APPROVAL_TIMEOUT_MS);
      signal.addEventListener('abort', gone);
      this.approvals.set(request.id, { request, settle: (allow) => finish(allow ? 'yes' : 'no') });
      this.emit({ approvals: this.pendingApprovals() });
      const ignored = this.lastAnswer === 'timeout' || this.lastAnswer === 'gone';
      if (ignored && Date.now() - this.attentionAt < ATTENTION_MS) return;
      this.attentionAt = Date.now();
      this.shell.requestAttention('Claude needs your OK', about.kind === 'run' ? `It wants to run your macro ${about.name}.` : `It wants to open ${about.name}.`);
    });
    if (answer === 'no') throw new Error('The person said no in Frostkey.');
    if (answer === 'timeout') throw new Error('Nobody answered the question in Frostkey in time. Ask them to approve it there, then try again.');
    if (answer === 'gone') throw new Error('The request was cancelled.');
  }

  answerApproval(id: string, allow: boolean): void {
    const approval = this.approvals.get(id);
    if (!approval) return;
    if (allow) {
      this.onlyThePerson();
      if (Date.now() - approval.request.at < READ_FIRST_MS) throw new Error('Read the question first.');
    }
    approval.settle(allow);
  }

  // Recording

  async startRecording(immediately: boolean): Promise<void> {
    if (this.picking) throw new Error('Pick a spot first, or press Esc.');
    if (this.engine.run.status !== 'idle') throw new Error('Stop the macro that is running first.');
    if (this.engine.record.status !== 'idle') return;
    const { recordCountdown, recordMouseMoves, recordHotkey, stopHotkey } = this.store.data.settings;
    const started = this.engine.startRecording({
      countdownMs: immediately ? 0 : recordCountdown * 1000,
      mouseMoves: recordMouseMoves,
      ignore: [recordHotkey, stopHotkey],
    });
    if (!immediately) this.shell.hideForMacro();
    try {
      await started;
    } catch (e) {
      this.shell.reveal();
      throw e;
    }
  }

  /** `from` is the window whose button ended it. Pressing that button is not part of the recording. */
  finishRecording(from?: OwnWindow): Macro | null {
    if (this.engine.record.status === 'idle') return null;
    if (this.engine.record.status === 'countdown') {
      this.cancelRecording();
      return null;
    }
    const steps = this.engine.finishRecording(from && { ignoreRegion: this.shell.regionOf(from) });
    this.shell.reveal();
    if (!steps.length) {
      this.shell.notify('Nothing was recorded', 'Press the keys and buttons after the countdown has ended.');
      return null;
    }
    const kept = steps.slice(0, LIMITS.steps).map((s) => (s.type === 'path' ? { ...s, points: s.points.slice(0, LIMITS.pathPoints) } : s));
    const macro = this.createMacro({ name: this.freeName('Recording'), steps: kept });
    if (kept.length < steps.length) this.shell.notify('That was a long recording', `Only the first ${LIMITS.steps.toLocaleString()} steps were kept.`);
    for (const l of this.recordedListeners) l(macro.id);
    return macro;
  }

  cancelRecording(): void {
    this.engine.cancelRecording();
    this.shell.reveal();
  }

  async toggleRecordingByHotkey(): Promise<void> {
    // Coming back to the front now would put Frostkey under the click that picks the spot.
    if (this.picking) return;
    if (this.engine.record.status === 'idle') await this.startRecording(true);
    else this.finishRecording();
  }

  /** The stop key ends whatever is happening. A recording is kept, because losing one is worse. */
  stopEverything(from?: OwnWindow): void {
    if (this.picking) this.picking.abort();
    else if (this.engine.record.status !== 'idle') this.finishRecording(from);
    else this.engine.stop();
  }

  async pickPoint(signal: AbortSignal): Promise<{ x: number; y: number } | null> {
    if (this.engine.run.status !== 'idle' || this.engine.record.status !== 'idle') throw new Error('Stop what is running first.');
    this.shell.hideForMacro();
    const stop = new AbortController();
    this.setPicking(stop);
    try {
      return await this.engine.pickPoint(AbortSignal.any([signal, stop.signal]));
    } finally {
      this.setPicking(null);
      this.shell.reveal();
    }
  }

  private setPicking(picking: AbortController | null): void {
    this.picking = picking;
    this.emit({ picking: picking !== null });
  }

  // Apps

  private app(id: string): AppItem {
    const found = this.store.data.apps.find((a) => a.id === id);
    if (!found) throw new Error('That app is no longer in Frostkey.');
    return found;
  }
  private setApps(apps: AppItem[]): void {
    this.store.update((d) => ({ ...d, apps }));
    this.emit({ apps });
  }
  private addApp(item: AppItem): AppItem {
    const existing = this.store.data.apps.find((a) => a.target.toLowerCase() === item.target.toLowerCase() && a.args === item.args);
    if (existing) throw new Error(`${existing.name} is already here.`);
    this.setApps([...this.store.data.apps, item]);
    return item;
  }
  async addAppFiles(paths: string[]): Promise<AppItem[]> {
    const added: AppItem[] = [];
    const failed: string[] = [];
    for (const path of paths) {
      try {
        added.push(this.addApp(await this.apps.fromFile(path)));
      } catch (e) {
        failed.push(message(e));
      }
    }
    if (!added.length && failed.length) throw new Error(failed[0]);
    return added;
  }
  async addAppLink(name: string, url: string): Promise<AppItem> {
    return this.addApp(await this.apps.fromLink(name, url));
  }
  async addInstalledApp(target: string): Promise<AppItem> {
    // Only paths Frostkey itself listed, so the window cannot ask for arbitrary files.
    if (!(await this.apps.listInstalled()).some((a) => a.target === target)) throw new Error('That app was not found on this computer.');
    return this.addApp(await this.apps.fromFile(target));
  }
  listInstalledApps(): Promise<InstalledApp[]> {
    return this.apps.listInstalled();
  }
  updateApp(id: string, patch: { name?: unknown; args?: unknown }): AppItem {
    const next = { ...this.app(id) };
    if (typeof patch.name === 'string') {
      const name = patch.name.trim().slice(0, 80);
      if (!name) throw new Error('Give the app a name.');
      next.name = name;
    }
    if (typeof patch.args === 'string') next.args = patch.args.trim().slice(0, 2000);
    this.setApps(this.store.data.apps.map((a) => (a.id === id ? next : a)));
    return next;
  }
  removeApp(id: string): string {
    const app = this.app(id);
    const undo = newId();
    keepLatest(this.removedApps, undo, { app, index: this.store.data.apps.indexOf(app) });
    this.setApps(this.store.data.apps.filter((a) => a.id !== id));
    return undo;
  }
  reorderApps(ids: string[]): void {
    const rank = new Map(ids.map((id, i) => [id, i]));
    const at = (a: AppItem) => rank.get(a.id) ?? ids.length;
    this.setApps([...this.store.data.apps].sort((a, b) => at(a) - at(b)));
  }
  async launchApp(id: string): Promise<void> {
    await this.apps.launch(this.app(id));
    this.setApps(this.store.data.apps.map((a) => (a.id === id ? { ...a, launchCount: a.launchCount + 1, lastLaunchedAt: Date.now() } : a)));
  }

  // Settings

  updateSettings(patch: Partial<Settings>): Settings {
    const before = this.store.data.settings;
    const next: Settings = { ...before };
    // Giving Claude more freedom, or making a macro harder to stop, takes the person. The other way always works.
    const looser = (patch.claudeRuns === 'allow' && before.claudeRuns !== 'allow') || (patch.mcpOn && !before.mcpOn)
      || (patch.hotkeysOn && !before.hotkeysOn) || (patch.overlay === false && before.overlay) || patch.stopHotkey || patch.recordHotkey;
    if (looser) this.onlyThePerson();
    for (const [key, value] of Object.entries(patch) as [keyof Settings, unknown][]) {
      if (!(key in before)) continue;
      if (key === 'recordHotkey' || key === 'stopHotkey') {
        const hotkey = parse(hotkeySchema, value) as Hotkey;
        const role = key === 'recordHotkey' ? 'record' : 'stop';
        const problem = hotkeyProblem(hotkey, this.store.data.macros, next, role);
        if (problem) throw new Error(problem);
        next[key] = hotkey;
      } else if (key === 'recordCountdown' || key === 'playCountdown') {
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Enter a number of seconds.');
        next[key] = Math.min(10, Math.max(0, Math.round(value)));
      } else if (key === 'claudeRuns') {
        next[key] = value === 'allow' ? 'allow' : 'ask';
      } else {
        next[key] = value === true;
      }
    }
    if (sameHotkey(next.recordHotkey, next.stopHotkey)) throw new Error('Recording and stopping need different keys.');
    this.store.update((d) => ({ ...d, settings: next }));
    this.emit({ settings: next });
    if (!next.mcpOn) this.cancelClaudeCountdown();
    this.shell.settingsChanged(next, before);
    return next;
  }

  setConflicts(conflicts: string[]): void {
    this.conflicts = conflicts;
    this.emit({ hotkeyConflicts: conflicts });
  }
}

const heldKeys = (h: Hotkey): string[] => [
  h.code,
  ...(h.ctrl ? ['ControlLeft', 'ControlRight'] : []),
  ...(h.alt ? ['AltLeft', 'AltRight'] : []),
  ...(h.shift ? ['ShiftLeft', 'ShiftRight'] : []),
  ...(h.meta ? ['MetaLeft', 'MetaRight'] : []),
];

const insertAt = <T>(list: readonly T[], index: number, item: T): T[] => [...list.slice(0, index), item, ...list.slice(index)];

/** For taking things back. Old entries are of no use to anybody. */
function keepLatest<T>(map: Map<string, T>, key: string, value: T): void {
  map.set(key, value);
  if (map.size > DELETED) map.delete(map.keys().next().value!);
}

/** The time of a new version of a macro. Always later than the last one, so the two can be told apart. */
const after = (macro: Macro): number => Math.max(Date.now(), macro.updatedAt + 1);

/** Roughly how much room a macro takes in the saved file. */
const size = (macro: Macro): number => flatten(macro.steps).reduce((n, { step }) => n + (step.type === 'path' ? step.points.length : 1), 0);

function newMacro(draft: MacroDraft, unconfirmed?: Macro['unconfirmed']): Macro {
  const input = parse(macroDraftSchema, draft);
  const now = Date.now();
  return {
    id: newId(), name: input.name, steps: input.steps, hotkey: input.hotkey ?? null,
    playback: input.playback ?? DEFAULT_PLAYBACK, createdAt: now, updatedAt: now, lastRunAt: null, runCount: 0,
    ...(unconfirmed && { unconfirmed }),
  };
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(explain(result.error));
  return result.data;
}

export const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
