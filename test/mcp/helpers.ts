import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { onTestFinished } from 'vitest';
import { saveIdentity } from '../../src/main/mcp/identity';
import { createMcpService, type McpService } from '../../src/main/mcp/server';
import { FakeControl } from './fake-control';

export async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'frostkey-test-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

export interface Running {
  control: FakeControl;
  service: McpService;
  home: string;
  dataDir: string;
}
export async function startService(at: { home?: string; dataDir?: string; control?: FakeControl; firstRun?: boolean } = {}): Promise<Running> {
  const home = at.home ?? (await tempDir());
  const dataDir = at.dataDir ?? join(home, 'data');
  // Test files run at the same time, so each service gets a port of its own unless the test is about choosing one.
  if (!at.firstRun && !existsSync(join(dataDir, 'mcp.json'))) {
    await saveIdentity(dataDir, { token: randomBytes(32).toString('base64url'), port: await freePort() });
  }
  const control = at.control ?? new FakeControl();
  const service = createMcpService({ control, version: '1.0.0', dataDir, home, exe: '/opt/frostkey' });
  await service.start();
  onTestFinished(() => service.stop());
  if (!service.endpoint) throw new Error(service.state.error ?? 'not started');
  return { control, service, home, dataDir };
}

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

export async function connectHttp(endpoint: { url: string; token: string }, name = 'claude-code'): Promise<Client> {
  const client = new Client({ name, version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(endpoint.url), {
    requestInit: { headers: { Authorization: `Bearer ${endpoint.token}` } },
  }));
  onTestFinished(() => client.close());
  return client;
}

export interface Reply {
  text: string;
  isError: boolean;
}
export async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<Reply> {
  const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
  return { text: result.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n'), isError: result.isError === true };
}

export async function until(check: () => boolean | Promise<boolean>, what: string, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
