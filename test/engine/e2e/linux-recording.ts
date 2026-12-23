/** Records input made by xdotool and plays it back. Usage: npx tsx test/engine/e2e/linux-recording.ts */
import { createEngine } from '../../../src/main/engine';
import { durationOf } from '../../../src/shared/macro';
import { keyByCode } from '../../../src/shared/keys';
import type { Hotkey, Step } from '../../../src/shared/types';
import { macro } from '../fakes';
import { buildWorker, check, finish, openKeymap, pointer, sleep, startListener, startScreen, stats, xdo, type Seen } from './harness';

await startScreen();
const keysDown = openKeymap();
const listener = await startListener();
const engine = createEngine({ workerFile: await buildWorker(), launchApp: async () => {} });

const NONE = { ctrl: false, alt: false, shift: false, meta: false };
const F7: Hotkey = { code: 'F7', ...NONE };
const F8: Hotkey = { code: 'F8', ...NONE };
const record = (opts: Partial<Parameters<typeof engine.startRecording>[0]> = {}) =>
  engine.startRecording({ countdownMs: 0, mouseMoves: true, ignore: [F7, F8], ...opts });
// xdotool takes a single digit for the key with that label, so Escape (keycode 9) goes by name.
const code = (name: string) => (name === 'Escape' ? name : keyByCode(name)!.evdev + 8);
const down = (name: string) => xdo('keydown', code(name));
const up = (name: string) => xdo('keyup', code(name));
const tap = async (name: string, hold = 30) => { down(name); await sleep(hold); up(name); };
const brief = (steps: Step[]) => steps.map((s) =>
  s.type === 'key' ? `${s.code} ${s.action}` : s.type === 'click' ? `${s.button} ${s.action} ${s.at?.x},${s.at?.y}` : s.type === 'scroll' ? `scroll ${s.dx},${s.dy}` : s.type);
const noWaits = (steps: Step[]) => brief(steps.filter((s) => s.type !== 'wait' && s.type !== 'path')).join(' | ');

/** Presses, releases and wheel turns in order, with the pointer position for buttons. */
const actions = (seen: Seen[]) => seen.filter((e) => [4, 5, 7, 8, 11].includes(e.type));
const describe = (e: Seen) => `${e.type}:${e.keycode ?? e.button ?? e.rotation}${e.type === 7 || e.type === 8 ? `@${e.x},${e.y}` : ''}`;

// Round trip
{
  xdo('mousemove', 20, 20);
  await sleep(100);
  await listener.take();
  await record();
  check('recording starts', engine.record.status === 'recording' && engine.record.startedAt !== null);
  for (let i = 0; i < 40; i++) { xdo('mousemove', 20 + i * 12, 20 + i * 7); await sleep(4); }
  xdo('click', 1);
  await sleep(120);
  await tap('KeyA', 60);
  await sleep(80);
  down('ShiftLeft'); await sleep(40); await tap('KeyE', 50); await sleep(40); up('ShiftLeft');
  await sleep(60);
  down('KeyW'); await sleep(150); await tap('Space', 40); await sleep(150); up('KeyW');
  xdo('mousedown', 3); await sleep(50);
  for (let i = 0; i < 15; i++) { xdo('mousemove', 500 - i * 10, 300 + i * 5); await sleep(5); }
  await sleep(50); xdo('mouseup', 3);
  await sleep(100);
  xdo('click', 5); xdo('click', 5); xdo('click', 5);
  await sleep(300);
  xdo('click', 4);
  await sleep(100);
  await tap('Enter', 20);
  await sleep(30); // xdotool blocks this process, so the last release is still on its way
  const during = engine.record.events;
  const steps = engine.finishRecording();
  const endPointer = pointer();
  check('events are counted', during > 40, during);
  check('state is idle afterwards', engine.record.status === 'idle');
  const original = await listener.take();
  console.log('     ', brief(steps).join(' | '));
  check('steps are clean', noWaits(steps) === [
    'left click 488,293', 'KeyA tap', 'ShiftLeft down', 'KeyE tap', 'ShiftLeft up', 'KeyW down', 'Space tap', 'KeyW up',
    'right down 488,293', 'right up 360,370', 'scroll 0,3', 'scroll 0,-1', 'Enter tap',
  ].join(' | '), noWaits(steps));

  const first = original.find((e) => e.type === 9)!.time;
  const length = original.at(-1)!.time - first;
  check('length of the macro equals the recorded time', Math.abs(durationOf(steps) - length) <= 2, `${durationOf(steps)} ms for ${length} ms`);

  xdo('mousemove', 700, 700);
  await sleep(100);
  await listener.take();
  await engine.play(macro(steps), { delayMs: 0 });
  const replay = await listener.take();
  const a = actions(original);
  const b = actions(replay);
  check('replay makes the same input', a.map(describe).join() === b.map(describe).join(), `${b.length} of ${a.length} actions`);
  check('replay ends at the same place', pointer() === endPointer, pointer());
  // Merged wheel notches play right after each other, so their own spacing is not compared.
  const start = replay.find((e) => e.type === 9)!.time;
  const errors = a.flatMap((e, i) => (e.type === 11 ? [] : [b[i]!.time - start - (e.time - first)]));
  const s = stats(errors);
  check('replay keeps the timing', s.mean < 2, s);
  check('nothing stays down', keysDown().length === 0);
}

// Control hotkeys
{
  down('F7');
  await record();
  await sleep(300);
  up('F7');
  await sleep(100);
  await tap('KeyB');
  await sleep(100);
  down('F7');
  await sleep(20);
  const steps = engine.finishRecording();
  up('F7');
  check('F7 is left out at both ends', noWaits(steps) === 'KeyB tap', noWaits(steps));

  const combo: Hotkey = { code: 'KeyR', ...NONE, ctrl: true, alt: true };
  down('ControlLeft'); down('AltLeft'); down('KeyR');
  await record({ ignore: [combo] });
  await sleep(50);
  up('ControlLeft');
  await sleep(700); // long enough for R to repeat on its own
  up('KeyR'); up('AltLeft');
  await tap('KeyR');
  await sleep(50);
  down('ShiftLeft'); await tap('KeyD'); up('ShiftLeft');
  await sleep(50);
  down('ControlLeft'); await sleep(20); down('AltLeft'); await sleep(20); down('KeyR'); await sleep(20);
  const mixed = engine.finishRecording();
  up('KeyR'); up('AltLeft'); up('ControlLeft');
  check('a hotkey with modifiers is left out, other modifiers stay', noWaits(mixed) === 'KeyR tap | ShiftLeft down | KeyD tap | ShiftLeft up', noWaits(mixed));

  down('ShiftLeft'); down('KeyW');
  await record({ countdownMs: 200 });
  await sleep(200);
  up('KeyW'); up('ShiftLeft');
  await sleep(50);
  const held = engine.finishRecording();
  check('keys held through the countdown are recorded', noWaits(held).includes('ShiftLeft down') && noWaits(held).includes('KeyW') && durationOf(held) > 150, brief(held).join(' | '));

  await record();
  down('KeyW'); await sleep(200);
  const open = engine.finishRecording();
  up('KeyW');
  check('a key held at the end is released in the macro', brief(open).join() === 'KeyW tap' && Math.abs(durationOf(open) - 200) < 40, open);
}

// Own stop button, positions without a trail, cancelling
{
  await record();
  xdo('mousemove', 100, 100); await sleep(20); xdo('click', 1); await sleep(100);
  for (const x of [200, 400, 600, 640]) { xdo('mousemove', x, 30); await sleep(20); }
  xdo('click', 1);
  await sleep(50);
  const steps = engine.finishRecording({ ignoreRegion: { x: 600, y: 0, width: 80, height: 60 } });
  check('the click on our own button is dropped', brief(steps).filter((s) => s !== 'wait').join(' | ') === 'path | left click 100,100', brief(steps).join(' | '));

  await record({ mouseMoves: false });
  xdo('mousemove', 300, 310); xdo('click', 1); await sleep(80); xdo('mousemove', 500, 510); xdo('click', 3); await sleep(50);
  const quiet = engine.finishRecording();
  check('without mouse moves, clicks keep their positions', brief(quiet).join(' | ') === 'left click 300,310 | wait | right click 500,510', brief(quiet).join(' | '));

  const states: string[] = [];
  const off = engine.onChange(() => states.push(engine.record.status));
  const pending = record({ countdownMs: 5000 });
  check('countdown is announced at once', engine.record.status === 'countdown' && Math.abs(engine.record.startsAt! - Date.now() - 5000) < 20);
  let refused = '';
  await engine.play(macro([]), { delayMs: 0 }).catch((e: Error) => { refused = e.message; });
  check('playing is refused meanwhile', refused === 'Finish the recording first.', refused);
  await sleep(50);
  engine.cancelRecording();
  await pending;
  await tap('KeyA');
  check('the countdown can be cancelled', engine.record.status === 'idle' && states.join() === 'countdown,idle' && engine.finishRecording().length === 0, states.join());
  off();
}

// Picking a point
{
  const pick = engine.pickPoint(new AbortController().signal);
  await sleep(50);
  xdo('mousemove', 123, 456); xdo('click', 3); xdo('click', 1);
  check('picks the next left click', JSON.stringify(await pick) === '{"x":123,"y":456}');
  const escaped = engine.pickPoint(new AbortController().signal);
  await sleep(50);
  await tap('Escape');
  check('Escape gives null', (await escaped) === null);
  const control = new AbortController();
  const aborted = engine.pickPoint(control.signal);
  await sleep(50);
  control.abort();
  check('abort gives null', (await aborted) === null && (await engine.pickPoint(control.signal)) === null);
}

{
  const t = performance.now();
  for (let i = 0; i < 40; i++) { await record(); engine.finishRecording(); }
  await record();
  await tap('KeyQ');
  await sleep(50);
  check('recording works again and again', noWaits(engine.finishRecording()) === 'KeyQ tap', `${((performance.now() - t) / 40).toFixed(1)} ms per start and stop`);
}
await engine.dispose();
finish();
