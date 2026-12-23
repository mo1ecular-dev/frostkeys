import type { KeyDef } from '../../shared/keys';
import type { MouseButton } from '../../shared/types';
import { createWindowsBackend } from './win32';
import { createX11Backend } from './x11';

export interface Point { x: number; y: number }
export type Koffi = typeof import('koffi').default;

/** Sends input to the system. Every method throws a readable Error when the system refuses. */
export interface Backend {
  /** Called around a run, so the system can be asked for precise timers only while needed. */
  begin(): void;
  end(): void;
  key(key: KeyDef, down: boolean): void;
  button(button: MouseButton, down: boolean): void;
  moveTo(x: number, y: number): void;
  moveBy(dx: number, dy: number): void;
  /** Wheel notches. Positive dy scrolls down, positive dx scrolls right. */
  wheel(dx: number, dy: number): void;
  /** Types one character no matter which keyboard layout is active. */
  type(char: string): void;
  pointer(): Point;
  /** Whether the key is physically down. Keys are matched the way system hotkeys match them. */
  isDown(key: KeyDef): boolean;
  /** Whether pressing `key` can set off a system hotkey on `hotkey`. */
  triggers(key: KeyDef, hotkey: KeyDef): boolean;
  /** The key behind a uiohook keycode, corrected for the active keyboard layout. */
  keyFromHook(hook: number): KeyDef | undefined;
  close(): void;
}

export async function openBackend(): Promise<Backend> {
  if (process.platform !== 'win32' && process.platform !== 'linux') {
    throw new Error('Frostkey can only control the keyboard and mouse on Windows.');
  }
  // Loaded on demand, so a broken native library fails a run with a message instead of stopping the app.
  const { default: koffi } = await import('koffi');
  return process.platform === 'win32' ? createWindowsBackend(koffi) : createX11Backend(koffi);
}
