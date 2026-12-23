import type { UiohookKeyboardEvent, UiohookMouseEvent, UiohookWheelEvent } from 'uiohook-napi';
import { keyByHook, type KeyDef } from '../../shared/keys';
import type { MouseButton } from '../../shared/types';
import { createStamper, type RawEvent } from './events';
import { messageOf } from './messages';

type HookInput = UiohookKeyboardEvent | UiohookMouseEvent | UiohookWheelEvent;
export type KeyLookup = (hook: number) => KeyDef | undefined;

const TYPE = { keyDown: 4, keyUp: 5, mouseDown: 7, mouseUp: 8, mouseMove: 9, wheel: 11 };
const BUTTONS: Record<number, MouseButton> = { 1: 'left', 2: 'right', 3: 'middle' };
const HORIZONTAL = 4;

const unavailable = (e: unknown) => new Error(`Frostkey could not listen to the keyboard and mouse. ${messageOf(e)}`);

export type Hook = typeof import('uiohook-napi').uIOhook;

/** Loaded on demand, so a missing native library only affects recording. */
export async function loadHook(): Promise<Hook> {
  try {
    return (await import('uiohook-napi')).uIOhook;
  } catch (e) {
    throw unavailable(e);
  }
}

/** Reports all keyboard and mouse input until the returned function is called. */
export function listen(hook: Hook, keyFromHook: KeyLookup, onEvent: (event: RawEvent) => void): () => void {
  const timeOf = createStamper();
  const onInput = (input: HookInput): void => {
    const event = translate(input, timeOf(performance.now(), input.time), keyFromHook);
    if (event) onEvent(event);
  };
  hook.on('input', onInput);
  try {
    hook.start();
  } catch (e) {
    hook.off('input', onInput);
    throw unavailable(e);
  }
  return () => {
    hook.off('input', onInput);
    try {
      hook.stop();
    } catch {
      // Nothing listens any more, and the next start picks the running hook up again.
    }
  };
}

function translate(input: HookInput, t: number, keyFromHook: KeyLookup): RawEvent | null {
  switch (input.type) {
    case TYPE.keyDown: case TYPE.keyUp: {
      const { keycode, ctrlKey, altKey, shiftKey, metaKey } = input as UiohookKeyboardEvent;
      const key = keyFromHook(keycode);
      if (!key) return null;
      const mods = { ctrl: ctrlKey, alt: altKey, shift: shiftKey, meta: metaKey };
      return { t, kind: 'key', code: key.code, name: keyByHook(keycode)?.code ?? key.code, down: input.type === TYPE.keyDown, mods };
    }
    case TYPE.mouseDown: case TYPE.mouseUp: {
      const { x, y, button } = input as UiohookMouseEvent;
      const name = BUTTONS[button as number];
      return name ? { t, kind: 'button', button: name, down: input.type === TYPE.mouseDown, x, y } : null;
    }
    case TYPE.mouseMove: {
      const { x, y } = input as UiohookMouseEvent;
      return { t, kind: 'move', x, y };
    }
    case TYPE.wheel: {
      const { direction, rotation } = input as UiohookWheelEvent;
      if (rotation === 0) return null;
      return direction === HORIZONTAL ? { t, kind: 'wheel', dx: rotation, dy: 0 } : { t, kind: 'wheel', dx: 0, dy: rotation };
    }
    default:
      return null;
  }
}
