import { Worker } from 'node:worker_threads';
import type { Macro } from '../../shared/types';
import type { Backend } from './backend';
import { anyHeld, Input, recentKeys } from './input';
import { messageOf, type FromWorker, type RunOutcome, type ToWorker } from './messages';
import { newMemory, openMemory } from './shared-memory';

const CRASHED = 'The macro stopped unexpectedly.';
/** A worker that has not reacted to stop by then is stuck in a system call. */
const STOP_TIMEOUT_MS = 1000;
const RELEASE_RETRY_MS = 250;
const EXIT_WAIT_MS = 300;

interface Current {
  run: number;
  stopping: NodeJS.Timeout | null;
  end(outcome: RunOutcome): void;
}

/** Plays macros on a worker thread and makes sure nothing stays pressed, whatever happens to that thread. */
export class Player {
  private readonly buffer = newMemory();
  private readonly memory = openMemory(this.buffer);
  private worker: Worker | null;
  private current: Current | null = null;
  private runs = 0;
  private retry: NodeJS.Timeout | null = null;

  constructor(
    private readonly workerFile: string,
    private readonly launchApp: (appId: string) => Promise<void>,
    private readonly backend: () => Backend | null,
  ) {
    process.on('exit', this.onExit);
    // Started early so the first hotkey press does not have to wait for it.
    this.worker = this.startWorker();
  }

  play(macro: Macro, waitForRelease: string[]): Promise<RunOutcome> {
    this.cancelRetry();
    this.memory.prepare();
    this.worker ??= this.startWorker();
    const run = ++this.runs;
    return new Promise((resolve) => {
      this.current = {
        run,
        stopping: null,
        end: (outcome) => {
          if (this.current?.run !== run) return;
          if (this.current.stopping) clearTimeout(this.current.stopping);
          this.current = null;
          this.memory.setIdle();
          this.releaseLeftovers();
          resolve(outcome);
        },
      };
      this.send({ type: 'play', run, macro, waitForRelease });
    });
  }

  stop(): void {
    if (!this.current || this.current.stopping) return;
    this.memory.stop();
    this.current.stopping = setTimeout(() => void this.worker?.terminate(), STOP_TIMEOUT_MS);
  }

  status = () => this.memory.status();

  /** Keys that a macro is pressing now or let go of a moment ago. */
  recentKeys = () => recentKeys(this.memory.held);

  async dispose(): Promise<void> {
    process.off('exit', this.onExit);
    if (this.current) {
      const { end } = this.current;
      await new Promise<void>((resolve) => {
        this.current!.end = (outcome) => {
          end(outcome);
          resolve();
        };
        this.stop();
      });
    }
    this.cancelRetry();
    await this.worker?.terminate();
  }

  private send(message: ToWorker): void {
    this.worker?.postMessage(message);
    this.memory.wake();
  }

  private startWorker(): Worker {
    const worker = new Worker(this.workerFile, { workerData: { memory: this.buffer }, name: 'frostkey-player' });
    let failure: string | null = null;
    worker.unref();
    worker.on('message', (message: FromWorker) => {
      if (this.current?.run !== message.run) return;
      if (message.type === 'ended') this.current.end(message.outcome);
      else void this.launch(message.run, message.appId);
    });
    worker.on('error', (e) => { failure = messageOf(e); });
    worker.on('exit', () => {
      this.worker = null;
      if (this.current?.stopping) this.current.end({ reason: 'stopped' });
      else this.current?.end({ reason: 'error', error: failure ? `${CRASHED} ${failure}` : CRASHED });
    });
    return worker;
  }

  private async launch(run: number, appId: string): Promise<void> {
    let error: string | null = null;
    try {
      await this.launchApp(appId);
    } catch (e) {
      error = messageOf(e);
    }
    if (this.current?.run === run) this.send({ type: 'launched', run, error });
  }

  /** The worker releases its own keys. This covers a crashed worker and releases Windows refused. */
  private releaseLeftovers(): void {
    if (!anyHeld(this.memory.held)) return;
    const backend = this.backend();
    if (backend) new Input(backend, this.memory.held).releaseAll();
    if (anyHeld(this.memory.held)) this.retry = setTimeout(() => this.releaseLeftovers(), RELEASE_RETRY_MS);
  }

  private cancelRetry(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
  }

  /** Last chance when the app quits without disposing the engine. Only synchronous work is possible here. */
  private onExit = (): void => {
    if (this.current) {
      this.memory.stop();
      this.memory.waitUntilIdle(EXIT_WAIT_MS);
    }
    this.releaseLeftovers();
  };
}
