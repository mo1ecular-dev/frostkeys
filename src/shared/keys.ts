/**
 * One row per physical key. `code` is the DOM KeyboardEvent.code value and is the
 * canonical name used everywhere in Frostkey (saved macros, hotkeys, MCP tools).
 *
 * scan:  PC scan code set 1. `ext` marks keys sent with the 0xE0 prefix.
 * evdev: Linux input keycode. The X11 keycode is evdev + 8.
 * hook:  uiohook-napi keycode.
 * accel: Electron accelerator name, or null when Electron cannot bind the key.
 */
export interface KeyDef {
  code: string;
  label: string;
  scan: number;
  ext: boolean;
  evdev: number;
  hook: number;
  accel: string | null;
}

type Row = [code: string, label: string, scan: number, ext: 0 | 1, evdev: number, hook: number, accel: string | null];

const rows: Row[] = [
  ['Escape', 'Esc', 0x01, 0, 1, 1, 'Escape'],
  ['Digit1', '1', 0x02, 0, 2, 2, '1'],
  ['Digit2', '2', 0x03, 0, 3, 3, '2'],
  ['Digit3', '3', 0x04, 0, 4, 4, '3'],
  ['Digit4', '4', 0x05, 0, 5, 5, '4'],
  ['Digit5', '5', 0x06, 0, 6, 6, '5'],
  ['Digit6', '6', 0x07, 0, 7, 7, '6'],
  ['Digit7', '7', 0x08, 0, 8, 8, '7'],
  ['Digit8', '8', 0x09, 0, 9, 9, '8'],
  ['Digit9', '9', 0x0a, 0, 10, 10, '9'],
  ['Digit0', '0', 0x0b, 0, 11, 11, '0'],
  ['Minus', '-', 0x0c, 0, 12, 12, '-'],
  ['Equal', '=', 0x0d, 0, 13, 13, '='],
  ['Backspace', 'Backspace', 0x0e, 0, 14, 14, 'Backspace'],
  ['Tab', 'Tab', 0x0f, 0, 15, 15, 'Tab'],
  ['KeyQ', 'Q', 0x10, 0, 16, 16, 'Q'],
  ['KeyW', 'W', 0x11, 0, 17, 17, 'W'],
  ['KeyE', 'E', 0x12, 0, 18, 18, 'E'],
  ['KeyR', 'R', 0x13, 0, 19, 19, 'R'],
  ['KeyT', 'T', 0x14, 0, 20, 20, 'T'],
  ['KeyY', 'Y', 0x15, 0, 21, 21, 'Y'],
  ['KeyU', 'U', 0x16, 0, 22, 22, 'U'],
  ['KeyI', 'I', 0x17, 0, 23, 23, 'I'],
  ['KeyO', 'O', 0x18, 0, 24, 24, 'O'],
  ['KeyP', 'P', 0x19, 0, 25, 25, 'P'],
  ['BracketLeft', '[', 0x1a, 0, 26, 26, '['],
  ['BracketRight', ']', 0x1b, 0, 27, 27, ']'],
  ['Enter', 'Enter', 0x1c, 0, 28, 28, 'Return'],
  ['ControlLeft', 'Left Ctrl', 0x1d, 0, 29, 29, null],
  ['KeyA', 'A', 0x1e, 0, 30, 30, 'A'],
  ['KeyS', 'S', 0x1f, 0, 31, 31, 'S'],
  ['KeyD', 'D', 0x20, 0, 32, 32, 'D'],
  ['KeyF', 'F', 0x21, 0, 33, 33, 'F'],
  ['KeyG', 'G', 0x22, 0, 34, 34, 'G'],
  ['KeyH', 'H', 0x23, 0, 35, 35, 'H'],
  ['KeyJ', 'J', 0x24, 0, 36, 36, 'J'],
  ['KeyK', 'K', 0x25, 0, 37, 37, 'K'],
  ['KeyL', 'L', 0x26, 0, 38, 38, 'L'],
  ['Semicolon', ';', 0x27, 0, 39, 39, ';'],
  ['Quote', "'", 0x28, 0, 40, 40, "'"],
  ['Backquote', '`', 0x29, 0, 41, 41, '`'],
  ['ShiftLeft', 'Left Shift', 0x2a, 0, 42, 42, null],
  ['Backslash', '\\', 0x2b, 0, 43, 43, '\\'],
  ['KeyZ', 'Z', 0x2c, 0, 44, 44, 'Z'],
  ['KeyX', 'X', 0x2d, 0, 45, 45, 'X'],
  ['KeyC', 'C', 0x2e, 0, 46, 46, 'C'],
  ['KeyV', 'V', 0x2f, 0, 47, 47, 'V'],
  ['KeyB', 'B', 0x30, 0, 48, 48, 'B'],
  ['KeyN', 'N', 0x31, 0, 49, 49, 'N'],
  ['KeyM', 'M', 0x32, 0, 50, 50, 'M'],
  ['Comma', ',', 0x33, 0, 51, 51, ','],
  ['Period', '.', 0x34, 0, 52, 52, '.'],
  ['Slash', '/', 0x35, 0, 53, 53, '/'],
  ['ShiftRight', 'Right Shift', 0x36, 0, 54, 54, null],
  ['NumpadMultiply', 'Num *', 0x37, 0, 55, 55, 'nummult'],
  ['AltLeft', 'Left Alt', 0x38, 0, 56, 56, null],
  ['Space', 'Space', 0x39, 0, 57, 57, 'Space'],
  ['CapsLock', 'Caps Lock', 0x3a, 0, 58, 58, 'Capslock'],
  ['F1', 'F1', 0x3b, 0, 59, 59, 'F1'],
  ['F2', 'F2', 0x3c, 0, 60, 60, 'F2'],
  ['F3', 'F3', 0x3d, 0, 61, 61, 'F3'],
  ['F4', 'F4', 0x3e, 0, 62, 62, 'F4'],
  ['F5', 'F5', 0x3f, 0, 63, 63, 'F5'],
  ['F6', 'F6', 0x40, 0, 64, 64, 'F6'],
  ['F7', 'F7', 0x41, 0, 65, 65, 'F7'],
  ['F8', 'F8', 0x42, 0, 66, 66, 'F8'],
  ['F9', 'F9', 0x43, 0, 67, 67, 'F9'],
  ['F10', 'F10', 0x44, 0, 68, 68, 'F10'],
  ['NumLock', 'Num Lock', 0x45, 1, 69, 69, 'Numlock'],
  ['ScrollLock', 'Scroll Lock', 0x46, 0, 70, 70, 'Scrolllock'],
  ['Numpad7', 'Num 7', 0x47, 0, 71, 71, 'num7'],
  ['Numpad8', 'Num 8', 0x48, 0, 72, 72, 'num8'],
  ['Numpad9', 'Num 9', 0x49, 0, 73, 73, 'num9'],
  ['NumpadSubtract', 'Num -', 0x4a, 0, 74, 74, 'numsub'],
  ['Numpad4', 'Num 4', 0x4b, 0, 75, 75, 'num4'],
  ['Numpad5', 'Num 5', 0x4c, 0, 76, 76, 'num5'],
  ['Numpad6', 'Num 6', 0x4d, 0, 77, 77, 'num6'],
  ['NumpadAdd', 'Num +', 0x4e, 0, 78, 78, 'numadd'],
  ['Numpad1', 'Num 1', 0x4f, 0, 79, 79, 'num1'],
  ['Numpad2', 'Num 2', 0x50, 0, 80, 80, 'num2'],
  ['Numpad3', 'Num 3', 0x51, 0, 81, 81, 'num3'],
  ['Numpad0', 'Num 0', 0x52, 0, 82, 82, 'num0'],
  ['NumpadDecimal', 'Num .', 0x53, 0, 83, 83, 'numdec'],
  // The extra key beside the left Shift on European keyboards.
  ['IntlBackslash', 'Intl \\', 0x56, 0, 86, 3654, null],
  ['F11', 'F11', 0x57, 0, 87, 87, 'F11'],
  ['F12', 'F12', 0x58, 0, 88, 88, 'F12'],
  ['NumpadEnter', 'Num Enter', 0x1c, 1, 96, 3612, null],
  ['ControlRight', 'Right Ctrl', 0x1d, 1, 97, 3613, null],
  ['NumpadDivide', 'Num /', 0x35, 1, 98, 3637, 'numdiv'],
  ['PrintScreen', 'Print Screen', 0x37, 1, 99, 3639, 'PrintScreen'],
  ['AltRight', 'Right Alt', 0x38, 1, 100, 3640, null],
  ['Home', 'Home', 0x47, 1, 102, 3655, 'Home'],
  ['ArrowUp', 'Up', 0x48, 1, 103, 57416, 'Up'],
  ['PageUp', 'Page Up', 0x49, 1, 104, 3657, 'PageUp'],
  ['ArrowLeft', 'Left', 0x4b, 1, 105, 57419, 'Left'],
  ['ArrowRight', 'Right', 0x4d, 1, 106, 57421, 'Right'],
  ['End', 'End', 0x4f, 1, 107, 3663, 'End'],
  ['ArrowDown', 'Down', 0x50, 1, 108, 57424, 'Down'],
  ['PageDown', 'Page Down', 0x51, 1, 109, 3665, 'PageDown'],
  ['Insert', 'Insert', 0x52, 1, 110, 3666, 'Insert'],
  ['Delete', 'Delete', 0x53, 1, 111, 3667, 'Delete'],
  ['MetaLeft', 'Left Win', 0x5b, 1, 125, 3675, null],
  ['MetaRight', 'Right Win', 0x5c, 1, 126, 3676, null],
  ['ContextMenu', 'Menu', 0x5d, 1, 127, 3677, null],
  ['Pause', 'Pause', 0x45, 0, 119, 3653, null],
];

export const KEYS: readonly KeyDef[] = rows.map(([code, label, scan, ext, evdev, hook, accel]) => ({
  code,
  label,
  scan,
  ext: ext === 1,
  evdev,
  hook,
  accel,
}));

const byCode = new Map(KEYS.map((k) => [k.code, k]));
const byHook = new Map(KEYS.map((k) => [k.hook, k]));
// uiohook reports numpad navigation keys separately when Num Lock is off.
const HOOK_ALIASES: Record<number, string> = {
  60999: 'Numpad7', 61000: 'Numpad8', 61001: 'Numpad9', 61003: 'Numpad4', 61005: 'Numpad6',
  57420: 'Numpad5', 61004: 'Numpad5',
  61007: 'Numpad1', 61008: 'Numpad2', 61009: 'Numpad3', 61010: 'Numpad0', 61011: 'NumpadDecimal',
};

export const keyByCode = (code: string): KeyDef | undefined => byCode.get(code);
export const keyByHook = (hook: number): KeyDef | undefined =>
  byHook.get(hook) ?? byCode.get(HOOK_ALIASES[hook] ?? '');
export const keyLabel = (code: string): string => byCode.get(code)?.label ?? code;

export const MODIFIER_CODES = new Set([
  'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight',
]);
