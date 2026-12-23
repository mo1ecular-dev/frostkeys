/** Plays macros against a real X server. Usage: npx tsx test/engine/e2e/linux-playback.ts */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createEngine } from '../../../src/main/engine';
import { KEYS, keyByCode } from '../../../src/shared/keys';
import { macro, step } from '../fakes';
import { buildWorker, check, dir, finish, openKeymap, pointer, run, sleep, startListener, startScreen, stats, xdo } from './harness';

await startScreen();
const keysDown = openKeymap();
const listener = await startListener();
const launches: string[] = [];
let launchTakes = 0;
const engine = createEngine({
  workerFile: await buildWorker(),
  async launchApp(id) {
    launches.push(id);
    await sleep(launchTakes);
    if (id === 'missing') throw new Error('That app is no longer in Frostkey.');
  },
});
check('isDown is safe before the system is ready', engine.isDown('KeyA') === false);
const play = (steps: Parameters<typeof macro>[0], playback?: Parameters<typeof macro>[1]) => engine.play(macro(steps, playback), { delayMs: 0 });
const key = (code: string, action: 'tap' | 'down' | 'up', holdMs = 0) => step({ type: 'key', code, action, holdMs });
const moveTo = (x: number, y: number, durationMs = 0) => step({ type: 'move', mode: 'absolute', x, y, durationMs });

// Pointer
{
  const targets = [[0, 0], [1279, 799], [1, 1], [640, 400], [333, 777], [1278, 0], [17, 503], [999, 1]] as const;
  let hits = 0;
  for (const [x, y] of targets) {
    await play([moveTo(x, y)]);
    if (pointer() === `${x},${y}`) hits++;
  }
  check('absolute moves land on the exact pixel', hits === targets.length, `${hits}/${targets.length}`);
  await play([moveTo(5000, 5000)]);
  check('positions off the screen are kept on it', pointer() === '1279,799', pointer());
  await play([moveTo(100, 100), moveTo(900, 600, 400)]);
  check('smooth move ends on the exact pixel', pointer() === '900,600', pointer());
  await play([step({ type: 'move', mode: 'relative', x: -217, y: 33, durationMs: 300 })]);
  check('relative move adds up exactly', pointer() === '683,633', pointer());
  await listener.take();
}

// Timing, measured with the time stamps of the X server
{
  const steps = Array.from({ length: 150 }, (_, i) => [key('KeyA', 'tap', 20 + (i % 7)), step({ type: 'wait', ms: 13 + (i % 11) })]).flat();
  await play(steps);
  const events = (await listener.take()).filter((e) => e.type === 4 || e.type === 5);
  let due = 0;
  const expected = steps.flatMap((s) => {
    if (s.type === 'wait') { due += s.ms; return []; }
    const pair = [due, due + (s as { holdMs: number }).holdMs];
    due = pair[1]!;
    return pair;
  });
  const start = events[0]!.time;
  const errors = events.map((e, i) => e.time - start - expected[i]!);
  const s = stats(errors);
  check('key timing', events.length === 300 && s.mean < 2, { ...s, lengthMs: due });

  const points = Array.from({ length: 400 }, (_, i): [number, number, number] => [i ? 8 : 0, 100 + i * 2, 300 + Math.round(Math.sin(i / 20) * 100)]);
  await play([step({ type: 'path', points })]);
  const moves = (await listener.take()).filter((e) => e.type === 9);
  const trail = stats(moves.map((e, i) => e.time - moves[0]!.time - i * 8));
  check('trail positions', moves.length === 400 && moves.every((e, i) => e.x === points[i]![1] && e.y === points[i]![2]), `${moves.length} points`);
  check('trail timing', trail.mean < 2, trail);

  await play([moveTo(10, 10), step({ type: 'wait', ms: 20 }), moveTo(1210, 610, 1000)]);
  const glide = (await listener.take()).filter((e) => e.type === 9).slice(1);
  check('smooth moves run at about 120 Hz', glide.length > 110 && glide.length <= 121, `${glide.length} positions in ${glide.at(-1)!.time - glide[0]!.time} ms`);

  const half = Date.now();
  await play([step({ type: 'wait', ms: 1000 })], { mode: 'times', times: 2, gapMs: 400, speed: 4 });
  check('speed scales waits and gaps', Math.abs(Date.now() - half - 600) < 40, `${Date.now() - half} ms for 600`);
}

// Clicks and wheel
{
  await play([
    step({ type: 'click', button: 'left', action: 'click', at: { x: 50, y: 60 }, holdMs: 10 }),
    step({ type: 'click', button: 'right', action: 'double', at: { x: 70, y: 80 }, holdMs: 10 }),
    step({ type: 'click', button: 'middle', action: 'click', at: null, holdMs: 10 }),
    step({ type: 'scroll', dx: 0, dy: 3 }), step({ type: 'scroll', dx: 0, dy: -2 }), step({ type: 'scroll', dx: 1, dy: 0 }),
  ]);
  const seen = await listener.take();
  const clicks = seen.filter((e) => e.type === 7).map((e) => `${e.button}@${e.x},${e.y}`);
  check('clicks', clicks.join(' ') === '1@50,60 2@70,80 2@70,80 3@70,80', clicks.join(' '));
  const wheel = seen.filter((e) => e.type === 11).map((e) => (e.direction === 4 ? 'h' : 'v') + e.rotation);
  check('wheel, one event per notch with the right sign', wheel.join(' ') === 'v1 v1 v1 v-1 v-1 h1', wheel.join(' '));
}

// Every key of the table
{
  await play(KEYS.map((k) => key(k.code, 'tap', 4)));
  // Locks were pressed above, press them again so later checks start clean.
  await play(['CapsLock', 'NumLock', 'ScrollLock'].map((c) => key(c, 'tap', 4)));
  const pressed = new Set((await listener.take()).filter((e) => e.type === 4).map((e) => e.keycode));
  const missing = KEYS.filter((k) => !pressed.has(k.hook) && !(k.code.startsWith('Numpad') && pressed.has(k.hook | 0xee00)));
  // uiohook does not know the extra European key on Linux.
  check('every key arrives', missing.every((k) => k.code === 'IntlBackslash'), `${KEYS.length - missing.length}/${KEYS.length}, missing ${missing.map((k) => k.code)}`);
  check('nothing stays down', keysDown().length === 0, keysDown());
}

// Text
{
  const file = join(dir, 'typed.txt');
  run('xterm', ['-u8', '-e', 'sh', '-c', `stty -echo; cat > ${file}`]);
  await sleep(1500);
  xdo('mousemove', 100, 100);
  await sleep(200);
  const text = 'Hello, World! 123 {[~`|\\]} "quoted"\n\tTabbed & émigré ß ñ €\nПривет 你好 😀👍 done\n';
  await play([step({ type: 'text', text, delayMs: 5 })]);
  await sleep(500);
  const typed = readFileSync(file, 'utf8');
  check('typed text arrives, any alphabet', typed === text, typed === text ? `${[...text].length} characters` : typed);
  await listener.take();
}

// Stopping
{
  const delays: number[] = [];
  for (let i = 0; i < 12; i++) {
    const done = play([
      key('ShiftLeft', 'down'), key('KeyW', 'down'), step({ type: 'click', button: 'left', action: 'down', at: null, holdMs: 0 }),
      ...(i % 2 ? [step({ type: 'wait', ms: 60_000 })] : [step({ type: 'repeat', times: 100_000, steps: [key('KeyE', 'tap', 0)] })]),
    ], { mode: 'until-stopped' });
    await sleep(150 + i * 7);
    if (i === 0) check('keys are down while the macro holds them', [50, 25].every((k) => keysDown().includes(k)), keysDown());
    const asked = performance.now();
    engine.stop();
    const { reason } = await done;
    delays.push(performance.now() - asked);
    if (reason !== 'stopped' || keysDown().length || engine.run.status !== 'idle') check(`stop ${i}`, false, { reason, down: keysDown() });
  }
  const s = stats(delays);
  check('stop works mid-loop and mid-wait within 20 ms', s.max < 20, s);
  check('nothing stays down after stop', keysDown().length === 0);
  const seen = await listener.take();
  check('mouse button is released too', seen.filter((e) => e.type === 7).length === 12 && seen.filter((e) => e.type === 8).length === 12);
}
{
  const done = play([key('KeyE', 'tap', 0)], { mode: 'until-stopped' });
  await sleep(1000);
  engine.stop();
  await done;
  const presses = (await listener.take()).filter((e) => e.type === 4 || e.type === 5).length;
  check('an endless loop without waits stays under 1000 actions a second', presses > 300 && presses <= 1010, `${presses} in 1 s`);
  for (const [name, steps] of [['does nothing', [step({ type: 'wait', ms: 0 })]], ['clicks nonstop', [step({ type: 'click', button: 'left', action: 'click', at: null, holdMs: 0 })]]] as const) {
    const rounds = play([...steps], { mode: 'until-stopped' });
    await sleep(200);
    const before = process.cpuUsage();
    await sleep(500);
    const { user, system } = process.cpuUsage(before);
    engine.stop();
    const load = Math.round((user + system) / 5000);
    check(`a loop that ${name} is easy on the processor and can be stopped`, (await rounds).reason === 'stopped' && load < 30, `${load}% of one core`);
  }
  await listener.take();
}

// State
{
  const states: string[] = [];
  let notifications = 0;
  const off = engine.onChange(() => {
    notifications++;
    const { status, round, startsAt } = engine.run;
    const line = `${status}:${round}:${startsAt ? 'at' : '-'}`;
    if (states.at(-1) !== line) states.push(line);
  });
  const first = key('KeyA', 'tap', 300);
  const inner = step({ type: 'wait', ms: 400 });
  const asked = Date.now();
  const done = engine.play(macro([first, step({ type: 'repeat', times: 2, steps: [inner] })], { mode: 'times', times: 2 }), { delayMs: 250 });
  check('countdown is announced at once', engine.run.status === 'countdown' && Math.abs(engine.run.startsAt! - asked - 250) < 10);
  let busy = '';
  await engine.play(macro([first]), { delayMs: 0 }).catch((e: Error) => { busy = e.message; });
  check('a second macro is refused', busy === '"Test" is already running.', busy);
  await sleep(250 + 150);
  check('current step is reported', engine.run.stepId === first.id && engine.run.progress > 0.02 && engine.run.progress < 0.25, engine.run);
  await sleep(700);
  check('innermost step and progress by time', engine.run.stepId === inner.id && Math.abs(engine.run.progress - 0.75) < 0.12, engine.run);
  const outcome = await done;
  off();
  check('state goes countdown, running, idle', outcome.reason === 'finished' && states.join(' ') === 'countdown:0:at running:0:- running:1:- running:2:- idle:0:-', states.join(' '));
  check('updates are at most about 20 a second', notifications < 52, `${notifications} in 2.45 s`);
  const cancelled = engine.play(macro([first]), { delayMs: 5000 });
  await sleep(50);
  engine.stop();
  check('stop during the countdown', (await cancelled).reason === 'stopped' && engine.run.status === 'idle');
  await listener.take();
}

// Launch steps
{
  launchTakes = 200;
  const t = Date.now();
  const ok = await play([step({ type: 'launch', appId: 'one' }), key('KeyA', 'tap', 10)]);
  check('launch waits until the app was opened', ok.reason === 'finished' && launches.join() === 'one' && Date.now() - t >= 200);
  const bad = await play([key('KeyW', 'down'), step({ type: 'launch', appId: 'missing' })]);
  check('a failed launch ends the run with its message', bad.reason === 'error' && bad.error === 'That app is no longer in Frostkey.' && keysDown().length === 0, bad);
  launchTakes = 3000;
  const slow = play([key('KeyW', 'down'), step({ type: 'launch', appId: 'slow' })]);
  await sleep(100);
  const asked = performance.now();
  engine.stop();
  check('stop interrupts a launch', (await slow).reason === 'stopped' && performance.now() - asked < 20 && keysDown().length === 0, `${(performance.now() - asked).toFixed(1)} ms`);
}

// Waiting for the start hotkey to be let go
{
  const hold = ['ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'KeyE'];
  const keycode = (code: string) => keyByCode(code)!.evdev + 8;
  const press = (codes: string[]) => xdo('keydown', ...codes.map(keycode));
  const release = (codes: string[]) => xdo('keyup', ...codes.map(keycode));
  const start = () => engine.play(macro([key('KeyH', 'tap', 5)]), { delayMs: 0, waitForRelease: hold });
  const firstPress = async () => (await listener.take()).find((e) => e.type === 4 && e.keycode === keyByCode('KeyH')!.hook)?.time;

  let t = performance.now();
  await start();
  check('starts at once when nothing is held', performance.now() - t < 60, `${Math.round(performance.now() - t)} ms`);
  await listener.take();

  press(['ControlRight', 'AltLeft', 'KeyE']);
  t = performance.now();
  const waiting = start();
  await sleep(300);
  release(['KeyE', 'AltLeft']);
  await sleep(200);
  const stillWaiting = engine.run.status === 'running' && engine.run.round === 0;
  release(['ControlRight']);
  const released = performance.now();
  await waiting;
  const late = performance.now() - released;
  const seen = await listener.take();
  const up = seen.findLast((e) => e.type === 5 && e.keycode === keyByCode('ControlRight')!.hook)!.time;
  const down = seen.find((e) => e.type === 4 && e.keycode === keyByCode('KeyH')!.hook)!.time;
  check('waits until the last key is up, either side', stillWaiting && down >= up && down - up < 12, `started ${down - up} ms after the release, finished after ${Math.round(late)} ms`);

  const before = engine.isDown('KeyE');
  press(['KeyE', 'ControlRight']);
  const [during, right, left] = ['KeyE', 'ControlRight', 'ControlLeft'].map(engine.isDown);
  release(['KeyE', 'ControlRight']);
  check('isDown follows the keyboard', !before && during === true && right === true && left === false && !engine.isDown('KeyE') && !engine.isDown('Nonsense'));

  press(['KeyE']);
  const byPerson = engine.isPressing('KeyE');
  release(['KeyE']);
  const spam = play([key('KeyE', 'tap', 0), step({ type: 'wait', ms: 40 })], { mode: 'until-stopped' });
  await sleep(100);
  let missed = 0;
  for (let i = 0; i < 60; i++) { if (!engine.isPressing('KeyE')) missed++; await sleep(5); }
  press(['F6']);
  const f6 = engine.isDown('F6') && !engine.isPressing('F6');
  release(['F6']);
  engine.stop();
  await spam;
  await play([key('KeyG', 'down')]);
  const justAfter = engine.isPressing('KeyG');
  await sleep(200);
  check('isPressing sees only what the macro presses', !byPerson && missed === 0 && f6 && justAfter && !engine.isPressing('KeyG') && !engine.isPressing('KeyE') && !engine.isPressing('Nonsense'), { byPerson, missed, f6, justAfter });
  await listener.take();

  press(['ControlLeft']);
  t = performance.now();
  await start();
  const gaveUp = performance.now() - t;
  check('gives up waiting after 1.5 s', gaveUp > 1490 && gaveUp < 1600 && (await firstPress()) !== undefined, `${Math.round(gaveUp)} ms`);

  t = performance.now();
  const stopped = start();
  await sleep(200);
  const asked = performance.now();
  engine.stop();
  check('stop interrupts the wait', (await stopped).reason === 'stopped' && performance.now() - asked < 20, `${(performance.now() - asked).toFixed(1)} ms`);
  release(['ControlLeft']);
  check('and plays nothing', (await firstPress()) === undefined);
}

await engine.dispose();
finish();
