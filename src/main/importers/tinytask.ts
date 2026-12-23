import { newId } from '../../shared/macro';
import { LIMITS } from '../../shared/schema';
import type { MouseButton, Step } from '../../shared/types';
import { codeByMessage } from './keynames';
import type { Notes } from './notes';

/**
 * TinyTask does not document its files. This reads them as the EVENTMSG structures a Windows
 * journal hook records: message, paramL, paramH, time and a 32-bit window handle, 20 bytes each.
 * Keys: paramL holds the virtual key, then the scan code. Bit 15 of paramH, or of paramL, marks extended keys.
 * Mouse: paramL is x and paramH is y, in screen pixels.
 */
const RECORD_BYTES = 20;
const KEY_DOWN = new Set([0x100, 0x104]);
const KEY_UP = new Set([0x101, 0x105]);
const MOUSE_MOVE = 0x200;
const WHEEL = 0x20a;
const WHEEL_SIDEWAYS = 0x20e;
const BUTTONS: Record<number, { button: MouseButton; down: boolean }> = {
  0x201: { button: 'left', down: true }, 0x202: { button: 'left', down: false }, 0x203: { button: 'left', down: true },
  0x204: { button: 'right', down: true }, 0x205: { button: 'right', down: false }, 0x206: { button: 'right', down: true },
  0x207: { button: 'middle', down: true }, 0x208: { button: 'middle', down: false }, 0x209: { button: 'middle', down: true },
};
const SIDE_BUTTONS = new Set([0x20b, 0x20c, 0x20d]);

/** Movements this close to a press still count as a click in place. */
const CLICK_SLOP_PX = 3;
/** Shorter gaps are carried over to the next pause instead of making a step each. */
const SMALL_GAP_MS = 10;
/** A pointer that rests this long starts a new trail. */
const TRAIL_BREAK_MS = 400;
/** Points closer together than this add nothing you can see. */
const POINT_GAP_MS = 8;
const COORD_LIMIT = 100_000;

type Input =
  | { t: number; type: 'key'; code: string; down: boolean }
  | { t: number; type: 'button'; button: MouseButton; down: boolean; x: number; y: number }
  | { t: number; type: 'move'; x: number; y: number }
  | { t: number; type: 'wheel'; dx: number; dy: number };

export function readTinyTask(bytes: Uint8Array, notes: Notes): Step[] | null {
  const inputs = readInputs(bytes, notes);
  if (!inputs) return null;
  const steps = toSteps(balance(inputs));
  if (!steps.length) notes.add('The recording is empty.');
  else notes.add('TinyTask does not document its files, so this recording was read as closely as possible. Check the steps before you use the macro.');
  return steps;
}

/** null when the bytes are not clearly such a recording. */
function readInputs(bytes: Uint8Array, notes: Notes): Input[] | null {
  if (!bytes.length || bytes.length % RECORD_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const inputs: Input[] = [];
  const ignored = { keys: false, side: false, wheel: false };
  let last = view.getUint32(12, true);
  let t = 0;
  for (let at = 0; at < bytes.length; at += RECORD_BYTES) {
    const message = view.getUint32(at, true);
    const paramL = view.getUint32(at + 4, true);
    const paramH = view.getUint32(at + 8, true);
    const time = view.getUint32(at + 12, true);
    // The Windows clock wraps around after 49 days, so only the difference counts.
    const gap = (time - last) >>> 0;
    if (gap > LIMITS.waitMs) return null;
    last = time;
    t += gap;

    if (KEY_DOWN.has(message) || KEY_UP.has(message)) {
      const vk = paramL & 0xff;
      const scanByte = (paramL >> 8) & 0xff;
      const extended = (paramH & 0x8000) !== 0 || (scanByte & 0x80) !== 0;
      const code = codeByMessage(vk, scanByte & 0x7f, extended);
      if (code) inputs.push({ t, type: 'key', code, down: KEY_DOWN.has(message) });
      else ignored.keys = true;
      continue;
    }
    const button = BUTTONS[message];
    if (button || message === MOUSE_MOVE) {
      const x = paramL | 0;
      const y = paramH | 0;
      if (Math.abs(x) > COORD_LIMIT || Math.abs(y) > COORD_LIMIT) return null;
      inputs.push(button ? { t, type: 'button', ...button, x, y } : { t, type: 'move', x, y });
    } else if (message === WHEEL || message === WHEEL_SIDEWAYS) {
      const notches = wheelNotches(paramL, paramH);
      // Windows counts turning away from you as positive, Frostkey counts scrolling down.
      if (!notches) ignored.wheel = true;
      else inputs.push({ t, type: 'wheel', dx: message === WHEEL_SIDEWAYS ? notches : 0, dy: message === WHEEL ? -notches : 0 });
    } else if (SIDE_BUTTONS.has(message)) {
      ignored.side = true;
    } else {
      return null;
    }
  }
  if (ignored.keys) notes.add("Some keys in the recording aren't available in Frostkey, so they were left out.");
  if (ignored.side) notes.add("Frostkey can't press the side buttons of a mouse, so those clicks were left out.");
  if (ignored.wheel) notes.add("Some scrolling couldn't be read, so it was left out.");
  return inputs;
}

/** The wheel distance sits in the upper half of a parameter, always as a multiple of 120. */
function wheelNotches(paramL: number, paramH: number): number {
  for (const param of [paramL, paramH]) {
    const delta = param >> 16;
    if (delta && delta % 120 === 0) return delta / 120;
  }
  return 0;
}

/** Drops key repeats and releases without a press, and lets go of anything still held at the end. */
function balance(inputs: readonly Input[]): Input[] {
  const held = new Map<string, Input>();
  const out: Input[] = [];
  for (const input of inputs) {
    if (input.type === 'key' || input.type === 'button') {
      const name = input.type === 'key' ? input.code : input.button;
      if (input.down === held.has(name)) continue;
      if (input.down) held.set(name, input);
      else held.delete(name);
    }
    out.push(input);
  }
  const end = out.at(-1)?.t ?? 0;
  for (const input of held.values()) out.push({ ...input, t: end, down: false } as Input);
  return out;
}

function toSteps(inputs: readonly Input[]): Step[] {
  const steps: Step[] = [];
  /** Time already covered by the steps so far. */
  let clock = inputs[0]?.t ?? 0;
  const waitUntil = (t: number) => {
    if (t - clock < SMALL_GAP_MS) return;
    steps.push({ id: newId(), type: 'wait', ms: t - clock });
    clock = t;
  };

  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i]!;
    if (input.type === 'move') {
      let end = i + 1;
      while (end - i < LIMITS.pathPoints && inputs[end]?.type === 'move' && inputs[end]!.t - inputs[end - 1]!.t < TRAIL_BREAK_MS) end++;
      const trail = inputs.slice(i, end) as Extract<Input, { type: 'move' }>[];
      waitUntil(trail[0]!.t);
      if (trail.length === 1) {
        steps.push({ id: newId(), type: 'move', mode: 'absolute', x: trail[0]!.x, y: trail[0]!.y, durationMs: 0 });
        continue;
      }
      const points: [number, number, number][] = [];
      trail.forEach((p, n) => {
        const edge = n === 0 || n === trail.length - 1;
        if (!edge && p.t - clock < POINT_GAP_MS) return;
        points.push([Math.max(p.t - clock, 0), p.x, p.y]);
        clock = Math.max(p.t, clock);
      });
      steps.push({ id: newId(), type: 'path', points });
      i = end - 1;
      continue;
    }
    waitUntil(input.t);
    if (input.type === 'wheel') {
      const last = steps.at(-1);
      const sameWay = last?.type === 'scroll' && Math.sign(last.dy) === Math.sign(input.dy) && Math.sign(last.dx) === Math.sign(input.dx);
      if (sameWay && Math.abs(last.dy + input.dy) <= 1000 && Math.abs(last.dx + input.dx) <= 1000) {
        last.dx += input.dx;
        last.dy += input.dy;
      } else {
        steps.push({ id: newId(), type: 'scroll', dx: input.dx, dy: input.dy });
      }
      continue;
    }
    const release = input.down ? releaseOf(inputs, i) : -1;
    const holdMs = release < 0 ? 0 : Math.max(inputs[release]!.t - clock, 0);
    if (input.type === 'key') {
      steps.push({ id: newId(), type: 'key', code: input.code, action: release > 0 ? 'tap' : input.down ? 'down' : 'up', holdMs });
    } else {
      const { button, x, y } = input;
      steps.push({ id: newId(), type: 'click', button, action: release > 0 ? 'click' : input.down ? 'down' : 'up', at: { x, y }, holdMs });
    }
    if (release > 0) {
      clock += holdMs;
      i = release;
    }
  }
  return steps;
}

/** Index of the release when nothing else happens during a press, otherwise -1. */
function releaseOf(inputs: readonly Input[], from: number): number {
  const press = inputs[from]!;
  for (let i = from + 1; i < inputs.length; i++) {
    const next = inputs[i]!;
    if (press.type === 'key') return next.type === 'key' && next.code === press.code ? i : -1;
    if (press.type !== 'button' || next.type === 'key' || next.type === 'wheel') return -1;
    if (Math.abs(next.x - press.x) > CLICK_SLOP_PX || Math.abs(next.y - press.y) > CLICK_SLOP_PX) return -1;
    if (next.type === 'button') return next.button === press.button ? i : -1;
  }
  return -1;
}
