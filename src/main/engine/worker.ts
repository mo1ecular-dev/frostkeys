import { parentPort, receiveMessageOnPort, workerData } from 'node:worker_threads';
import { openBackend, type Backend } from './backend';
import { Input } from './input';
import { messageOf, type FromWorker, type RunOutcome, type ToWorker } from './messages';
import { Runner, waitForRelease, type Host } from './runner';
import { openMemory } from './shared-memory';
import { createClock } from './sleeper';
import { Stopped } from './timeline';

type Play = Extract<ToWorker, { type: 'play' }>;

const port = parentPort!;
const memory = openMemory(workerData.memory as SharedArrayBuffer);
const clock = createClock(memory);
const post = (message: FromWorker) => port.postMessage(message);

let opening: Promise<Backend> | null = null;
/** Opened once and kept, so a macro started by hotkey begins at once. A failure is tried again next time. */
function backendOnce(): Promise<Backend> {
  opening ??= openBackend().catch((e: unknown) => {
    opening = null;
    throw e;
  });
  return opening;
}
// Warm up. A failure is reported by the first run instead.
backendOnce().catch(() => {});

function hostFor(run: number): Host {
  return {
    ...clock,
    launch(appId) {
      post({ type: 'launch', run, appId });
      for (;;) {
        const seen = memory.signal();
        if (memory.stopped()) throw new Stopped();
        const reply = receiveMessageOnPort(port)?.message as ToWorker | undefined;
        if (reply?.type === 'launched' && reply.run === run) {
          if (reply.error !== null) throw new Error(reply.error);
          return;
        }
        if (!reply) memory.sleep(seen, Infinity);
      }
    },
    onRound: memory.setRound,
    onStep: memory.setStep,
    onProgress: memory.setProgress,
  };
}

async function play({ run, macro, waitForRelease: codes }: Play): Promise<RunOutcome> {
  try {
    const backend = await backendOnce();
    const host = hostFor(run);
    const input = new Input(backend, memory.held);
    backend.begin();
    try {
      waitForRelease(codes, backend, host);
      new Runner(macro, backend, input, host).run();
    } finally {
      input.releaseAll();
      backend.end();
    }
    return { reason: 'finished' };
  } catch (e) {
    return e instanceof Stopped ? { reason: 'stopped' } : { reason: 'error', error: messageOf(e) };
  }
}

port.on('message', (message: ToWorker) => {
  if (message.type !== 'play') return;
  void play(message).then((outcome) => {
    memory.setIdle();
    post({ type: 'ended', run: message.run, outcome });
  });
});
