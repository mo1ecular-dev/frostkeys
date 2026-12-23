/** Shared helpers for the runnable end-to-end checks. They need Linux with Xvfb, xdotool and xterm. */
import { build } from 'esbuild';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import koffi from 'koffi';

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const dir = mkdtempSync(join(tmpdir(), 'frostkey-e2e-'));
const root = fileURLToPath(new URL('../../..', import.meta.url));
const children: ChildProcess[] = [];

process.on('exit', () => {
  // A little later, because Xlib ends this process with an error when its server goes away first.
  const pids = children.reverse().map((c) => c.pid).join(' ');
  spawn('sh', ['-c', `sleep 0.5; kill ${pids}`], { detached: true, stdio: 'ignore' }).unref();
  rmSync(dir, { recursive: true, force: true });
});

/** Starts a virtual screen on the first free display from :80 to :89 and points this process at it. */
export async function startScreen(size = '1280x800'): Promise<void> {
  process.env.LC_ALL = 'C.UTF-8';
  for (let n = 80; n < 90; n++) {
    if (inUse(n)) continue;
    const server = spawn('Xvfb', [`:${n}`, '-screen', '0', `${size}x24`, '-nolisten', 'tcp'], { stdio: 'ignore' });
    children.push(server);
    process.env.DISPLAY = `:${n}`;
    for (let i = 0; i < 100 && server.exitCode === null; i++) {
      await sleep(50);
      try {
        execFileSync('xdotool', ['getmouselocation'], { stdio: 'ignore' });
        if (server.exitCode === null) return;
      } catch { /* not up yet */ }
    }
  }
  throw new Error('No free display between :80 and :89.');
}
function inUse(display: number): boolean {
  try {
    process.kill(Number(readFileSync(`/tmp/.X${display}-lock`, 'utf8')), 0);
    return true;
  } catch {
    return false;
  }
}

export function run(command: string, args: string[]): ChildProcess {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'inherit'] });
  children.push(child);
  return child;
}
export const xdo = (...args: (string | number)[]): string => execFileSync('xdotool', args.map(String), { encoding: 'utf8' }).trim();
export function pointer(): string {
  const [, x, y] = /x:(-?\d+) y:(-?\d+)/.exec(xdo('getmouselocation'))!;
  return `${x},${y}`;
}

/** Same settings as scripts/build.mjs. `banner` lets a test break the worker on purpose. */
export async function buildWorker(name = 'player-worker', banner = ''): Promise<string> {
  const outfile = join(root, 'node_modules/.cache/frostkey-e2e', `${name}-${process.pid}.cjs`);
  await build({
    entryPoints: [join(root, 'src/main/engine/worker.ts')], outfile, bundle: true, platform: 'node', format: 'cjs', target: 'node22',
    minify: true, external: ['electron', 'koffi', 'uiohook-napi'], logLevel: 'warning', banner: { js: banner },
  });
  process.on('exit', () => rmSync(outfile, { force: true }));
  return outfile;
}

/** Every key the X server considers down, as X keycodes. Read independently of the engine. */
export function openKeymap() {
  const x11 = koffi.load('libX11.so.6');
  const display = x11.func('void *XOpenDisplay(const char *name)')(null);
  const query = x11.func('int XQueryKeymap(void *display, _Out_ uint8_t *keys)');
  return (): number[] => {
    const keys = new Uint8Array(32);
    query(display, keys);
    return Array.from({ length: 256 }, (_, i) => i).filter((i) => keys[i >> 3]! & (1 << (i & 7)));
  };
}

export interface Seen { type: number; time: number; keycode?: number; x?: number; y?: number; button?: number; rotation?: number; direction?: number }
/** A second process that reports all input it sees, with the X server's own time stamps. */
export async function startListener() {
  const child = run(process.execPath, [fileURLToPath(new URL('listener.cjs', import.meta.url))]);
  let seen: Seen[] = [];
  await new Promise<void>((ready) => {
    createInterface({ input: child.stdout! }).on('line', (line) => {
      if (line === 'ready') ready();
      else if (line.startsWith('{')) seen.push(JSON.parse(line) as Seen);
    });
  });
  return {
    /** Everything since the last call. */
    async take(): Promise<Seen[]> {
      await sleep(120);
      const all = seen;
      seen = [];
      return all;
    },
  };
}

let failures = 0;
export function check(name: string, ok: boolean, detail: unknown = ''): void {
  if (!ok) failures++;
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${text ? `  (${text})` : ''}`);
}
export function finish(): never {
  console.log(failures ? `${failures} failed` : 'all passed');
  process.exit(failures ? 1 : 0);
}
export const stats = (values: number[]) => {
  const abs = values.map(Math.abs).sort((a, b) => a - b);
  return {
    n: abs.length,
    mean: Number((abs.reduce((s, v) => s + v, 0) / abs.length).toFixed(3)),
    p99: Number(abs[Math.floor(abs.length * 0.99)]!.toFixed(3)),
    max: Number(abs.at(-1)!.toFixed(3)),
  };
};
