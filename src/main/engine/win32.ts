import { keyByHook } from '../../shared/keys';
import type { MouseButton } from '../../shared/types';
import type { Backend, Koffi, Point } from './backend';
import { keyByScan, LAYOUT_KEYS_BY_HOOK, triggers, virtualKey } from './virtual-keys';

const BLOCKED = 'Windows blocked the input. The target app may be running as administrator.';

const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;
const KEY = { extended: 0x1, up: 0x2, unicode: 0x4, scancode: 0x8 };
const MOUSE = { move: 0x1, wheel: 0x800, hwheel: 0x1000, virtualDesk: 0x4000, absolute: 0x8000 };
const BUTTON_FLAGS: Record<MouseButton, [down: number, up: number]> = {
  left: [0x2, 0x4], right: [0x8, 0x10], middle: [0x20, 0x40],
};
const WHEEL_DELTA = 120;
const SM_SWAPBUTTON = 23;
const SM_VIRTUAL_SCREEN = { x: 76, y: 77, width: 78, height: 79 };
const ERROR_ACCESS_DENIED = 5;
const MAPVK_VSC_TO_VK_EX = 3;
const MAPVK_VK_TO_VSC_EX = 4;
const PER_MONITOR_AWARE_V2 = -4;
const THREAD_PRIORITY_HIGHEST = 2;
const PROCESS_POWER_THROTTLING = 4;
/** Execution speed and timer resolution: the two ways Windows slows down apps that are not visible. */
const THROTTLING_KINDS = 0x1 | 0x4;

/** These two have no plain scan code that SendInput accepts, so they go by virtual key. */
const BY_VIRTUAL_KEY = new Set(['NumLock', 'Pause']);

/**
 * Absolute positions are sent as 0 to 65535 across all monitors. Aiming at the middle of the
 * pixel makes the result exact however Windows rounds it back.
 */
export const toAbsolute = (pixel: number, origin: number, size: number): number =>
  Math.floor(((Math.min(Math.max(pixel - origin, 0), size - 1) + 0.5) * 65536) / size);

export function createWindowsBackend(koffi: Koffi): Backend {
  const POINT = koffi.struct({ x: 'int32', y: 'int32' });
  const MOUSEINPUT = koffi.struct({
    dx: 'int32', dy: 'int32', mouseData: 'uint32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t',
  });
  const KEYBDINPUT = koffi.struct({ wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t' });
  const INPUT = koffi.struct({ type: 'uint32', u: koffi.union({ mi: MOUSEINPUT, ki: KEYBDINPUT }) });
  const inputSize = koffi.sizeof(INPUT);

  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const winmm = koffi.load('winmm.dll');
  const std = '__stdcall';
  const SendInput = user32.func(std, 'SendInput', 'uint32', ['uint32', koffi.pointer(INPUT), 'int']);
  const GetSystemMetrics = user32.func(std, 'GetSystemMetrics', 'int', ['int']);
  const GetCursorPos = user32.func(std, 'GetCursorPos', 'int', [koffi.out(koffi.pointer(POINT))]);
  const GetAsyncKeyState = user32.func(std, 'GetAsyncKeyState', 'int16', ['int']);
  const MapVirtualKeyEx = user32.func(std, 'MapVirtualKeyExW', 'uint32', ['uint32', 'uint32', 'void *']);
  const GetForegroundWindow = user32.func(std, 'GetForegroundWindow', 'void *', []);
  const WindowFromPoint = user32.func(std, 'WindowFromPoint', 'void *', [POINT]);
  const GetWindowThreadProcessId = user32.func(std, 'GetWindowThreadProcessId', 'uint32', ['void *', 'void *']);
  const GetKeyboardLayout = user32.func(std, 'GetKeyboardLayout', 'void *', ['uint32']);
  const PostMessage = user32.func(std, 'PostMessageW', 'int', ['void *', 'uint32', 'uintptr_t', 'intptr_t']);
  const SetLastError = kernel32.func(std, 'SetLastError', 'void', ['uint32']);
  const GetLastError = kernel32.func(std, 'GetLastError', 'uint32', []);
  const GetCurrentThread = kernel32.func(std, 'GetCurrentThread', 'void *', []);
  const SetThreadPriority = kernel32.func(std, 'SetThreadPriority', 'int', ['void *', 'int']);
  const timeBeginPeriod = winmm.func(std, 'timeBeginPeriod', 'uint32', ['uint32']);
  const timeEndPeriod = winmm.func(std, 'timeEndPeriod', 'uint32', ['uint32']);

  // Without this, positions are scaled by the monitor's zoom level.
  optional(() => user32.func(std, 'SetThreadDpiAwarenessContext', 'void *', ['intptr_t'])(PER_MONITOR_AWARE_V2));
  // Windows 11 ignores timer precision requests from minimized apps, and Frostkey is minimized while a macro plays.
  optional(() => {
    const STATE = koffi.struct({ Version: 'uint32', ControlMask: 'uint32', StateMask: 'uint32' });
    const process = kernel32.func(std, 'GetCurrentProcess', 'void *', [])();
    kernel32.func(std, 'SetProcessInformation', 'int', ['void *', 'int', koffi.pointer(STATE), 'uint32'])(
      process, PROCESS_POWER_THROTTLING, { Version: 1, ControlMask: THROTTLING_KINDS, StateMask: 0 }, koffi.sizeof(STATE),
    );
  });

  /** Windows drops input meant for a more privileged window, often without SendInput reporting it. */
  function refuses(window: unknown): boolean {
    if (!window) return false;
    SetLastError(0);
    return !PostMessage(window, 0, 0, 0) && GetLastError() === ERROR_ACCESS_DENIED;
  }
  function send(inputs: object[]): void {
    if (SendInput(inputs.length, inputs, inputSize) !== inputs.length) throw new Error(BLOCKED);
  }
  const keyInput = (wVk: number, wScan: number, dwFlags: number) =>
    ({ type: INPUT_KEYBOARD, u: { ki: { wVk, wScan, dwFlags, time: 0, dwExtraInfo: 0 } } });
  function mouse(dwFlags: number, dx = 0, dy = 0, mouseData = 0): void {
    send([{ type: INPUT_MOUSE, u: { mi: { dx, dy, mouseData: mouseData >>> 0, dwFlags, time: 0, dwExtraInfo: 0 } } }]);
  }
  const activeLayout = () => GetKeyboardLayout(GetWindowThreadProcessId(GetForegroundWindow(), null));
  function pointer(): Point {
    const at = { x: 0, y: 0 };
    GetCursorPos(at);
    return at;
  }

  return {
    begin() {
      timeBeginPeriod(1);
      SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST);
    },
    end() {
      SetThreadPriority(GetCurrentThread(), 0);
      timeEndPeriod(1);
    },
    key(key, down) {
      if (refuses(GetForegroundWindow())) throw new Error(BLOCKED);
      const flags = (key.ext ? KEY.extended : 0) | (down ? 0 : KEY.up);
      send([BY_VIRTUAL_KEY.has(key.code) ? keyInput(virtualKey(key.code)!, key.scan, flags) : keyInput(0, key.scan, flags | KEY.scancode)]);
    },
    button(button, down) {
      if (refuses(WindowFromPoint(pointer()))) throw new Error(BLOCKED);
      const swapped = GetSystemMetrics(SM_SWAPBUTTON) !== 0;
      const physical = swapped && button !== 'middle' ? (button === 'left' ? 'right' : 'left') : button;
      mouse(BUTTON_FLAGS[physical][down ? 0 : 1]);
    },
    moveTo(x, y) {
      const left = GetSystemMetrics(SM_VIRTUAL_SCREEN.x);
      const top = GetSystemMetrics(SM_VIRTUAL_SCREEN.y);
      mouse(
        MOUSE.move | MOUSE.absolute | MOUSE.virtualDesk,
        toAbsolute(x, left, GetSystemMetrics(SM_VIRTUAL_SCREEN.width)),
        toAbsolute(y, top, GetSystemMetrics(SM_VIRTUAL_SCREEN.height)),
      );
    },
    moveBy: (dx, dy) => mouse(MOUSE.move, dx, dy),
    wheel(dx, dy) {
      if (refuses(WindowFromPoint(pointer()))) throw new Error(BLOCKED);
      // Windows counts a wheel turned away from the person as positive, which is the opposite of dy.
      if (dy) mouse(MOUSE.wheel, 0, 0, Math.round(-dy * WHEEL_DELTA));
      if (dx) mouse(MOUSE.hwheel, 0, 0, Math.round(dx * WHEEL_DELTA));
    },
    type(char) {
      if (refuses(GetForegroundWindow())) throw new Error(BLOCKED);
      const units = Array.from({ length: char.length }, (_, i) => char.charCodeAt(i));
      send(units.flatMap((unit) => [keyInput(0, unit, KEY.unicode), keyInput(0, unit, KEY.unicode | KEY.up)]));
    },
    pointer,
    isDown(key) {
      const vk = virtualKey(key.code);
      return vk !== undefined && (GetAsyncKeyState(vk) & 0x8000) !== 0;
    },
    triggers: (key, hotkey) => triggers(key, hotkey, (scan) => MapVirtualKeyEx(scan, MAPVK_VSC_TO_VK_EX, activeLayout())),
    keyFromHook(hook) {
      const vk = LAYOUT_KEYS_BY_HOOK.get(hook);
      if (vk === undefined) return keyByHook(hook);
      const scan = MapVirtualKeyEx(vk, MAPVK_VK_TO_VSC_EX, activeLayout());
      return keyByScan(scan) ?? keyByHook(hook);
    },
    close() {},
  };
}

/** For calls that older Windows versions do not have. */
function optional(call: () => void): void {
  try {
    call();
  } catch {
    // Playback still works, only less precisely.
  }
}
