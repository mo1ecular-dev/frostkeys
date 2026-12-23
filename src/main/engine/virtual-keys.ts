import { KEYS, keyByCode, type KeyDef } from '../../shared/keys';

const NAMED: Record<string, number> = {
  Escape: 0x1b, Minus: 0xbd, Equal: 0xbb, Backspace: 0x08, Tab: 0x09, BracketLeft: 0xdb, BracketRight: 0xdd,
  Enter: 0x0d, NumpadEnter: 0x0d, ControlLeft: 0xa2, ControlRight: 0xa3, ShiftLeft: 0xa0, ShiftRight: 0xa1,
  AltLeft: 0xa4, AltRight: 0xa5, MetaLeft: 0x5b, MetaRight: 0x5c, Semicolon: 0xba, Quote: 0xde, Backquote: 0xc0,
  Backslash: 0xdc, IntlBackslash: 0xe2, Comma: 0xbc, Period: 0xbe, Slash: 0xbf, Space: 0x20, CapsLock: 0x14,
  NumLock: 0x90, ScrollLock: 0x91, Pause: 0x13, PrintScreen: 0x2c, ContextMenu: 0x5d,
  Insert: 0x2d, Delete: 0x2e, Home: 0x24, End: 0x23, PageUp: 0x21, PageDown: 0x22,
  ArrowLeft: 0x25, ArrowUp: 0x26, ArrowRight: 0x27, ArrowDown: 0x28,
  NumpadMultiply: 0x6a, NumpadAdd: 0x6b, NumpadSubtract: 0x6d, NumpadDecimal: 0x6e, NumpadDivide: 0x6f,
};

/** Windows virtual key of a key on the US layout, which is also how system hotkeys name keys. */
export function virtualKey(code: string): number | undefined {
  const digitOrLetter = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(code);
  if (digitOrLetter) return (digitOrLetter[1] ?? digitOrLetter[2])!.charCodeAt(0);
  const numpad = /^Numpad([0-9])$/.exec(code);
  if (numpad) return 0x60 + Number(numpad[1]);
  const fn = /^F([0-9]{1,2})$/.exec(code);
  if (fn) return 0x6f + Number(fn[1]);
  return NAMED[code];
}

/** Keys whose virtual key moves around between layouts, for example A and Q on a French keyboard. */
const MOVES_WITH_LAYOUT = /^(Key[A-Z]|Digit[0-9]|Minus|Equal|Bracket(Left|Right)|Semicolon|Quote|Backquote|Backslash|IntlBackslash|Comma|Period|Slash)$/;

/** uiohook keycode 0x7d, reported for a key that only exists on some layouts (VK_OEM_8). */
const HOOK_OEM_8 = 0x7d;

/**
 * uiohook on Windows names keys by virtual key as if every keyboard were a US one.
 * This gives the virtual key back, so the real position can be looked up.
 */
export const LAYOUT_KEYS_BY_HOOK: ReadonlyMap<number, number> = new Map([
  [HOOK_OEM_8, 0xdf] as const,
  ...KEYS.filter((k) => MOVES_WITH_LAYOUT.test(k.code)).map((k) => [k.hook, virtualKey(k.code)!] as const),
]);

/**
 * Whether pressing `key` can set off a system hotkey on `hotkey`. That is not always the same key: there are two
 * Enter keys, and the numpad doubles as arrows, Home, End and so on, depending on Num Lock and Shift.
 * `virtualKeyAt` gives the virtual key that the active layout has at a scan code.
 */
export function triggers(key: KeyDef, hotkey: KeyDef, virtualKeyAt: (scan: number) => number): boolean {
  const wanted = virtualKey(hotkey.code);
  if (!LAYOUT_KEYS_BY_HOOK.has(key.hook) && virtualKey(key.code) === wanted) return true;
  return !key.ext && virtualKeyAt(key.scan) === wanted;
}

const byScan = new Map(KEYS.map((k) => [k.scan | (k.ext ? 0xe000 : 0), k]));
export const keyByScan = (scan: number) => byScan.get(scan);
export const requireKey = (code: string) => {
  const key = keyByCode(code);
  if (!key) throw new Error(`Frostkey does not know the key "${code}".`);
  return key;
};
