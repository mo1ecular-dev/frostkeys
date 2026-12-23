import { KEYS, type KeyDef } from '../../shared/keys';
import type { Hotkey, Step } from '../../shared/types';
import type { Backend } from './backend';
import { addEvent, type RawEvent } from './events';
import { listen, type Hook } from './hook';
import { modifierOf, toSteps, type Region } from './to-steps';

export interface RecordOptions {
  mouseMoves: boolean;
  ignore: Hotkey[];
  /** Keys held while a countdown ran were held on purpose. Without one they belong to whatever started the recording. */
  keepHeldKeys: boolean;
}

const NO_MODIFIERS = { ctrl: false, alt: false, shift: false, meta: false };

/** Collects input events from start until finish or cancel. */
export class Recorder {
  private events: RawEvent[] = [];
  private heldBefore: string[] = [];
  private options: RecordOptions = { mouseMoves: true, ignore: [], keepHeldKeys: false };
  private stopListening: (() => void) | null = null;

  constructor(private readonly onEvent: () => void) {}

  get count(): number {
    return this.events.length;
  }

  start(hook: Hook, backend: Backend, options: RecordOptions): void {
    this.options = options;
    this.events = [];
    this.stopListening = listen(hook, backend.keyFromHook, (event) => this.add(event));
    this.noteHeldKeys(backend);
  }

  /** Stops listening and returns the recording as steps. */
  finish(ignoreRegion?: Region): Step[] {
    const endedAt = performance.now();
    this.stop();
    return toSteps(this.events, { endedAt, ignore: this.options.ignore, heldBefore: this.heldBefore, ignoreRegion });
  }

  stop(): void {
    this.stopListening?.();
    this.stopListening = null;
  }

  private add(event: RawEvent): void {
    if (event.kind === 'move' && !this.options.mouseMoves) return;
    addEvent(this.events, event);
    this.onEvent();
  }

  private noteHeldKeys(backend: Backend): void {
    const { ignore, keepHeldKeys } = this.options;
    const held = KEYS.filter((k) => backend.isDown(k));
    const position = (k: KeyDef) => (backend.keyFromHook(k.hook) ?? k).code;
    const partOfHotkey = (k: KeyDef) => {
      const modifier = modifierOf(k.code);
      return ignore.some((h) => h.code === k.code || (modifier && h[modifier]));
    };
    const kept = keepHeldKeys ? held.filter((k) => !partOfHotkey(k)) : [];
    this.heldBefore = held.filter((k) => !kept.includes(k)).map(position);
    const t = performance.now();
    for (const k of kept) this.add({ t, kind: 'key', code: position(k), name: k.code, down: true, mods: NO_MODIFIERS });
  }
}
