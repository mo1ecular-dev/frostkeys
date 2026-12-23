import type { Control } from '../../src/main/control';
import { DEFAULT_PLAYBACK, DEFAULT_SETTINGS, hotkeyProblem, newId } from '../../src/shared/macro';
import { explain, macroDraftSchema, macroPatchSchema } from '../../src/shared/schema';
import type { AppItem, AppState, Macro, MacroDraft, MacroPatch, Step } from '../../src/shared/types';

const parse = <T>(result: { success: true; data: T } | { success: false; error: Parameters<typeof explain>[0] }): T => {
  if (!result.success) throw new Error(explain(result.error));
  return result.data;
};

export const app = (name: string): AppItem => ({
  id: newId(), name, kind: 'file', target: `C:\\Apps\\${name}.exe`, args: '', icon: null, addedAt: 1, launchCount: 0, lastLaunchedAt: null,
});

/** Behaves like the real controller, without a screen or a keyboard. */
export class FakeControl implements Control {
  macros: Macro[] = [];
  apps: AppItem[] = [app('Roblox'), app('Notes')];
  run: AppState['run'] = { status: 'idle', macroId: null, macroName: null, round: 0, rounds: null, stepId: null, progress: 0, startsAt: null };
  log: string[] = [];
  /** Replace to play the person answering an approval. */
  approve: () => Promise<void> = async () => {};
  /** Questions that are open right now. */
  asking = 0;

  state(): AppState {
    return {
      version: '1.0.0', platform: 'win32', macros: this.macros, apps: this.apps, settings: DEFAULT_SETTINGS, run: this.run,
      record: { status: 'idle', startsAt: null, startedAt: null, events: 0 }, mcp: { status: 'on', error: null, clients: [] },
      activity: [], approvals: [], assistant: { claudeCode: 'found', busy: false, messages: [] }, hotkeyConflicts: [], changes: [], picking: false,
    };
  }
  createMacro(draft: MacroDraft, by?: 'claude'): Macro {
    const input = parse(macroDraftSchema.safeParse(draft));
    this.checkHotkey(input);
    const macro: Macro = {
      id: newId(), name: input.name, steps: input.steps, hotkey: input.hotkey ?? null, playback: input.playback ?? DEFAULT_PLAYBACK,
      createdAt: 1, updatedAt: 1, lastRunAt: null, runCount: 0, ...(by && { unconfirmed: by }),
    };
    this.macros = [macro, ...this.macros];
    return macro;
  }
  updateMacro(id: string, patch: MacroPatch, by?: 'claude'): Macro {
    const current = this.get(id);
    const input = parse(macroPatchSchema.safeParse(patch));
    this.checkHotkey(input, id);
    const next = { ...current, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)), ...(by && { unconfirmed: by }) };
    this.macros = this.macros.map((m) => (m.id === id ? next : m));
    return next;
  }
  deleteMacro(id: string, by?: 'claude'): void {
    this.log.push(`delete ${this.get(id).name} for ${by ?? 'the person'}`);
    this.macros = this.macros.filter((m) => m.id !== id);
  }
  async runMacroFor(client: string, id: string, signal: AbortSignal): Promise<void> {
    const macro = this.get(id);
    await this.ask(signal);
    this.log.push(`run ${macro.name} for ${client}`);
    this.run = { ...this.run, status: 'running', macroId: id, macroName: macro.name, round: 1, rounds: 1 };
  }
  stopRun(): void {
    this.log.push('stop');
    this.run = { ...this.run, status: 'idle' };
  }
  async launchAppFor(client: string, id: string, signal: AbortSignal): Promise<AppItem> {
    await this.ask(signal);
    const found = this.apps.find((a) => a.id === id)!;
    this.log.push(`launch ${found.name} for ${client}`);
    return found;
  }

  add(name: string, steps: Step[]): Macro {
    return this.createMacro({ name, steps });
  }
  get(id: string): Macro {
    const macro = this.macros.find((m) => m.id === id);
    if (!macro) throw new Error('That macro no longer exists.');
    return macro;
  }
  private ask(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    this.asking++;
    return new Promise((resolve, reject) => {
      let open = true;
      const close = (settle: () => void) => () => {
        if (open) this.asking--;
        open = false;
        settle();
      };
      signal.addEventListener('abort', close(() => reject(new Error('The request was cancelled.'))));
      this.approve().then(close(resolve), (e) => close(() => reject(e))());
    });
  }
  private checkHotkey({ hotkey }: Partial<MacroDraft>, selfId?: string): void {
    const why = hotkey && hotkeyProblem(hotkey, this.macros, DEFAULT_SETTINGS, selfId);
    if (why) throw new Error(why);
  }
}
