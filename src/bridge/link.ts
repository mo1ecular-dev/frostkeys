import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema, type CallToolRequest, type CallToolResult, type Implementation, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { TOOLS, isToolName } from '../main/mcp/definitions';
import { isRunning, readDiscovery, same, type Discovery } from '../main/mcp/discovery';

// Long enough for the person to approve a run in Frostkey.
const CALL_TIMEOUT_MS = 5 * 60_000;
const QUICK_TIMEOUT_MS = 3_000;

const CLOSED = 'Frostkey is not open, or its Claude connection is turned off. Ask the person to open the Frostkey app and check that the connection is on in Settings, then try again.';
const LOST = 'Frostkey stopped answering while it was working on this, so it may or may not have happened. Check with list_macros or get_status before you try again.';

export interface Link {
  call(params: CallToolRequest['params'], signal: AbortSignal): Promise<CallToolResult>;
  /** The tools of the running app, or null when it is closed. They can be newer than this bridge. */
  tools(): Promise<Tool[] | null>;
  close(): Promise<void>;
}

/** Connection to the Frostkey app that finds it again whenever it is restarted. */
export function createLink(me: () => Implementation): Link {
  let current: { app: Discovery; client: Client; transport: StreamableHTTPClientTransport } | null = null;
  let connecting: Promise<Client | null> | null = null;

  function drop(): void {
    void current?.client.close().catch(() => {});
    current = null;
  }

  /** null when the app is closed. Calls that arrive together share one attempt. */
  function connect(): Promise<Client | null> {
    connecting ??= open().finally(() => (connecting = null));
    return connecting;
  }
  async function open(): Promise<Client | null> {
    const app = await readDiscovery();
    if (current && app && same(current.app, app)) return current.client;
    drop();
    if (!app) return null;
    const transport = new StreamableHTTPClientTransport(new URL(app.url), {
      requestInit: { headers: { Authorization: `Bearer ${app.token}` } },
    });
    const client = new Client(me());
    try {
      await client.connect(transport, { timeout: QUICK_TIMEOUT_MS });
    } catch {
      await client.close().catch(() => {});
      return null;
    }
    current = { app, client, transport };
    return client;
  }

  return {
    async call(params, signal) {
      for (let attempt = 0; ; attempt++) {
        const client = await connect();
        if (!client || !current) return failure(CLOSED);
        const watch = watchApp(current.app);
        try {
          return await client.request({ method: 'tools/call', params }, CallToolResultSchema, {
            signal: AbortSignal.any([signal, watch.gone]), timeout: CALL_TIMEOUT_MS,
          });
        } catch (e) {
          if (signal.aborted) throw e;
          if (current?.client === client) drop();
          const harmless = isToolName(params.name) && !!TOOLS[params.name].annotations.readOnlyHint;
          if (attempt === 0 && (harmless || neverArrived(e))) continue;
          return failure(neverArrived(e) ? CLOSED : LOST);
        } finally {
          watch.stop();
        }
      }
    },
    async tools() {
      const client = await connect();
      if (!client) return null;
      try {
        return (await client.listTools({}, { timeout: QUICK_TIMEOUT_MS })).tools;
      } catch {
        drop();
        return null;
      }
    },
    async close() {
      const open = current;
      current = null;
      if (!open) return;
      await Promise.race([open.transport.terminateSession().catch(() => {}), new Promise((r) => setTimeout(r, 500))]);
      await open.client.close().catch(() => {});
    },
  };
}

/** The connection does not report it when the app goes away in the middle of a call, so keep an eye on the app itself. */
function watchApp(app: Discovery): { gone: AbortSignal; stop(): void } {
  const gone = new AbortController();
  const timer = setInterval(async () => {
    const now = await readDiscovery();
    // Another copy of Frostkey may have taken over the file while this one keeps working.
    const stopped = !now || (now.pid === app.pid && !same(now, app));
    if (stopped || !isRunning(app.pid)) gone.abort();
  }, 1000);
  return { gone: gone.signal, stop: () => clearInterval(timer) };
}

/** True when the app cannot have started on the call, so trying again is safe. */
function neverArrived(e: unknown): boolean {
  // 401 and 404 mean the app was restarted and no longer knows this session or token.
  if (e instanceof StreamableHTTPError) return e.code === 401 || e.code === 404;
  const cause = (e as { cause?: { code?: string } }).cause;
  return cause?.code === 'ECONNREFUSED';
}

const failure = (text: string): CallToolResult => ({ content: [{ type: 'text', text }], isError: true });
