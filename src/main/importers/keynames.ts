import { KEYS, MODIFIER_CODES } from '../../shared/keys';

/** Windows virtual key numbers. */
const VK: Record<number, string> = {
  0x08: 'Backspace', 0x09: 'Tab', 0x0d: 'Enter', 0x10: 'ShiftLeft', 0x11: 'ControlLeft', 0x12: 'AltLeft', 0x14: 'CapsLock', 0x1b: 'Escape',
  0x20: 'Space', 0x21: 'PageUp', 0x22: 'PageDown', 0x23: 'End', 0x24: 'Home', 0x25: 'ArrowLeft', 0x26: 'ArrowUp', 0x27: 'ArrowRight',
  0x28: 'ArrowDown', 0x2c: 'PrintScreen', 0x2d: 'Insert', 0x2e: 'Delete', 0x5b: 'MetaLeft', 0x5c: 'MetaRight',
  0x6a: 'NumpadMultiply', 0x6b: 'NumpadAdd', 0x6d: 'NumpadSubtract', 0x6e: 'NumpadDecimal', 0x6f: 'NumpadDivide', 0x90: 'NumLock', 0x91: 'ScrollLock',
  0xa0: 'ShiftLeft', 0xa1: 'ShiftRight', 0xa2: 'ControlLeft', 0xa3: 'ControlRight', 0xa4: 'AltLeft', 0xa5: 'AltRight',
  0xba: 'Semicolon', 0xbb: 'Equal', 0xbc: 'Comma', 0xbd: 'Minus', 0xbe: 'Period', 0xbf: 'Slash', 0xc0: 'Backquote',
  0xdb: 'BracketLeft', 0xdc: 'Backslash', 0xdd: 'BracketRight', 0xde: 'Quote',
};
for (let i = 0; i < 10; i++) { VK[0x30 + i] = `Digit${i}`; VK[0x60 + i] = `Numpad${i}`; }
for (let i = 0; i < 26; i++) VK[0x41 + i] = `Key${String.fromCharCode(65 + i)}`;
for (let i = 1; i <= 12; i++) VK[0x6f + i] = `F${i}`;

const byScan = new Map(KEYS.map((k) => [k.scan | (k.ext ? 0x100 : 0), k.code]));
const codeByScan = (scan: number, extended: boolean): string | undefined => byScan.get(scan | (extended ? 0x100 : 0));

/**
 * The key a recorded message stands for. Scan codes name the physical key on any keyboard layout,
 * but navigation and lock keys share theirs with the number pad, so the virtual key decides there.
 */
export function codeByMessage(vk: number, scan: number, extended: boolean): string | undefined {
  // Browser, volume and media keys reuse the scan codes of letters. Typed text (0xe7) puts part of the character there.
  if (!vk || vk === 0xff || vk === 0xe7 || (vk >= 0xa6 && vk <= 0xb7)) return undefined;
  const named = VK[vk];
  const shared = (vk >= 0x21 && vk <= 0x2e) || vk === 0x90 || vk === 0x91 || (vk >= 0xa0 && vk <= 0xa5);
  if (shared || !scan) return named;
  return codeByScan(scan, extended) ?? named;
}

export interface CharKey { code: string; shift: boolean }

/** Characters on a US keyboard. */
const chars = new Map<string, CharKey>([[' ', { code: 'Space', shift: false }]]);
for (const { code, label, ext } of KEYS) {
  if (label.length === 1 && !ext) chars.set(label.toLowerCase(), { code, shift: false });
}
const SHIFTED = { '~': '`', '!': '1', '@': '2', '#': '3', $: '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0', _: '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '<': ',', '>': '.', '?': '/' };
for (const [shifted, plain] of Object.entries(SHIFTED)) chars.set(shifted, { code: chars.get(plain)!.code, shift: true });
for (let i = 0; i < 26; i++) chars.set(String.fromCharCode(65 + i), { code: `Key${String.fromCharCode(65 + i)}`, shift: true });

export const keyForChar = (char: string): CharKey | undefined => chars.get(char);

/** AutoHotkey key names, lower case. */
const NAMES = new Map(Object.entries({
  enter: 'Enter', return: 'Enter', escape: 'Escape', esc: 'Escape', space: 'Space', tab: 'Tab', backspace: 'Backspace', bs: 'Backspace',
  delete: 'Delete', del: 'Delete', insert: 'Insert', ins: 'Insert', home: 'Home', end: 'End', pgup: 'PageUp', pageup: 'PageUp', pgdn: 'PageDown', pagedown: 'PageDown',
  up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', printscreen: 'PrintScreen',
  capslock: 'CapsLock', scrolllock: 'ScrollLock', numlock: 'NumLock',
  ctrl: 'ControlLeft', control: 'ControlLeft', lctrl: 'ControlLeft', lcontrol: 'ControlLeft', rctrl: 'ControlRight', rcontrol: 'ControlRight',
  shift: 'ShiftLeft', lshift: 'ShiftLeft', rshift: 'ShiftRight', alt: 'AltLeft', lalt: 'AltLeft', ralt: 'AltRight', altgr: 'AltRight',
  win: 'MetaLeft', lwin: 'MetaLeft', rwin: 'MetaRight',
  numpaddot: 'NumpadDecimal', numpadenter: 'NumpadEnter', numpadmult: 'NumpadMultiply', numpaddiv: 'NumpadDivide', numpadadd: 'NumpadAdd', numpadsub: 'NumpadSubtract',
  numpaddel: 'NumpadDecimal', numpadins: 'Numpad0', numpadclear: 'Numpad5', numpadup: 'Numpad8', numpaddown: 'Numpad2', numpadleft: 'Numpad4', numpadright: 'Numpad6',
  numpadhome: 'Numpad7', numpadend: 'Numpad1', numpadpgup: 'Numpad9', numpadpgdn: 'Numpad3',
}));
for (let i = 0; i < 10; i++) NAMES.set(`numpad${i}`, `Numpad${i}`);
for (let i = 1; i <= 12; i++) NAMES.set(`f${i}`, `F${i}`);

/** Real AutoHotkey keys Frostkey has no step for. Known, so messages can say so. */
const OTHER_KEYS = /^(f1[3-9]|f2[0-4]|pause|break|ctrlbreak|appskey|sleep|help|browser_\w+|volume_\w+|media_\w+|launch_\w+|\d*joy\w+|xbutton[12]|[lrm]button|wheel(up|down|left|right))$/;

/** Finds an AutoHotkey key name, a vk or sc number, or a single character. */
export function keyByName(name: string): CharKey | undefined {
  if (Array.from(name).length === 1) return keyForChar(name);
  const lower = name.toLowerCase();
  const code = NAMES.get(lower);
  if (code) return { code, shift: false };
  const number = /^(?:vk([0-9a-f]{1,2}))?(?:sc([0-9a-f]{1,3}))?$/.exec(lower);
  if (!number || (!number[1] && !number[2])) return undefined;
  const byNumber = (number[2] && byScan.get(parseInt(number[2], 16))) || (number[1] && VK[parseInt(number[1], 16)]);
  return byNumber ? { code: byNumber, shift: false } : undefined;
}
export const isKeyName = (name: string): boolean => !!keyByName(name) || OTHER_KEYS.test(name.toLowerCase());

export type Modifier = 'ctrl' | 'shift' | 'alt' | 'meta';
export const MODIFIER_KEY: Record<Modifier, string> = { ctrl: 'ControlLeft', shift: 'ShiftLeft', alt: 'AltLeft', meta: 'MetaLeft' };
export const MODIFIER_SIGN: Record<string, Modifier> = { '^': 'ctrl', '+': 'shift', '!': 'alt', '#': 'meta' };

/** Which modifier a key acts as, e.g. shift for ShiftRight. */
export function modifierOf(code: string): Modifier | undefined {
  if (!MODIFIER_CODES.has(code)) return undefined;
  return code.startsWith('Control') ? 'ctrl' : code.startsWith('Shift') ? 'shift' : code.startsWith('Alt') ? 'alt' : 'meta';
}
