import { randomUUID } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { ClaudeActivity, McpState } from '../../shared/types';
import type { Control } from '../control';
import { INSTRUCTIONS, toolList } from './definitions';
import { discoveryPath, readDiscovery, removeDiscovery, same, writeDiscovery, type Discovery } from './discovery';
import { caller, MCP_PATH, openMcpHttp, type McpHttp } from './http';
import { loadIdentity, newToken, PORTS, saveIdentity, type Identity } from './identity';
import { callTool, type Outcome } from './tools';

const ACTIVITY_LIMIT = 100;
const CLIENT_VISIBLE_MS = 5 * 60_000;
const UPKEEP_MS = 5_000;

/** A way in for one chat turn. Taking it back ends at once whatever was asked for through it. */
export interface Access {
  url: string;
  token: string;
  revoke(): void;
}

export interface McpService {
  readonly state: McpState;
  /** Newest first. */
  readonly activity: ClaudeActivity[];
  /** null while not running. */
  readonly endpoint: { url: string; token: string } | null;
  /** null while not running. */
  lend(): Access | null;
  /** Never rejects. A failure shows up in state. */
  start(): Promise<void>;
  stop(): Promise<void>;
  onChange(listener: () => void): () => void;
}

export function createMcpService(deps: {
  control: Control;
  version: string;
  dataDir: string;
  /** Written to the discovery file. */
  exe?: string;
  /** Home folder that holds the discovery file. */
  home?: string;
}): McpService {
  const { control, version, dataDir, exe = process.execPath } = deps;
  const discoveryFile = discoveryPath(deps.home);
  const listeners = new Set<() => void>();
  const seen = new Map<string, number>();
  let state: McpState = { status: 'off', error: null, clients: [] };
  let activity: ClaudeActivity[] = [];
  let running: { http: McpHttp; me: Discovery; timer: NodeJS.Timeout } | null = null;
  let shutdown = new AbortController();
  let openCalls = 0;
  // Turning the switch off and on quickly must not overlap.
  let queue: Promise<void> = Promise.resolve();
  let announcing: Promise<void> = Promise.resolve();

  const set = (patch: Partial<McpState>): void => {
    state = { ...state, ...patch };
    for (const l of listeners) l();
  };

  const clientName = (server: Server): string => {
    const name = server.getClientVersion()?.name.replace(/[^\p{L}\p{N}\p{P}\p{Zs}]/gu, '').trim().slice(0, 60);
    return name || 'Unknown client';
  };

  function noteClients(names: string[]): void {
    for (const name of names) seen.set(name, Date.now());
    for (const [name, at] of seen) if (Date.now() - at > CLIENT_VISIBLE_MS) seen.delete(name);
    const clients = [...seen].map(([name, lastSeen]) => ({ name, lastSeen })).sort((a, b) => b.lastSeen - a.lastSeen);
    const unchanged = clients.length === state.clients.length
      && clients.every((c, i) => c.name === state.clients[i]!.name && c.lastSeen - state.clients[i]!.lastSeen < 30_000);
    if (!unchanged) set({ clients });
  }

  function createSession(): Server {
    const server = new Server(
      { name: 'frostkey', title: 'Frostkey', version },
      { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
    );
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: toolList() }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }, request) => {
      const client = clientName(server);
      const signal = AbortSignal.any([request.signal, caller.getStore()!, shutdown.signal]);
      const outcome = await untilShutdown(callTool(control, client, params.name, params.arguments, signal));
      if (outcome.activity) {
        activity = [{ id: randomUUID(), at: Date.now(), client, text: outcome.activity, ok: outcome.ok }, ...activity].slice(0, ACTIVITY_LIMIT);
        set({});
      }
      return { content: [{ type: 'text', text: outcome.text }], isError: !outcome.ok };
    });
    return server;
  }

  /** Answers calls that still wait for the person when Frostkey closes, so the client is not left hanging. */
  function untilShutdown(call: Promise<Outcome>): Promise<Outcome> {
    const { signal } = shutdown;
    openCalls++;
    return new Promise<Outcome>((resolve) => {
      const onAbort = () => resolve({ ok: false, text: 'Frostkey was closed or its Claude connection was turned off.', activity: null });
      signal.addEventListener('abort', onAbort, { once: true });
      void call.then((outcome) => {
        signal.removeEventListener('abort', onAbort);
        resolve(outcome);
      });
    }).finally(() => openCalls--);
  }

  async function open(): Promise<void> {
    if (running) return;
    shutdown = new AbortController();
    set({ status: 'starting', error: null });
    try {
      const { http, token } = await listen(await loadIdentity(dataDir));
      const me: Discovery = { url: `http://127.0.0.1:${http.port}${MCP_PATH}`, token, pid: process.pid, exe };
      const timer = setInterval(() => {
        noteClients(http.sweep());
        announcing = announce(me, false);
      }, UPKEEP_MS);
      timer.unref();
      running = { http, me, timer };
      set({ status: 'on' });
      announcing = announce(me, true);
      await announcing;
    } catch (e) {
      set({ status: 'error', error: `The Claude connection could not start. ${(e as Error).message}` });
    }
  }

  async function listen(saved: Identity): Promise<{ http: McpHttp; token: string }> {
    const openWith = (token: string) => (port: number) =>
      openMcpHttp({ port, token, createServer: createSession, onSeen: (server) => noteClients([clientName(server)]) });
    const usual = saved.port === null ? null : await openSavedPort(saved.port, openWith(saved.token));
    if (usual) return { http: usual, token: saved.token };
    // A client that looked for Frostkey on its usual port has shown the token to whoever is there now.
    const token = saved.port === null ? saved.token : newToken();
    const http = await openFreePort(saved.port, openWith(token));
    try {
      await saveIdentity(dataDir, { token, port: saved.port ?? http.port });
    } catch (e) {
      await http.close();
      throw e;
    }
    return { http, token };
  }

  /**
   * Tells the bridge where to find this app. The copy of Frostkey that started last
   * wins. When it goes away, a copy that is still running takes over again.
   */
  async function announce(me: Discovery, takeOver: boolean): Promise<void> {
    const current = await readDiscovery(discoveryFile);
    if (current && (same(current, me) || !takeOver)) return;
    if (running?.me !== me) return;
    try {
      await writeDiscovery(discoveryFile, me);
      if (state.error) set({ error: null });
    } catch (e) {
      const error = `Claude cannot find Frostkey, because ${discoveryFile} could not be saved. ${(e as Error).message}`;
      if (state.error !== error) set({ error });
    }
  }

  async function close(waiting: boolean): Promise<void> {
    if (running) {
      const { http, me, timer } = running;
      running = null;
      clearInterval(timer);
      await announcing;
      await removeDiscovery(discoveryFile, me).catch(() => {});
      waiting ||= openCalls > 0;
      shutdown.abort();
      // Gives those answers a moment to go out.
      if (waiting) await new Promise((r) => setTimeout(r, 100));
      await http.close();
    }
    seen.clear();
    if (state.status !== 'off') set({ status: 'off', error: null, clients: [] });
  }

  return {
    get state() { return state; },
    get activity() { return activity; },
    get endpoint() { return running && { url: running.me.url, token: running.me.token }; },
    lend() {
      if (!running) return null;
      return { url: running.me.url, ...running.http.lend() };
    },
    start: () => (queue = queue.then(open)),
    stop() {
      // Right away, so that nothing starts while the rest is shut down.
      const waiting = openCalls > 0;
      shutdown.abort();
      return (queue = queue.then(() => close(waiting)));
    },
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** null when another program has the port. */
async function openSavedPort(port: number, open: (port: number) => Promise<McpHttp>): Promise<McpHttp | null> {
  // Right after a restart the previous Frostkey may still be letting go of it.
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await open(port);
    } catch (e) {
      if (!portTaken(e)) throw e;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  return null;
}
async function openFreePort(taken: number | null, open: (port: number) => Promise<McpHttp>): Promise<McpHttp> {
  for (const port of PORTS) {
    if (port === taken) continue;
    try {
      return await open(port);
    } catch (e) {
      if (!portTaken(e)) throw e;
    }
  }
  // The system chooses.
  return open(0);
}

/** Windows answers EACCES for ports it has set aside for itself. */
const portTaken = (e: unknown): boolean => ['EADDRINUSE', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '');
