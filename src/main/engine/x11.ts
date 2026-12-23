import { keyByHook, keyByCode } from '../../shared/keys';
import type { MouseButton } from '../../shared/types';
import type { Backend, Koffi } from './backend';

/** Linux playback, used for development and automated tests. */

const BUTTONS: Record<MouseButton, number> = { left: 1, middle: 2, right: 3 };
const WHEEL = { up: 4, down: 5, left: 6, right: 7 };
const X_KEYCODE_OFFSET = 8;
/** Time for apps to pick up a changed keyboard map before its key arrives. */
const REMAP_SETTLE_MS = 15;

interface Placement { keycode: number; shift: boolean }

const keysymOf = (char: string): number => {
  const point = char.codePointAt(0)!;
  return (point >= 0x20 && point <= 0x7e) || (point >= 0xa0 && point <= 0xff) ? point : 0x1000000 + point;
};

export function createX11Backend(koffi: Koffi): Backend {
  const x11 = koffi.load('libX11.so.6');
  const xtst = koffi.load('libXtst.so.6');
  const XSync = x11.func('int XSync(void *display, int discard)');
  const XQueryPointer = x11.func(
    'int XQueryPointer(void *display, ulong window, _Out_ ulong *root, _Out_ ulong *child, _Out_ int *x, _Out_ int *y, _Out_ int *wx, _Out_ int *wy, _Out_ uint *mask)',
  );
  const XQueryKeymap = x11.func('int XQueryKeymap(void *display, _Out_ uint8_t *keys)');
  const XDisplayKeycodes = x11.func('int XDisplayKeycodes(void *display, _Out_ int *min, _Out_ int *max)');
  const XGetKeyboardMapping = x11.func('void *XGetKeyboardMapping(void *display, uint8_t first, int count, _Out_ int *perKey)');
  const XChangeKeyboardMapping = x11.func('int XChangeKeyboardMapping(void *display, int first, int perKey, ulong *syms, int count)');
  const XFree = x11.func('int XFree(void *data)');
  const fakeKey = xtst.func('int XTestFakeKeyEvent(void *display, uint keycode, int press, ulong delay)');
  const fakeButton = xtst.func('int XTestFakeButtonEvent(void *display, uint button, int press, ulong delay)');
  const fakeMotion = xtst.func('int XTestFakeMotionEvent(void *display, int screen, int x, int y, ulong delay)');
  const fakeRelative = xtst.func('int XTestFakeRelativeMotionEvent(void *display, int x, int y, ulong delay)');

  const display = x11.func('void *XOpenDisplay(const char *name)')(null);
  if (!display) throw new Error('Frostkey could not connect to the screen.');
  const root = Number(x11.func('ulong XDefaultRootWindow(void *display)')(display));

  let placements = new Map<number, Placement>();
  let spare: number[] = [];
  const borrowed: number[] = [];

  function readLayout(): void {
    placements = new Map();
    spare = [];
    const min = [0];
    const max = [0];
    const perKey = [0];
    XDisplayKeycodes(display, min, max);
    const count = max[0]! - min[0]! + 1;
    const data = XGetKeyboardMapping(display, min[0], count, perKey);
    const width = perKey[0]!;
    const syms: number[] = Array.from(koffi.decode(data, 'ulong', count * width), Number);
    XFree(data);
    for (let i = 0; i < count; i++) {
      const row = syms.slice(i * width, (i + 1) * width);
      const keycode = min[0]! + i;
      if (row.every((s) => s === 0)) spare.push(keycode);
      for (const level of [0, 1]) {
        const sym = row[level];
        if (sym && !placements.has(sym)) placements.set(sym, { keycode, shift: level === 1 });
      }
    }
  }
  readLayout();

  function assign(keycode: number, keysym: number): void {
    XChangeKeyboardMapping(display, keycode, 1, [keysym], 1);
    XSync(display, 0);
  }
  /** Puts a character that is not on the keyboard onto an unused key. */
  function borrow(keysym: number): Placement {
    const keycode = spare.shift() ?? borrowed.shift();
    if (keycode === undefined) throw new Error('This keyboard layout has no room to type that character.');
    for (const [sym, place] of placements) if (place.keycode === keycode) placements.delete(sym);
    assign(keycode, keysym);
    borrowed.push(keycode);
    const place = { keycode, shift: false };
    placements.set(keysym, place);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, REMAP_SETTLE_MS);
    return place;
  }

  function press(keycode: number, down: boolean): void {
    fakeKey(display, keycode, down ? 1 : 0, 0);
    XSync(display, 0);
  }
  function click(button: number, down: boolean): void {
    fakeButton(display, button, down ? 1 : 0, 0);
    XSync(display, 0);
  }

  return {
    begin: readLayout,
    end() {
      for (const keycode of borrowed.splice(0)) assign(keycode, 0);
    },
    key: (key, down) => press(key.evdev + X_KEYCODE_OFFSET, down),
    button: (button, down) => click(BUTTONS[button], down),
    moveTo(x, y) {
      fakeMotion(display, -1, x, y, 0);
      XSync(display, 0);
    },
    moveBy(dx, dy) {
      fakeRelative(display, dx, dy, 0);
      XSync(display, 0);
    },
    wheel(dx, dy) {
      const turn = (amount: number, negative: number, positive: number) => {
        for (let i = 0; i < Math.round(Math.abs(amount)); i++) {
          click(amount < 0 ? negative : positive, true);
          click(amount < 0 ? negative : positive, false);
        }
      };
      turn(dy, WHEEL.up, WHEEL.down);
      turn(dx, WHEEL.left, WHEEL.right);
    },
    type(char) {
      const keysym = keysymOf(char);
      const { keycode, shift } = placements.get(keysym) ?? borrow(keysym);
      const shiftKey = keyByCode('ShiftLeft')!.evdev + X_KEYCODE_OFFSET;
      if (shift) press(shiftKey, true);
      press(keycode, true);
      press(keycode, false);
      if (shift) press(shiftKey, false);
    },
    pointer() {
      const [r, child, x, y, wx, wy, mask] = Array.from({ length: 7 }, () => [0]) as [number[], number[], number[], number[], number[], number[], number[]];
      XQueryPointer(display, root, r, child, x, y, wx, wy, mask);
      return { x: x[0]!, y: y[0]! };
    },
    isDown(key) {
      const keys = new Uint8Array(32);
      XQueryKeymap(display, keys);
      const keycode = key.evdev + X_KEYCODE_OFFSET;
      return (keys[keycode >> 3]! & (1 << (keycode & 7))) !== 0;
    },
    triggers: (key, hotkey) => key.code === hotkey.code,
    keyFromHook: keyByHook,
    close: () => x11.func('int XCloseDisplay(void *display)')(display),
  };
}
