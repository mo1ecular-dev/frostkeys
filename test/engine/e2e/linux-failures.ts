/** Checks that no key stays down when things go wrong. Usage: npx tsx test/engine/e2e/linux-failures.ts */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createEngine } from '../../../src/main/engine';
import { macro, step } from '../fakes';
import { buildWorker, check, finish, openKeymap, sleep, startScreen } from './harness';

const launchApp = async () => {};
const holdThenWait = () => macro([
  step({ type: 'key', code: 'ControlLeft', action: 'down', holdMs: 0 }), step({ type: 'key', code: 'KeyW', action: 'down', holdMs: 0 }),
  step({ type: 'click', button: 'left', action: 'down', at: null, holdMs: 0 }), step({ type: 'wait', ms: 60_000 }),
], { mode: 'until-stopped' });

if (process.argv[2] === 'child') {
  const engine = createEngine({ workerFile: process.argv[4]!, launchApp });
  const how = process.argv[3];
  void engine.play(holdThenWait(), { delayMs: 0 }).then((o) => console.log(JSON.stringify(o)));
  if (how === 'no-screen') {
    await sleep(300);
    await engine.startRecording({ countdownMs: 0, mouseMoves: true, ignore: [] }).catch((e: Error) => console.log(e.message));
    await engine.pickPoint(new AbortController().signal).catch((e: Error) => console.log(e.message));
    process.exit();
  }
  await sleep(600);
  if (how === 'exit') process.exit(0);
  if (how === 'throw') throw new Error('on purpose');
  if (how === 'dispose') { await engine.dispose(); await sleep(50); process.exit(0); }
}

await startScreen();
const keysDown = openKeymap();
const worker = await buildWorker();
/** Lets the worker run normally for a while, then breaks it in the middle of a wait. */
const sabotage = (action: string) => `{ const wait = Atomics.wait, from = Date.now(); let first = 0;
  Atomics.wait = (...a) => { first ||= Date.now(); if (Date.now() - first > 400) { ${action} } return wait(...a); }; }`;

for (const [name, action, seconds] of [
  ['the worker dies', 'process.exit(7)', 0], ['the worker hangs and is stopped', 'for (;;);', 1],
] as const) {
  const engine = createEngine({ workerFile: await buildWorker(name.replaceAll(' ', '-'), sabotage(action)), launchApp });
  const done = engine.play(holdThenWait(), { delayMs: 0 });
  await sleep(250);
  const held = keysDown();
  if (seconds) { await sleep(400); engine.stop(); }
  const outcome = await done;
  check(`${name}: keys are released`, held.length === 2 && keysDown().length === 0, { held, after: keysDown(), outcome });
  const again = engine.play(macro([step({ type: 'wait', ms: 5 })]), { delayMs: 0 });
  check(`${name}: the next macro runs`, (await again).reason === 'finished' && engine.run.status === 'idle');
  await engine.dispose();
}

const child = async (how: string, env = process.env) => {
  const c = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), 'child', how, worker], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  let most = 0;
  c.stdout.on('data', (d) => { output += d; });
  const watch = setInterval(() => { most = Math.max(most, keysDown().length); }, 20);
  await new Promise((r) => c.on('exit', r));
  clearInterval(watch);
  return { output, most };
};
for (const how of ['exit', 'throw', 'dispose']) {
  const { most } = await child(how);
  check(`app ends by ${how}: keys are released`, most === 2 && keysDown().length === 0, { held: most, after: keysDown() });
}
const { output } = await child('no-screen', { ...process.env, DISPLAY: ':99' });
check('playing, recording and picking fail with a message when there is no screen', output.split('Frostkey could not connect to the screen.').length === 4, output.trim().split('\n').join(' | '));

const missing = createEngine({ workerFile: '/nowhere/worker.cjs', launchApp });
const outcome = await missing.play(holdThenWait(), { delayMs: 0 });
check('a missing worker file is an error, not a crash', outcome.reason === 'error', outcome);
await missing.dispose();
finish();
