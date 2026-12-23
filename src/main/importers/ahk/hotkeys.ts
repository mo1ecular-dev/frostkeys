import type { Hotkey } from '../../../shared/types';
import { isKeyName, keyByName, MODIFIER_SIGN, modifierOf } from '../keynames';

const MAX_LABEL = 80;

/** Splits "^!e::Send x" into its hotkey and the rest, or returns null when the line is not a hotkey. */
export function splitHotkey(line: string): { keys: string; rest: string } | null {
  const at = line.indexOf('::', 1);
  if (at < 0 || at > MAX_LABEL) return null;
  const keys = line.slice(0, at).trim();
  const parts = keys.replace(/ up$/i, '').split(' & ');
  if (parts.length > 2 || !parts.every((p) => isPlausible(stripSigns(p.trim()).name))) return null;
  return { keys, rest: line.slice(at + 2).trim() };
}
const isPlausible = (name: string): boolean => isKeyName(name) || /^\w+$/.test(name);

/** Splits ":*:btw::by the way" into the typed shortcut and its replacement. */
export function splitHotstring(line: string): { options: string; trigger: string; rest: string } | null {
  if (line[0] !== ':') return null;
  const optionsEnd = line.indexOf(':', 1);
  const end = optionsEnd < 0 ? -1 : line.indexOf('::', optionsEnd + 2);
  if (end < 0 || optionsEnd > 40) return null;
  return { options: line.slice(1, optionsEnd).toLowerCase(), trigger: line.slice(optionsEnd + 1, end), rest: line.slice(end + 2).trim() };
}

function stripSigns(spec: string): { name: string; mods: string[] } {
  const mods: string[] = [];
  let i = 0;
  while (i < spec.length - 1) {
    const c = spec[i]!;
    const sided = c === '<' || c === '>';
    if (!'^!+#*~$'.includes(c) && !(sided && spec[i + 1]! in MODIFIER_SIGN && i + 2 < spec.length)) break;
    const mod = MODIFIER_SIGN[c];
    if (mod) mods.push(mod);
    i++;
  }
  const name = spec.slice(i);
  return { name: name.length === 2 && name[0] === '`' ? name[1]! : name, mods };
}

interface ReadHotkey {
  hotkey: Hotkey | null;
  /** Why the hotkey is missing or behaves differently. */
  note: string | null;
}

export function readHotkey(keys: string): ReadHotkey {
  const onRelease = / up$/i.test(keys);
  const parts = keys.replace(/ up$/i, '').split(' & ').map((p) => stripSigns(p.trim()));
  const main = parts.at(-1)!;
  const mods = new Set(main.mods);
  if (parts.length === 2) {
    const first = keyByName(parts[0]!.name);
    const mod = first && modifierOf(first.code);
    if (!mod) return { hotkey: null, note: `Frostkey can't use "${keys}" as a hotkey, because only Ctrl, Alt, Shift and Win can be combined with another key. The macro was added without one.` };
    mods.add(mod);
  }
  const key = keyByName(main.name);
  if (!key) return { hotkey: null, note: `Frostkey can't use "${keys}" as a hotkey. The macro was added without one.` };
  if (key.shift) mods.add('shift');
  return {
    hotkey: { code: key.code, ctrl: mods.has('ctrl'), alt: mods.has('alt'), shift: mods.has('shift'), meta: mods.has('meta') },
    note: onRelease ? 'This hotkey reacted to letting the key go. In Frostkey it reacts to pressing it.' : null,
  };
}
