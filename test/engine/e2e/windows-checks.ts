/**
 * Checks the Windows side against the real system: positions, keys, typed text, timing, stopping and recording.
 * Bundled and started by wine.ts, and it runs the same way on a real Windows computer.
 * Usage: node windows-checks.mjs <player-worker.cjs> [fr]
 */
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import koffi from 'koffi';
import { createEngine } from '../../../src/main/engine';
import { createWindowsBackend } from '../../../src/main/engine/win32';
import { keyByCode } from '../../../src/shared/keys';
import { durationOf } from '../../../src/shared/macro';
import type { Hotkey, Step } from '../../../src/shared/types';
import { macro, step } from '../fakes';

let failures = 0;
function check(name: string, ok: boolean, detail: unknown = ''): void {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
function succeeds(action: () => unknown): boolean {
  try {
    action();
    return true;
  } catch {
    return false;
  }
}
const key = (code: string, action: 'tap' | 'down' | 'up', holdMs = 0) => step({ type: 'key', code, action, holdMs });
const brief = (steps: Step[]) => steps.filter((s) => s.type !== 'wait').map((s) =>
  s.type === 'key' ? `${s.code} ${s.action}` : s.type === 'click' ? `${s.button} ${s.action} ${s.at?.x},${s.at?.y}` : s.type === 'scroll' ? `scroll ${s.dx},${s.dy}` : s.type).join(' | ');

const user32 = koffi.load('user32.dll');
koffi.struct('TestPoint', { x: 'int32', y: 'int32' });
const GetCursorPos = user32.func('int __stdcall GetCursorPos(_Out_ TestPoint *p)');
const GetAsyncKeyState = user32.func('int16 __stdcall GetAsyncKeyState(int vk)');
const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int index)');
const SwapMouseButton = user32.func('int __stdcall SwapMouseButton(int swap)');
const FindWindowEx = user32.func('void *__stdcall FindWindowExW(void *parent, void *after, str16 cls, str16 title)');
const SetForegroundWindow = user32.func('int __stdcall SetForegroundWindow(void *hwnd)');
const MoveWindow = user32.func('int __stdcall MoveWindow(void *hwnd, int x, int y, int w, int h, int repaint)');
const getText = user32.func('intptr_t __stdcall SendMessageW(void *hwnd, uint32 msg, uintptr_t max, _Out_ uint16_t *text)');
const setText = user32.func('intptr_t __stdcall SendMessageW(void *hwnd, uint32 msg, uintptr_t unused, str16 text)');
const onWine = succeeds(() => koffi.load('ntdll.dll').func('str wine_get_version()'));
const position = () => { const p = { x: 0, y: 0 }; GetCursorPos(p); return p; };
const isDown = (vk: number) => (GetAsyncKeyState(vk) & 0x8000) !== 0;
const VK = { right: 2, shift: 0xa0, e: 0x45 };

const backend = createWindowsBackend(koffi);
const engine = createEngine({ workerFile: resolve(process.argv[2]!), launchApp: async () => {} });
const play = (steps: Step[], playback?: Parameters<typeof macro>[1]) => engine.play(macro(steps, playback), { delayMs: 0 });
const french = process.argv[3] === 'fr';
const NONE = { ctrl: false, alt: false, shift: false, meta: false };
// Hotkeys go by the printed letter: on a French keyboard the Z hotkey is the key where a US keyboard has W.
const endKey = french ? 'KeyW' : 'F7';
const endHotkey: Hotkey = { code: french ? 'KeyZ' : 'F7', ...NONE };
const w = french ? { vk: 0x5a, hotkey: 'KeyZ' } : { vk: 0x57, hotkey: 'KeyW' };

{
  const [left, top, width, height] = [76, 77, 78, 79].map((i) => GetSystemMetrics(i)) as [number, number, number, number];
  let wrong = 0;
  let tried = 0;
  for (let x = left; x < left + width; x += 1) { backend.moveTo(x, top + (x * 7) % height); const p = position(); tried++; if (p.x !== x || p.y !== top + (x * 7) % height) wrong++; }
  for (let y = top; y < top + height; y += 1) { backend.moveTo(left + (y * 13) % width, y); const p = position(); tried++; if (p.x !== left + (y * 13) % width || p.y !== y) wrong++; }
  check('absolute moves land on the exact pixel', wrong === 0, `${tried - wrong}/${tried} on ${width}x${height} from ${left},${top}`);
}
{
  await play([step({ type: 'move', mode: 'absolute', x: 300, y: 300, durationMs: 200 })]);
  check('the worker moves the pointer too', position().x === 300 && position().y === 300, position());
}

// Notepad receives the input.
const notepad = spawn('notepad.exe', { stdio: 'ignore' });
let window: unknown = null;
for (let i = 0; i < 100 && !window; i++) { await sleep(100); window = FindWindowEx(null, null, 'Notepad', null); }
const field = FindWindowEx(window, null, 'Edit', null);
MoveWindow(window, 100, 100, 600, 400, 1);
SetForegroundWindow(window);
await sleep(700);
const fieldText = () => {
  const buffer = new Uint16Array(4096);
  return String.fromCharCode(...buffer.subarray(0, Number(getText(field, 0x0d, 4096, buffer)))).replaceAll('\r\n', '\n');
};
const clear = () => setText(field, 0x0c, 0, '');
check('test window is ready', !!field);

/** What the system's own low level hooks see while something runs. */
async function watch(action: () => Promise<unknown> | void) {
  const { uIOhook } = await import('uiohook-napi');
  const seen: { type: number; at: number; button?: unknown; rotation?: number }[] = [];
  const listener = (e: { type: number }) => seen.push({ ...e, at: performance.now() });
  uIOhook.on('input', listener);
  uIOhook.start();
  await action();
  await sleep(80);
  uIOhook.stop();
  uIOhook.off('input', listener);
  return seen;
}


if (!french) {
  const text = 'Hello, World! {[~`|\\]} "q"\n\tTab émigré ß ñ €\nПривет 你好 😀👍 end';
  const result = await play([step({ type: 'text', text, delayMs: 5 })]);
  await sleep(200);
  check('typed text arrives, any alphabet', fieldText() === text, fieldText() === text ? `${[...text].length} characters` : { result, got: fieldText() });
  clear();
}
{
  // The same places on every keyboard, so the letters depend on the layout.
  await play([key('ShiftLeft', 'down'), key('KeyQ', 'tap', 10), key('ShiftLeft', 'up'), key('KeyW', 'tap', 10), key('KeyE', 'tap', 10), key('Backspace', 'tap', 5), key('ArrowLeft', 'tap', 10), key('KeyB', 'tap', 10)]);
  await sleep(150);
  check('scan codes type by position', fieldText() === (french ? 'Abz' : 'Qbw'), fieldText());
  clear();
}
{
  const codes = ['Escape', 'F5', 'Home', 'End', 'Insert', 'Delete', 'PageUp', 'ArrowUp', 'NumpadEnter', 'NumpadDivide', 'NumpadMultiply', 'ControlRight', 'AltRight', 'NumLock', 'NumLock', 'Pause', 'ContextMenu', 'IntlBackslash', 'CapsLock', 'CapsLock'];
  if (onWine) console.log('skip right Shift  Wine turns it into left Shift');
  else codes.push('ShiftRight');
  const seen: string[] = [];
  for (const code of codes) {
    const vk = { Escape: 0x1b, F5: 0x74, Home: 0x24, End: 0x23, Insert: 0x2d, Delete: 0x2e, PageUp: 0x21, ArrowUp: 0x26, NumpadEnter: 0x0d, NumpadDivide: 0x6f, NumpadMultiply: 0x6a, ControlRight: 0xa3, AltRight: 0xa5, ShiftRight: 0xa1, NumLock: 0x90, Pause: 0x13, ContextMenu: 0x5d, IntlBackslash: 0xe2, CapsLock: 0x14 }[code]!;
    backend.key(keyByCode(code)!, true);
    const down = isDown(vk);
    backend.key(keyByCode(code)!, false);
    if (!down || isDown(vk)) seen.push(code);
  }
  check('special keys press the right virtual key', seen.length === 0, seen.length ? `wrong: ${seen}` : `${codes.length} keys`);
  await sleep(100);
}

{
  const clicks = await watch(async () => {
    await play([step({ type: 'click', button: 'left', action: 'click', at: { x: 300, y: 300 }, holdMs: 20 }), step({ type: 'click', button: 'right', action: 'down', at: null, holdMs: 0 })]);
  });
  const buttons = clicks.filter((e) => e.type === 7 || e.type === 8).map((e) => `${e.type === 7 ? '+' : '-'}${e.button}`);
  check('clicks, and a button left down is released at the end', buttons.join() === '+1,-1,+2,-2' && !isDown(VK.right), buttons.join());
  await play([key('Escape', 'tap', 5)]); // closes the menu of the right click
  const wheel = await watch(async () => { await play([step({ type: 'scroll', dx: 0, dy: 2 }), step({ type: 'scroll', dx: 0, dy: -1 })]); });
  const turns = wheel.filter((e) => e.type === 11).map((e) => e.rotation);
  check('wheel turns the right way', turns.join() === '1,1,-1', turns.join());
  if (onWine) console.log('skip buttons swapped in the settings  Wine does not swap what SendInput sends');
  else {
    SwapMouseButton(1);
    const swapped = (await watch(() => { backend.button('left', true); backend.button('left', false); })).filter((e) => e.type === 7).map((e) => e.button);
    SwapMouseButton(0);
    check('left stays the main button when buttons are swapped', swapped.join() === '1', swapped.join());
  }
}

{
  const delays: number[] = [];
  let ok = true;
  let pressing = true;
  for (let i = 0; i < 10; i++) {
    const done = play([key('ShiftLeft', 'down'), key('KeyW', 'down'), ...(i % 2 ? [step({ type: 'wait', ms: 60_000 })] : [step({ type: 'repeat', times: 100_000, steps: [key('KeyE', 'tap', 0)] })])], { mode: 'until-stopped' });
    await sleep(200);
    ok &&= isDown(VK.shift) && isDown(w.vk) && engine.isDown(w.hotkey);
    backend.key(keyByCode('F6')!, true); // pressed by a person, as far as the engine knows
    pressing &&= engine.isPressing(w.hotkey) && !engine.isPressing(french ? 'KeyW' : 'KeyZ') && engine.isPressing('KeyE') === !(i % 2) && engine.isDown('F6') && !engine.isPressing('F6');
    backend.key(keyByCode('F6')!, false);
    const asked = performance.now();
    engine.stop();
    const outcome = await done;
    delays.push(performance.now() - asked);
    ok &&= outcome.reason === 'stopped' && ![VK.shift, w.vk, VK.e].some(isDown);
    pressing &&= engine.isPressing(w.hotkey);
    await sleep(200);
    pressing &&= !engine.isPressing(w.hotkey);
  }
  check('keys are down during the macro and up after stop', ok);
  check('isPressing sees only what the macro presses, by printed letter', pressing);
  await play([key('NumpadEnter', 'tap', 0), key('Numpad8', 'tap', 0)]);
  check('isPressing knows keys that count as another one', ['Enter', 'ArrowUp', 'Numpad8'].every(engine.isPressing) && !engine.isPressing('ArrowDown'));
  check('stop works within 20 ms', Math.max(...delays) < 20, delays.map((d) => d.toFixed(1)).join(' '));
  clear();
}

// Recording what the backend sends, in the same process. Real hooks, real scan codes.
{
  const tap = async (code: string, hold = 25) => { backend.key(keyByCode(code)!, true); await sleep(hold); backend.key(keyByCode(code)!, false); };
  await sleep(100);
  await engine.startRecording({ countdownMs: 0, mouseMoves: true, ignore: [endHotkey] });
  await sleep(50);
  for (let i = 0; i <= 20; i++) { backend.moveTo(200 + i * 5, 200 + i * 5); await sleep(5); }
  backend.button('left', true); await sleep(20); backend.button('left', false);
  await sleep(60);
  await tap('KeyQ'); await sleep(40);
  backend.key(keyByCode('ShiftLeft')!, true); await sleep(30); await tap('Semicolon'); await sleep(30); backend.key(keyByCode('ShiftLeft')!, false);
  await sleep(40);
  await tap('ArrowUp'); await sleep(40);
  await tap('NumpadEnter'); await sleep(40);
  await tap('ControlRight'); await sleep(40);
  backend.wheel(0, 1); backend.wheel(0, 1); await sleep(300);
  backend.wheel(0, -1); await sleep(50);
  await tap(endKey);
  await sleep(30);
  const steps = engine.finishRecording();
  check('recording gives clean steps', brief(steps) === 'path | left click 300,300 | KeyQ tap | ShiftLeft down | Semicolon tap | ShiftLeft up | ArrowUp tap | NumpadEnter tap | ControlRight tap | scroll 0,2 | scroll 0,-1', brief(steps));

  await sleep(100);
  await engine.startRecording({ countdownMs: 0, mouseMoves: true, ignore: [endHotkey] });
  await sleep(50);
  await engine.play(macro(steps), { delayMs: 0 }).catch((e: Error) => check('playing during a recording is refused', e.message === 'Finish the recording first.', e.message));
  engine.cancelRecording();
}
{
  const steps = Array.from({ length: 120 }, (_, i) => [key('F9', 'tap', 20 + (i % 7)), step({ type: 'wait', ms: 13 + (i % 11) })]).flat();
  const arrived = (await watch(async () => { await play(steps); })).filter((e) => e.type === 4 || e.type === 5).map((e) => e.at);
  let due = 0;
  const expected = steps.flatMap((s) => { const from = due; due += durationOf([s]); return s.type === 'key' ? [from, due] : []; });
  const offsets = arrived.map((t, i) => t - expected[i]!).sort((a, b) => a - b);
  const middle = offsets[offsets.length >> 1]!;
  const errors = offsets.map((o) => Math.abs(o - middle)).sort((a, b) => a - b);
  const mean = errors.reduce((s, e) => s + e, 0) / errors.length;
  check('timing', arrived.length === 240 && mean < 2, `${arrived.length} events, mean error ${mean.toFixed(2)} ms, p99 ${errors[Math.floor(errors.length * 0.99)]?.toFixed(2)} ms, over ${due} ms`);
}
{
  backend.key(keyByCode('ControlLeft')!, true);
  const t = performance.now();
  const done = engine.play(macro([key('F9', 'tap', 5)]), { delayMs: 0, waitForRelease: ['ControlLeft', 'ControlRight', 'KeyE'] });
  await sleep(300);
  const waiting = engine.run.status === 'running' && engine.run.round === 0;
  backend.key(keyByCode('ControlLeft')!, false);
  await done;
  check('waits for the start hotkey to be let go', waiting && performance.now() - t < 360, `${(performance.now() - t).toFixed(0)} ms`);
}
{
  const pick = engine.pickPoint(new AbortController().signal);
  await sleep(200);
  backend.moveTo(222, 333);
  backend.button('left', true);
  backend.button('left', false);
  const point = await Promise.race([pick, sleep(1000)]);
  check('picks a point', JSON.stringify(point) === '{"x":222,"y":333}', point ?? 'nothing');
}
notepad.kill();
await engine.dispose();
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
