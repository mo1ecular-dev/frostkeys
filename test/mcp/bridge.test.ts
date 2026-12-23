import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { unpackExtension, validateManifest } from '@anthropic-ai/mcpb';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { toolList, TOOLS } from '../../src/main/mcp/definitions';
import { buildDesktopExtension, connectClaudeCode, connectInfo } from '../../src/main/mcp/connect';
import type { Step } from '../../src/shared/types';
import { call, startService, tempDir, until } from './helpers';

const root = join(import.meta.dirname, '../..');
let out = '';
let bridgeFile = '';
beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), 'frostkey-bridge-'));
  bridgeFile = join(out, 'mcp-bridge.cjs');
  // The same settings as scripts/build.mjs.
  await build({
    entryPoints: [join(root, 'src/bridge/index.ts')], outfile: bridgeFile, bundle: true, platform: 'node', format: 'cjs', target: 'node22',
    minify: true, legalComments: 'none', logLevel: 'silent',
  });
});
afterAll(() => rmSync(out, { recursive: true, force: true }));

/** Starts the bridge the way Claude Desktop does. */
async function startBridge(home: string, file = bridgeFile): Promise<{ client: Client; transport: StdioClientTransport }> {
  const transport = new StdioClientTransport({ command: process.execPath, args: [file], env: { HOME: home, USERPROFILE: home }, stderr: 'pipe' });
  const client = new Client({ name: 'claude-ai', version: '9' });
  // Anything on stdout that is not a protocol message ends up here.
  client.onerror = (e) => { throw e; };
  await client.connect(transport);
  onTestFinished(() => client.close());
  return { client, transport };
}

describe('bridge', () => {
  it('starts and lists its tools while the app is closed', async () => {
    const { client } = await startBridge(await tempDir());
    expect((await client.listTools()).tools).toEqual(toolList());
    expect(client.getServerVersion()).toMatchObject({ name: 'frostkey', version: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version });
    expect(client.getInstructions()).toContain('run_macro');
    const reply = await call(client, 'list_macros');
    expect(reply).toMatchObject({ isError: true, text: expect.stringContaining('Ask the person to open the Frostkey app') });
  });

  it('passes calls on under the name of the real client', async () => {
    const { home, control, service } = await startService();
    const { client } = await startBridge(home);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(Object.keys(TOOLS));
    const macro = control.add('Trail', [{ id: 'p', type: 'path', points: Array.from({ length: 900 }, (_, i): [number, number, number] => [8, i, i]) }]);
    expect((await call(client, 'get_macro', { macro: 'Trail' })).text).toContain('900 points');
    await call(client, 'create_macro', { name: 'Jump ❄️', steps: [{ type: 'key', code: 'space' }] });
    expect(control.macros[0]).toMatchObject({ name: 'Jump ❄️', steps: [{ code: 'Space' }] });
    expect(await call(client, 'edit_steps', { macro: macro.id, edits: [{ op: 'remove', ids: ['nope'] }] })).toMatchObject({ isError: true });
    expect((control.get(macro.id).steps[0] as Extract<Step, { type: 'path' }>).points).toHaveLength(900);
    await call(client, 'run_macro', { macro: 'Trail' });
    expect(control.log).toEqual(['run Trail for claude-ai']);
    expect(service.activity[0]).toMatchObject({ client: 'claude-ai', text: 'Started "Trail".' });
    expect(service.state.clients.map((c) => c.name)).toEqual(['claude-ai']);
  });

  it('stays connected while the app starts later, restarts, and changes its address', async () => {
    const home = await tempDir();
    const { client } = await startBridge(home);
    expect((await call(client, 'get_status')).isError).toBe(true);

    const first = await startService({ home, dataDir: join(home, 'one') });
    expect(await call(client, 'get_status')).toMatchObject({ isError: false });
    await first.service.stop();
    expect((await call(client, 'get_status')).isError).toBe(true);
    // Same address and token, but the old session is gone.
    await first.service.start();
    expect((await call(client, 'create_macro', { name: 'Again', steps: [] })).isError).toBe(false);
    expect(first.control.macros).toHaveLength(1);
    await first.service.stop();

    const second = await startService({ home, dataDir: join(home, 'two') });
    expect(second.service.endpoint).not.toEqual(first.service.endpoint);
    await call(client, 'create_macro', { name: 'New home', steps: [] });
    expect(second.control.macros.map((m) => m.name)).toEqual(['New home']);
  });

  it('reports it when the app dies in the middle of a call', async () => {
    const home = await tempDir();
    // A process of its own, because it has to be killed the hard way.
    const appFile = join(out, 'app.cjs');
    await build({
      stdin: {
        contents: `
          import { createMcpService } from './src/main/mcp/server';
          import { FakeControl } from './test/mcp/fake-control';
          const control = new FakeControl();
          control.add('One', []);
          control.approve = () => new Promise(() => console.log('waiting'));
          void createMcpService({ control, version: '1', dataDir: ${JSON.stringify(join(home, 'data'))}, home: ${JSON.stringify(home)} }).start().then(() => console.log('ready'));`,
        resolveDir: root, loader: 'ts',
      },
      outfile: appFile, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
    });
    const app = spawn(process.execPath, [appFile]);
    onTestFinished(() => void app.kill('SIGKILL'));
    let output = '';
    app.stdout.on('data', (d) => (output += d));
    await until(() => output.includes('ready'), 'the app');
    const { client } = await startBridge(home);
    const reply = call(client, 'run_macro', { macro: 'One' });
    await until(() => output.includes('waiting'), 'the call to arrive');
    app.kill('SIGKILL');
    expect(await reply).toMatchObject({ isError: true, text: expect.stringContaining('may or may not have happened') });
    expect(await call(client, 'get_status')).toMatchObject({ isError: true, text: expect.stringContaining('not open') });
  });

  it.each(['cancelled', 'killed'])('takes a question back when the call is %s', async (ending) => {
    const { home, control } = await startService();
    control.add('One', []);
    let sayYes = () => {};
    control.approve = () => new Promise((resolve) => (sayYes = resolve));
    const { client, transport } = await startBridge(home);
    const cancel = new AbortController();
    void client.callTool({ name: 'run_macro', arguments: { macro: 'One' } }, undefined, { signal: cancel.signal }).catch(() => {});
    await until(() => control.asking === 1, 'the question');
    if (ending === 'cancelled') cancel.abort();
    else process.kill(transport.pid!, 'SIGKILL');
    await until(() => control.asking === 0, 'the question to go away', 2000);
    sayYes();
    await new Promise((r) => setTimeout(r, 50));
    expect(control.log).toEqual([]);
  });

  it('ignores files that point somewhere else', async () => {
    const { home } = await startService();
    writeFileSync(join(home, '.frostkey', 'endpoint.json'), JSON.stringify({ url: 'http://evil.example:80/mcp', token: 't', pid: process.pid, exe: '' }));
    const { client } = await startBridge(home);
    expect((await call(client, 'get_status')).text).toContain('not open');
  });

  it('quits when Claude Desktop goes away', async () => {
    const { home } = await startService();
    const child = spawn(process.execPath, [bridgeFile], { env: { HOME: home, USERPROFILE: home } });
    onTestFinished(() => void child.kill('SIGKILL'));
    let text = '';
    child.stdout.on('data', (d) => (text += d));
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } })}\n`);
    await until(() => text.includes('\n'), 'the first answer');
    for (const line of text.trim().split('\n')) expect(JSON.parse(line).jsonrpc).toBe('2.0');
    child.stdin.end();
    await until(() => child.exitCode === 0, 'the bridge to quit', 3000);
  });
});

describe('Claude Desktop extension', () => {
  it('is a valid package whose bridge starts', async () => {
    const dir = await tempDir();
    const iconFile = join(dir, 'icon.png');
    writeFileSync(iconFile, png());
    const file = await buildDesktopExtension({ bridgeFile, outDir: join(dir, 'out'), version: '1.2.3', iconFile });
    expect(file).toBe(join(dir, 'out', 'Frostkey.mcpb'));
    // Building it again replaces it.
    expect(readFileSync(await buildDesktopExtension({ bridgeFile, outDir: join(dir, 'out'), version: '1.2.3', iconFile }))).toEqual(readFileSync(file));

    const unpacked = join(dir, 'unpacked');
    expect(await unpackExtension({ mcpbPath: file, outputDir: unpacked, silent: true })).toBe(true);
    expect(validateManifest(join(unpacked, 'manifest.json'))).toBe(true);
    expect(readFileSync(join(unpacked, 'server/index.cjs'))).toEqual(readFileSync(bridgeFile));
    expect(readFileSync(join(unpacked, 'icon.png'))).toEqual(readFileSync(iconFile));
    expect(execFileSync('unzip', ['-t', file]).toString()).toContain('No errors detected');

    const manifest = JSON.parse(readFileSync(join(unpacked, 'manifest.json'), 'utf8'));
    expect(manifest).toMatchObject({ version: '1.2.3', server: { type: 'node', entry_point: 'server/index.cjs' } });
    expect(manifest.tools.map((t: { name: string }) => t.name)).toEqual(Object.keys(TOOLS));
    const { home } = await startService();
    const entry = manifest.server.mcp_config.args[0].replace('${__dirname}', unpacked);
    const { client } = await startBridge(home, entry);
    expect((await call(client, 'get_status')).text).toContain('Nothing is playing.');
  });
  it('works without an icon', async () => {
    const dir = await tempDir();
    const file = await buildDesktopExtension({ bridgeFile, outDir: dir, version: '1.0.0' });
    await unpackExtension({ mcpbPath: file, outputDir: join(dir, 'u'), silent: true });
    expect(validateManifest(join(dir, 'u', 'manifest.json'))).toBe(true);
  });
});

describe('Claude Code connection', () => {
  const app = 'C:\\Users\\Tom & Jo\\AppData\\Local\\Programs\\Frostkey';
  const bridge = { command: `${app}\\Frostkey.exe`, args: [`${app}\\resources\\mcp-bridge.cjs`], env: { ELECTRON_RUN_AS_NODE: '1' } };

  it('is one line to paste, or JSON for other apps', () => {
    const info = connectInfo(bridge);
    expect(info.claudeCodeCommand).toBe(
      `claude mcp add --env ELECTRON_RUN_AS_NODE=1 --scope user frostkey -- "${app}\\Frostkey.exe" "${app}\\resources\\mcp-bridge.cjs"`,
    );
    expect(JSON.parse(info.configJson)).toEqual({ mcpServers: { frostkey: bridge } });
  });

  const fakeClaude = async (script: string) => {
    const dir = await tempDir();
    const file = join(dir, 'claude');
    writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${dir}/log"\n${script}\n`, { mode: 0o755 });
    return { claude: { file, viaShell: false }, log: () => readFileSync(join(dir, 'log'), 'utf8').trim().split('\n') };
  };
  it('replaces an older entry', async () => {
    const { claude, log } = await fakeClaude('[ "$2" = add ]');
    await connectClaudeCode({ claude, bridge });
    expect(log()).toEqual([
      'mcp remove --scope user frostkey',
      `mcp add --env ELECTRON_RUN_AS_NODE=1 --scope user frostkey -- ${bridge.command} ${bridge.args[0]}`,
    ]);
  });
  it('says why it failed', async () => {
    const { claude } = await fakeClaude('echo "Cannot add server"; exit 1');
    await expect(connectClaudeCode({ claude, bridge })).rejects.toThrow('Claude Code could not be connected. It said: Cannot add server');
    await expect(connectClaudeCode({ claude: { file: '/nowhere/claude', viaShell: false }, bridge })).rejects.toThrow('could not be started');
  });
});

/** A tiny but real PNG. */
function png(): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.alloc(5))), chunk('IEND', Buffer.alloc(0))]);
}
