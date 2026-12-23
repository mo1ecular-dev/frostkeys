import { KEYS, keyByCode } from '../../shared/keys';
import type { Hotkey } from '../../shared/types';

/** Everyday names people and Claude use for keys, on top of the codes and labels in keys.ts. */
const ALIASES: Record<string, string> = {
  ctrl: 'ControlLeft', control: 'ControlLeft', lctrl: 'ControlLeft', leftcontrol: 'ControlLeft',
  rctrl: 'ControlRight', rightcontrol: 'ControlRight',
  shift: 'ShiftLeft', lshift: 'ShiftLeft', rshift: 'ShiftRight',
  alt: 'AltLeft', option: 'AltLeft', lalt: 'AltLeft', ralt: 'AltRight', altgr: 'AltRight',
  win: 'MetaLeft', windows: 'MetaLeft', meta: 'MetaLeft', cmd: 'MetaLeft', command: 'MetaLeft', super: 'MetaLeft',
  return: 'Enter', ' ': 'Space', spacebar: 'Space', esc: 'Escape', del: 'Delete', ins: 'Insert',
  back: 'Backspace', bksp: 'Backspace', caps: 'CapsLock', pgup: 'PageUp', pgdn: 'PageDown', pgdown: 'PageDown',
  prtsc: 'PrintScreen', print: 'PrintScreen', '+': 'Equal', plus: 'Equal', equals: 'Equal', tilde: 'Backquote',
  backtick: 'Backquote', dot: 'Period', apostrophe: 'Quote', dash: 'Minus', hyphen: 'Minus',
  numplus: 'NumpadAdd', numminus: 'NumpadSubtract',
};

/** "Page Up", "page_up" and "page-up" are the same key. A lone or final "-" is a key of its own. */
const canon = (name: string): string => (name.length === 1 ? name : name.trim().replace(/[\s_-]+(?=.)/g, '')).toLowerCase();

const byName = new Map<string, string>();
for (const k of KEYS) for (const name of [k.accel, k.label, k.code]) if (name) byName.set(canon(name), k.code);
for (const k of KEYS) if (k.label.startsWith('Num ')) byName.set(canon(k.label.replace('Num', 'Numpad')), k.code);
for (const [name, code] of Object.entries(ALIASES)) byName.set(name, code);

/** Turns a key name into its KeyboardEvent.code, or throws a sentence that says what to do instead. */
export function toKeyCode(name: string): string {
  if (keyByCode(name)) return name;
  const code = byName.get(canon(name));
  if (code) return code;
  if (/mouse|click|^[lrm]mb$/i.test(name)) throw new Error(`"${name}" is a mouse button. Use a click step for it.`);
  if (/.\s*\+\s*./.test(name)) {
    throw new Error(`"${name}" is more than one key. Press the first one with action "down", tap the last one, then let go with action "up".`);
  }
  throw new Error(`Unknown key "${name}". Use a name such as E, 5, Enter, Space, Up, F6 or Ctrl. The list_keys tool shows them all.`);
}

const MODIFIER = /^\s*(ctrl|control|alt|option|shift|win|windows|meta|cmd|command|super)\s*\+\s*(?=\S)/i;

/** Reads hotkeys such as "F6" or "Ctrl + Alt + K". */
export function parseHotkey(text: string): Hotkey {
  const hotkey: Hotkey = { code: '', ctrl: false, alt: false, shift: false, meta: false };
  let rest = text;
  for (let m = MODIFIER.exec(rest); m; m = MODIFIER.exec(rest)) {
    const name = m[1]!.toLowerCase();
    if (name === 'ctrl' || name === 'control') hotkey.ctrl = true;
    else if (name === 'alt' || name === 'option') hotkey.alt = true;
    else if (name === 'shift') hotkey.shift = true;
    else hotkey.meta = true;
    rest = rest.slice(m[0].length);
  }
  hotkey.code = toKeyCode(rest.trim() || rest);
  return hotkey;
}
