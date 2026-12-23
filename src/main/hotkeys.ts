import { globalShortcut } from 'electron';
import { hotkeyLabel, needsLook, toAccelerator } from '../shared/macro';
import type { AppState, Hotkey } from '../shared/types';

interface Actions {
  macro(id: string): void;
  record(): void;
  stop(): void;
  conflicts(labels: string[]): void;
  /** Whether a key is down right now. */
  isDown(code: string): boolean;
  /** Whether the running macro is the one pressing it. */
  isPressing(code: string): boolean;
}
type Watched = Pick<AppState, 'macros' | 'settings' | 'run'>;
interface Binding {
  hotkey: Hotkey;
  run: () => void;
  /** Does something else the second time, so a held key must count once. Stopping never waits. */
  toggles?: boolean;
  /** Only counts when a person presses it: a macro may not set off macros, or itself. */
  personOnly?: boolean;
  /** Nice to have. The person is not told when the system refuses it. */
  quiet?: boolean;
}

const MODIFIERS = ['ctrl', 'alt', 'shift', 'meta'] as const;
const RELEASE_POLL_MS = 25;

/** The same key with every other mix of modifiers, for when some of them are being held down. */
export function whileHolding(hotkey: Hotkey): Hotkey[] {
  const free = MODIFIERS.filter((m) => !hotkey[m]);
  return Array.from({ length: 2 ** free.length - 1 }, (_, i) =>
    free.reduce((h, m, bit) => ({ ...h, [m]: Boolean((i + 1) & (1 << bit)) }), hotkey));
}

/** Which key combinations should do what right now. Earlier entries win when two want the same one. */
export function bindings({ macros, settings, run }: Watched, actions: Pick<Actions, 'macro' | 'record' | 'stop'>): Map<string, Binding> {
  const list: Binding[] = [
    { hotkey: settings.stopHotkey, run: actions.stop },
    { hotkey: settings.recordHotkey, run: actions.record, toggles: true, personOnly: true },
  ];
  if (settings.hotkeysOn) for (const m of macros) if (m.hotkey && !needsLook(m, settings)) list.push({ hotkey: m.hotkey, run: () => actions.macro(m.id), toggles: true, personOnly: true });
  // The system only reports a hotkey when exactly its modifiers are down. A macro that holds
  // Shift would turn F8 into Shift+F8 and could not be stopped, so listen for those mixes too.
  if (run.status === 'running') {
    const running = macros.find((m) => m.id === run.macroId);
    const own = settings.hotkeysOn && running && !needsLook(running, settings) ? running.hotkey : null;
    list.push(...whileHolding(settings.stopHotkey).map((h) => ({ hotkey: h, run: actions.stop, quiet: true })));
    if (own) list.push(...whileHolding(own).map((h) => ({ hotkey: h, run: actions.stop, quiet: true, personOnly: true })));
  }
  const map = new Map<string, Binding>();
  for (const b of list) {
    const accelerator = toAccelerator(b.hotkey);
    if (accelerator && !map.has(accelerator)) map.set(accelerator, b);
  }
  return map;
}

/** Keeps the system hotkeys in step with the saved macros and settings. */
export function createHotkeys(actions: Actions) {
  let capturing = false;
  let last: Watched | null = null;
  let wanted = new Map<string, Binding>();
  let signature = '';
  const active = new Set<string>();
  const held = new Set<string>();

  function apply(): void {
    if (!last) return;
    wanted = capturing ? new Map() : bindings(last, actions);
    // State changes many times a second while a macro plays, and asking the system is slow.
    const next = [...wanted.keys()].join();
    if (next === signature) return;
    signature = next;
    // Hotkeys that stay are left alone. Registering one again while its key is down makes it fire twice.
    for (const accelerator of active) {
      if (wanted.has(accelerator)) continue;
      globalShortcut.unregister(accelerator);
      active.delete(accelerator);
    }
    const refused: string[] = [];
    for (const [accelerator, { hotkey, quiet, toggles }] of wanted) {
      if (active.has(accelerator)) continue;
      if (globalShortcut.register(accelerator, () => fire(accelerator))) active.add(accelerator);
      else if (!quiet) refused.push(hotkeyLabel(hotkey));
      // Still down from being chosen as the hotkey. That was not a press of it.
      if (toggles && actions.isDown(hotkey.code)) firstPress(hotkey.code);
    }
    if (!capturing) actions.conflicts(refused);
  }

  function fire(accelerator: string): void {
    const binding = wanted.get(accelerator);
    if (!binding) return;
    if (binding.personOnly && actions.isPressing(binding.hotkey.code)) return;
    if (binding.toggles && !firstPress(binding.hotkey.code)) return;
    // Outside the system's callback, so that changing hotkeys from here is safe.
    setImmediate(binding.run);
  }

  /** Holding a key makes the system repeat it. Says whether this is the press itself. */
  function firstPress(code: string): boolean {
    if (held.has(code)) return false;
    held.add(code);
    const watch = setInterval(() => {
      if (actions.isDown(code)) return;
      clearInterval(watch);
      held.delete(code);
    }, RELEASE_POLL_MS);
    return true;
  }

  return {
    sync(state: Watched): void {
      last = state;
      apply();
    },
    setCapturing(on: boolean): void {
      capturing = on;
      apply();
    },
    dispose(): void {
      globalShortcut.unregisterAll();
    },
  };
}
