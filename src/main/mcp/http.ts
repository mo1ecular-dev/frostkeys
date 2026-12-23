import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { newToken } from './identity';

export const MCP_PATH = '/mcp';
/** Room for the largest macro Frostkey accepts, and nothing beyond that. */
export const MAX_BODY_BYTES = 8 * 1024 * 1024;
const IDLE_SESSION_MS = 60 * 60_000;

/** Aborts when the client of the request that is being handled hangs up, or its key is taken back. */
export const caller = new AsyncLocalStorage<AbortSignal>();

/** A token that lets a client in, kept as a hash. */
interface Key {
  hash: Buffer;
  revoked: AbortController;
}
const keyFor = (token: string): Key => ({ hash: digest(`Bearer ${token}`), revoked: new AbortController() });

interface Session {
  key: Key;
  server: Server;
  transport: StreamableHTTPServerTransport;
  lastSeen: number;
  /** Open event streams. A client that keeps one open is still connected, even when it is quiet. */
  streams: number;
}

export interface McpHttp {
  readonly port: number;
  /** A second token. Taking it back ends at once whatever was asked for with it. */
  lend(): { token: string; revoke(): void };
  /** Names of clients that are connected right now. Also forgets sessions that were left behind. */
  sweep(): string[];
  close(): Promise<void>;
}

/** Serves MCP on 127.0.0.1. Rejects when the port cannot be used. */
export async function openMcpHttp(opts: {
  port: number;
  token: string;
  createServer(): Server;
  /** Called for every accepted request once the client has said who it is. */
  onSeen(server: Server): void;
}): Promise<McpHttp> {
  const sessions = new Map<string, Session>();
  const keys = new Set([keyFor(opts.token)]);
  let port = 0;

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // A web page can reach this port too. Browsers always name the page in Origin on such requests,
    // and a rebound domain shows up in Host, so both are refused before anything else.
    const host = req.headers.host?.toLowerCase();
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return refuse(res, 403, 'Unknown host.');
    if (req.headers.origin !== undefined) return refuse(res, 403, 'Web pages cannot use Frostkey.');
    if (req.url?.split('?')[0] !== MCP_PATH) return refuse(res, 404, 'Not found.');
    const given = digest(req.headers.authorization ?? '');
    const key = [...keys].find((k) => timingSafeEqual(k.hash, given));
    if (!key) {
      return refuse(res, 401, 'The token is missing or wrong. Connect Claude again from Frostkey.', { 'www-authenticate': 'Bearer' });
    }

    // Nothing else tells the tools that a client was closed in the middle of a call.
    const gone = new AbortController();
    res.once('close', () => gone.abort());

    const id = req.headers['mcp-session-id'];
    const found = typeof id === 'string' ? sessions.get(id) : undefined;
    const known = found?.key === key ? found : undefined;
    // 404 tells clients to start a new session, for example after Frostkey was restarted.
    if (id !== undefined && !known) return refuse(res, 404, 'Session not found', {}, -32001);
    const session = known ?? (await openSession(key));

    session.lastSeen = Date.now();
    if (req.method === 'GET') {
      session.streams++;
      res.once('close', () => {
        session.streams--;
        session.lastSeen = Date.now();
      });
    }
    await caller.run(AbortSignal.any([gone.signal, key.revoked.signal]), () => session.transport.handleRequest(req, res));
    if (!session.transport.sessionId) await session.server.close();
    else if (session.server.getClientVersion()) opts.onSeen(session.server);
  }

  async function openSession(key: Key): Promise<Session> {
    const server = opts.createServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      maxRequestBodySize: MAX_BODY_BYTES,
      onsessioninitialized: (id) => void sessions.set(id, session),
    });
    const session: Session = { key, server, transport, lastSeen: Date.now(), streams: 0 };
    server.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    await server.connect(transport);
    return session;
  }

  const http = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) refuse(res, 500, 'Something went wrong in Frostkey.');
      else res.destroy();
    });
  });
  await listen(http, opts.port);
  port = (http.address() as AddressInfo).port;

  return {
    port,
    lend() {
      const token = newToken();
      const key = keyFor(token);
      keys.add(key);
      return {
        token,
        revoke() {
          keys.delete(key);
          key.revoked.abort();
          for (const s of sessions.values()) if (s.key === key) void s.server.close();
        },
      };
    },
    sweep() {
      const connected: string[] = [];
      for (const s of sessions.values()) {
        const name = s.server.getClientVersion()?.name;
        if (s.streams > 0 && name) connected.push(name);
        else if (s.streams === 0 && Date.now() - s.lastSeen > IDLE_SESSION_MS) void s.server.close();
      }
      return connected;
    },
    async close() {
      const closed = new Promise<void>((resolve) => http.close(() => resolve()));
      await Promise.allSettled([...sessions.values()].map((s) => s.server.close()));
      http.closeAllConnections();
      await closed;
    },
  };
}

const listen = (http: HttpServer, port: number): Promise<void> =>
  new Promise((resolve, reject) => {
    http.once('error', reject);
    http.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
      http.off('error', reject);
      resolve();
    });
  });

/** Equal lengths, so comparing them says nothing about the token. */
const digest = (text: string): Buffer => createHash('sha256').update(text).digest();

function refuse(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}, code = -32000): void {
  // The rest of the request is never read, so the connection cannot be used again.
  res.writeHead(status, { 'content-type': 'application/json', connection: 'close', ...headers });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }));
}
