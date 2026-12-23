/**
 * Loaded before anything else when the checks run under Wine, never on Windows. It makes up for two gaps in Wine 9:
 * 1. Wine reads a fifth and sixth argument from the stack even for calls that have fewer. koffi calls from a small
 *    stack of its own that ends right there, so Wine hangs. Unused extra arguments make the stack long enough.
 * 2. SendInput does not look up which key a scan code belongs to. Windows does, so that is done here.
 */
import koffi from 'koffi';

const EXTRA = 8;
const SCANCODE = 0x8;
const EXTENDED = 0x1;
const MAPVK_VSC_TO_VK_EX = 3;
/** Wine's own lookup is wrong for these: Num *, Num /, right Ctrl, right Alt. */
const CORRECTED = { 0x37: 0x6a, 0xe035: 0x6f, 0xe01d: 0xa3, 0xe038: 0xa5 };

const load = koffi.load;
koffi.load = (name) => {
  const library = load(name);
  return {
    func(...definition) {
      const label = definition.length === 1 ? definition[0] : definition[1];
      if (definition.length === 1) definition[0] = pad(definition[0]);
      else definition.push([...definition.pop(), ...Array(EXTRA).fill('int64')]);
      const native = library.func(...definition);
      const call = (...args) => native(...args, ...Array(EXTRA).fill(0));
      return label === 'SendInput' ? (count, inputs, size) => call(count, inputs.map(withVirtualKey), size) : call;
    },
  };
};

function pad(prototype) {
  const end = prototype.lastIndexOf(')');
  const open = prototype.lastIndexOf('(', end);
  const own = prototype.slice(open + 1, end).trim();
  const extra = Array.from({ length: EXTRA }, (_, i) => `int64 extra${i}`);
  return `${prototype.slice(0, open)}(${[...(own ? [own] : []), ...extra].join(', ')})`;
}

const user32 = koffi.load('user32.dll');
const MapVirtualKeyEx = user32.func('uint32 __stdcall MapVirtualKeyExW(uint32 code, uint32 type, void *layout)');
const GetKeyboardLayout = user32.func('void *__stdcall GetKeyboardLayout(uint32 thread)');

function withVirtualKey(input) {
  const { ki } = input.u;
  if (!ki || !(ki.dwFlags & SCANCODE)) return input;
  const scan = ki.wScan | (ki.dwFlags & EXTENDED ? 0xe000 : 0);
  const wVk = CORRECTED[scan] ?? MapVirtualKeyEx(scan, MAPVK_VSC_TO_VK_EX, GetKeyboardLayout(0));
  return { ...input, u: { ki: { ...ki, wVk } } };
}
