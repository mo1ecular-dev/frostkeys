import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import { join } from 'node:path';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { describe, expect, it, onTestFinished } from 'vitest';
import { toolList, TOOLS } from '../../src/main/mcp/definitions';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { MAX_BODY_BYTES } from '../../src/main/mcp/http';
import { PORTS } from '../../src/main/mcp/identity';
import type { Access } from '../../src/main/mcp/server';
import { callTool } from '../../src/main/mcp/tools';
import type { Step } from '../../src/shared/types';
import { FakeControl } from './fake-control';
import { call, connectHttp, startService, tempDir, until } from './helpers';

const initialize = JSON.stringify({
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '1' } },
});

/** Plain HTTP, because fetch does not let a test choose Host or Origin. */
function raw(url: string, headers: Record<string, string>, body: string | null = initialize, method = 'POST') {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = request(url, { method, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers } }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d)).on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: text })).on('error', reject);
    });
    req.on('error', reject);
    req.end(body ?? undefined);
  });
}

describe('who may connect', () => {
  it('needs the token', async () => {
    const { service } = await startService();
    const { url, token } = service.endpoint!;
    expect(token).toMatch(/^[\w-]{43}$/);
    const attempts: Record<string, string>[] = [{}, { authorization: 'Bearer nope' }, { authorization: token }, { authorization: `Bearer ${token}x` }];
    for (const headers of attempts) {
      const res = await raw(url, headers);
      expect(res.status).toBe(401);
      expect(res.headers['www-authenticate']).toBe('Bearer');
      expect(res.body).not.toContain(token);
    }
    expect((await raw(url, { authorization: `Bearer ${token}` })).status).toBe(200);
  });
  it('refuses web pages and foreign host names, even with the token', async () => {
    const { service } = await startService();
    const { url, token } = service.endpoint!;
    const authorization = `Bearer ${token}`;
    const port = new URL(url).port;
    for (const origin of ['https://evil.example', 'null', `http://127.0.0.1:${port}`]) {
      expect((await raw(url, { authorization, origin })).status, origin).toBe(403);
    }
    for (const host of ['evil.example', `evil.example:${port}`, '127.0.0.1', `127.0.0.1:${Number(port) + 1}`, `127.0.0.1.evil.example:${port}`]) {
      expect((await raw(url, { authorization, host })).status, host).toBe(403);
    }
    expect((await raw(url, { authorization, host: `localhost:${port}` })).status).toBe(200);
  });
  it('answers only on its own path, and only on this computer', async () => {
    const { service } = await startService();
    const { url, token } = service.endpoint!;
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect((await raw(url.replace('/mcp', '/.well-known/oauth-protected-resource'), {}, null, 'GET')).status).toBe(404);
    expect((await raw(url, { authorization: `Bearer ${token}`, 'mcp-session-id': 'gone' })).status).toBe(404);
    expect((await raw(url, { authorization: `Bearer ${token}` }, '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')).status).toBe(400);
    expect((await raw(url, { authorization: `Bearer ${token}` }, 'not json')).status).toBe(400);
  });
  it('refuses bodies that are too large', async () => {
    const { service } = await startService();
    const { url, token } = service.endpoint!;
    const res = await raw(url, { authorization: `Bearer ${token}` }, `"${'x'.repeat(MAX_BODY_BYTES)}"`).catch((e: Error) => e);
    // The server may hang up before the client is done sending.
    if (res instanceof Error) expect(res.message).toMatch(/ECONNRESET|EPIPE/);
    else expect(res.status).toBe(413);
    await connectHttp(service.endpoint!);
  });
});

describe('tools', () => {
  it('are listed with the shared definitions and instructions', async () => {
    const { service } = await startService();
    const client = await connectHttp(service.endpoint!);
    expect((await client.listTools()).tools).toEqual(toolList());
    expect(client.getInstructions()).toContain('Frostkey');
    expect(client.getServerVersion()).toMatchObject({ name: 'frostkey', version: '1.0.0' });
  });

  it('all work', async () => {
    const { service, control } = await startService();
    const client = await connectHttp(service.endpoint!, 'claude-ai');
    const used = new Set<string>();
    const run = async (name: string, args: Record<string, unknown> = {}) => {
      used.add(name);
      const reply = await call(client, name, args);
      expect(reply.isError, reply.text).toBe(false);
      return reply.text;
    };

    expect(await run('list_macros')).toContain('no macros yet');
    const created = await run('create_macro', {
      name: 'Auto fisher', hotkey: 'ctrl+f6', playback: { times: 3 },
      steps: [{ type: 'key', code: 'w', action: 'down' }, { type: 'wait', ms: 500 }, { type: 'repeat', times: 2, steps: [{ type: 'click' }] }],
    });
    const macro = control.macros[0]!;
    expect(created).toContain(`(id ${macro.id}): 4 steps, 580 ms per round, plays 3 times, hotkey Ctrl + F6 (off until the person turns it on in Frostkey).`);
    expect(created).toContain('Note: W is pressed down and never released.');
    expect(macro.steps).toMatchObject([{ code: 'KeyW', action: 'down', holdMs: 40 }, { ms: 500 }, { times: 2, steps: [{ button: 'left', at: null }] }]);
    expect(macro.playback).toEqual({ mode: 'times', times: 3, speed: 1, gapMs: 0 });

    expect(await run('list_macros')).toContain('"Auto fisher"');
    const shown = await run('get_macro', { macro: 'auto fisher' });
    const waitId = macro.steps[1]!.id.slice(0, 8);
    expect(shown).toContain(`{"id":"${waitId}","type":"wait","ms":500}`);

    expect(await run('update_macro', { macro: macro.id, name: 'Fisher', playback: { speed: 2 } })).toContain('290 ms per round, plays 3 times, 2x speed');
    expect(control.macros[0]).toMatchObject({ name: 'Fisher', steps: macro.steps, hotkey: { code: 'F6' }, playback: { mode: 'times', times: 3, speed: 2 } });
    await run('update_macro', { macro: macro.id, hotkey: null });
    expect(control.macros[0]!.hotkey).toBeNull();

    const edited = await run('edit_steps', {
      macro: 'Fisher',
      edits: [{ op: 'update', ids: [waitId], set: { ms: 50 } }, { op: 'insert', steps: [{ type: 'key', code: 'w', action: 'up' }] }],
    });
    expect(edited).toContain('Steps now:');
    expect(edited).not.toContain('Note:');
    expect(control.macros[0]!.steps).toMatchObject([{}, { ms: 50 }, {}, { code: 'KeyW', action: 'up' }]);

    expect(await run('run_macro', { macro: 'Fisher' })).toBe('Started "Fisher".');
    expect(await run('get_status')).toContain('Playing "Fisher", round 1 of 1.');
    expect(await run('stop_macro')).toBe('Stopped "Fisher".');
    expect(await run('stop_macro')).toBe('Nothing was playing.');
    expect(await run('list_apps')).toContain('"Roblox"');
    expect(await run('launch_app', { app: 'roblox' })).toBe('Opened "Roblox".');
    expect(await run('list_keys')).toContain('ArrowUp (Up)');
    expect(await run('delete_macro', { macro: macro.id })).toBe('Deleted "Fisher". The person can undo this in Frostkey.');
    expect(control.macros).toEqual([]);

    expect(control.log).toEqual(['run Fisher for claude-ai', 'stop', 'launch Roblox for claude-ai', 'delete Fisher for claude']);
    expect([...used].sort()).toEqual(Object.keys(TOOLS).sort());
    expect(service.activity.map((a) => a.text)).toEqual([
      'Deleted "Fisher".', 'Opened "Roblox".', 'Stopped "Fisher".', 'Started "Fisher".', 'Edited the steps of "Fisher".', 'Changed "Fisher".',
      'Renamed "Auto fisher" to "Fisher".', 'Created "Auto fisher".',
    ]);
    expect(service.activity.every((a) => a.ok && a.client === 'claude-ai')).toBe(true);
    await until(() => service.state.clients[0]?.name === 'claude-ai', 'the client to show up');
  });

  it('answer mistakes with plain sentences and change nothing', async () => {
    const { service, control } = await startService();
    const client = await connectHttp(service.endpoint!);
    const macro = control.add('One', [{ id: 'a', type: 'wait', ms: 5 }]);
    const cases: [string, Record<string, unknown>, RegExp][] = [
      ['create_macro', {}, /^name is missing\.$/],
      ['create_macro', { name: 'x', steps: [{ type: 'wait', ms: 1 }, { type: 'jump' }] }, /^Step 2: type must be key, text/],
      ['create_macro', { name: 'x', steps: [{ type: 'key', code: 'E' }, { type: 'key' }] }, /^Step 2: code is missing\.$/],
      ['create_macro', { name: 'x', steps: [], hotkey: 'e' }, /on its own would block normal typing/],
      ['create_macro', { name: 'x', steps: [], hotkey: 'F7' }, /recording/],
      ['create_macro', { name: 'x', steps: [], playback: { speed: 9 } }, /^playback speed must be at most 4\.$/],
      ['update_macro', { macro: 'One' }, /^Nothing to change/],
      ['update_macro', { macro: 'Two', name: 'x' }, /^There is no macro "Two"/],
      ['edit_steps', { macro: 'One', edits: [{ op: 'remove', ids: ['a'] }, { op: 'remove', ids: ['a'] }] }, /^Edit 2 .*Nothing was changed\.$/],
      ['edit_steps', { macro: 'One', edits: [{ op: 'swap' }] }, /^Edit 1: op must be "update", .* or "replace"\.$/],
      ['launch_app', { app: 'Steam' }, /^There is no app "Steam"/],
      ['get_macro', { macro: 'One', from: 5 }, /^There is only 1 step\.$/],
      ['nope', {}, /no tool called "nope"/],
    ];
    for (const [name, args, message] of cases) {
      const reply = await call(client, name, args);
      expect(reply.isError, name).toBe(true);
      expect(reply.text).toMatch(message);
    }
    expect(control.macros).toEqual([macro]);
    expect(service.activity[0]).toMatchObject({ ok: false, client: 'claude-code', text: expect.stringMatching(/^Could not open an app\. There is no app/) });
  });

  it('say when a hotkey waits for the person', async () => {
    const { service, control } = await startService();
    const client = await connectHttp(service.endpoint!);
    const hotkey = { code: 'F9', ctrl: false, alt: false, shift: false, meta: false };
    const mine = control.createMacro({ name: 'Mine', steps: [], hotkey });
    const waits = 'F9 (off until the person turns it on in Frostkey)';
    const note = 'Note: F9 does not start this macro yet. Ask the person to look at the macro in Frostkey and turn the hotkey on there.';
    expect((await call(client, 'list_macros')).text).toMatch(/hotkey F9\.$/);
    expect((await call(client, 'get_status')).text).toContain('F9 ("Mine")');

    const steps = [{ type: 'click' }];
    for (const [tool, args] of [['edit_steps', { edits: [{ op: 'insert', steps }] }], ['update_macro', { steps }]] as const) {
      const { text } = await call(client, tool, { macro: mine.id, ...args });
      expect(text).toContain(waits);
      expect(text).toContain(note);
    }
    for (const tool of ['list_macros', 'get_macro']) expect((await call(client, tool, { macro: mine.id })).text).toContain(waits);
    expect((await call(client, 'get_status')).text).toContain('F9 ("Mine", off until the person turns it on in Frostkey)');
    expect((await call(client, 'update_macro', { macro: mine.id, hotkey: null })).text).not.toContain('Note');
    expect((await call(client, 'create_macro', { name: 'New', steps, hotkey: 'F9' })).text).toContain(note);
    expect((await call(client, 'create_macro', { name: 'No key', steps })).text).not.toContain('Note');
    for (const tool of ['update_macro', 'edit_steps', 'delete_macro'] as const) expect(TOOLS[tool].description).toMatch(/They can undo (it|the change) in Frostkey/);
  });

  it('pass on what the person decided', async () => {
    const { service, control } = await startService();
    const client = await connectHttp(service.endpoint!);
    control.add('One', []);
    control.approve = async () => { throw new Error('The person said no in Frostkey.'); };
    expect(await call(client, 'run_macro', { macro: 'One' })).toEqual({ isError: true, text: 'The person said no in Frostkey.' });
    expect(service.activity[0]).toMatchObject({ ok: false, text: 'Could not start a macro. The person said no in Frostkey.' });
  });

  it('show recordings in short form and keep them intact', async () => {
    const { service, control } = await startService();
    const client = await connectHttp(service.endpoint!);
    const points: [number, number, number][] = Array.from({ length: 5000 }, (_, i) => [8, i % 1920, i % 1080]);
    const steps: Step[] = [{ id: 'trail-0001', type: 'path', points }, ...Array.from({ length: 700 }, (_, i): Step => ({ id: `wait-${i}-xxxxxx`, type: 'wait', ms: i }))];
    const macro = control.add('Recording', steps);

    const first = (await call(client, 'get_macro', { macro: macro.id })).text;
    expect(first).toContain('5000 points over 40 s');
    expect(first).toContain('Steps 1 to 300 of 701. Pass from: 301 to read on.');
    expect(first.length).toBeLessThan(20_000);
    expect((await call(client, 'get_macro', { macro: macro.id, from: 601 })).text).toContain('Steps 601 to 701 of 701. Change');
    expect((await call(client, 'get_macro', { macro: macro.id, pathPoints: true })).text.length).toBeGreaterThan(50_000);

    await call(client, 'edit_steps', { macro: macro.id, edits: [{ op: 'move', ids: ['trail-00'], position: 'end' }] });
    expect(control.macros[0]!.steps.at(-1)).toEqual(steps[0]);
    await call(client, 'update_macro', { macro: macro.id, steps: [{ type: 'path', id: 'trail-00' }] });
    expect(control.macros[0]!.steps).toEqual([steps[0]]);

    const many = control.add('Looped', [{ id: 'loop', type: 'repeat', times: 2, steps: steps.slice(1) }]);
    expect((await call(client, 'get_macro', { macro: many.id })).text).toContain('700 steps. Use get_macro with inside');
    expect((await call(client, 'get_macro', { macro: many.id, inside: 'loop', from: 700 })).text).toContain('"ms":699');
  });
});

describe('a call that nobody waits for any more', () => {
  type Started = Awaited<ReturnType<typeof startService>>;
  const endings: Record<string, (at: Started & { client: Client; cancel: AbortController; access: Access }) => unknown> = {
    'is cancelled': ({ cancel }) => cancel.abort(),
    'loses its connection': ({ client }) => client.close(),
    'loses its session': ({ client }) => (client.transport as StreamableHTTPClientTransport).terminateSession(),
    'loses its key': ({ access }) => access.revoke(),
    'is cut off by the switch': ({ service }) => void service.stop(),
  };
  const atOnce = ['loses its key', 'is cut off by the switch'];

  describe.each([['run_macro', { macro: 'One' }], ['launch_app', { app: 'Roblox' }]])('%s', (tool, args) => {
    it.each(Object.keys(endings))('never starts anything when it %s', async (ending) => {
      const started = await startService();
      const { control, service } = started;
      control.add('One', []);
      let sayYes = () => {};
      control.approve = () => new Promise((resolve) => (sayYes = resolve));
      const access = service.lend()!;
      const client = await connectHttp(access);
      const cancel = new AbortController();
      void client.callTool({ name: tool, arguments: args }, undefined, { signal: cancel.signal }).catch(() => {});
      await until(() => control.asking === 1, 'the question');

      const done = endings[ending]!({ ...started, client, cancel, access });
      if (atOnce.includes(ending)) expect(control.asking).toBe(0);
      await done;
      await until(() => control.asking === 0, 'the question to go away', 2000);
      sayYes();
      await new Promise((r) => setTimeout(r, 50));
      expect(control.log).toEqual([]);
    });
  });

  it('does nothing when it arrives while the connection is being turned off', async () => {
    const { control } = await startService();
    const off = AbortSignal.abort();
    for (const [tool, args] of [['create_macro', { name: 'Late', steps: [] }], ['run_macro', { macro: 'Late' }], ['launch_app', { app: 'Roblox' }]] as const) {
      expect(await callTool(control, 'x', tool, args, off)).toMatchObject({ ok: false, text: 'The request was cancelled.' });
    }
    expect([control.macros, control.log]).toEqual([[], []]);
  });
});

describe('a lent key', () => {
  it('works until it is taken back, and only for its own sessions', async () => {
    const { service } = await startService();
    const main = await connectHttp(service.endpoint!);
    const access = service.lend()!;
    expect(access).toMatchObject({ url: service.endpoint!.url, token: expect.stringMatching(/^[\w-]{43}$/) });
    expect(access.token).not.toBe(service.endpoint!.token);
    const guest = await connectHttp(access);
    expect((await call(guest, 'get_status')).isError).toBe(false);
    const session = (guest.transport as StreamableHTTPClientTransport).sessionId!;
    const list = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}';
    expect((await raw(access.url, { authorization: `Bearer ${service.endpoint!.token}`, 'mcp-session-id': session }, list)).status).toBe(404);
    expect((await raw(access.url, { authorization: `Bearer ${access.token}`, 'mcp-session-id': session }, list)).status).toBe(200);

    access.revoke();
    expect((await raw(access.url, { authorization: `Bearer ${access.token}` })).status).toBe(401);
    expect((await call(main, 'get_status')).isError).toBe(false);
    await service.stop();
    expect(service.lend()).toBeNull();
  });
});

describe('starting and stopping', () => {
  const discovery = (home: string) => join(home, '.frostkey', 'endpoint.json');
  const read = (home: string) => JSON.parse(readFileSync(discovery(home), 'utf8'));

  it('keeps port and token across restarts and cleans up after itself', async () => {
    const first = await startService();
    const before = first.service.endpoint!;
    expect(read(first.home)).toEqual({ ...before, pid: process.pid, exe: '/opt/frostkey' });
    for (const file of [discovery(first.home), join(first.dataDir, 'mcp.json')]) expect(statSync(file).mode & 0o777).toBe(0o600);
    const client = await connectHttp(before);
    await first.service.stop();
    expect(first.service.endpoint).toBeNull();
    expect(first.service.state).toEqual({ status: 'off', error: null, clients: [] });
    expect(existsSync(discovery(first.home))).toBe(false);
    await expect(call(client, 'get_status')).rejects.toThrow();
    const second = await startService({ home: first.home, dataDir: first.dataDir });
    expect(second.service.endpoint).toEqual(before);
  });

  it('survives being switched off and on quickly', async () => {
    const { service } = await startService();
    const before = service.endpoint;
    void service.stop();
    void service.start();
    void service.stop();
    await service.start();
    expect(service.state.status).toBe('on');
    expect(service.endpoint).toEqual(before);
    await connectHttp(service.endpoint!);
  });

  it('uses another port while its own is taken, and goes back to it later', async () => {
    const first = await startService();
    const { url, token } = first.service.endpoint!;
    await first.service.stop();
    const blocker = createServer().listen(Number(new URL(url).port), '127.0.0.1');
    await until(() => blocker.listening, 'the port to be taken');
    onTestFinished(() => void blocker.close());
    const second = await startService({ home: first.home, dataDir: first.dataDir });
    const fresh = second.service.endpoint!;
    expect(fresh.url).not.toBe(url);
    expect(read(first.home)).toMatchObject(fresh);
    // Whoever has the usual port may have been sent the old token.
    expect(fresh.token).not.toBe(token);
    expect((await raw(fresh.url, { authorization: `Bearer ${token}` })).status).toBe(401);
    expect((await raw(fresh.url, { authorization: `Bearer ${fresh.token}` })).status).toBe(200);
    await second.service.stop();
    await new Promise((r) => blocker.close(r));
    const third = await startService({ home: first.home, dataDir: first.dataDir });
    expect(third.service.endpoint).toEqual({ url, token: fresh.token });
  });

  it('works when none of its usual ports are free', async () => {
    const blockers = PORTS.map((p) => createServer().on('error', () => {}).listen(p, '127.0.0.1'));
    onTestFinished(() => blockers.forEach((b) => void b.close()));
    await until(() => blockers.every((b) => b.listening || !b.address()), 'the ports to be taken');
    const { service } = await startService({ firstRun: true });
    expect(PORTS).not.toContain(Number(new URL(service.endpoint!.url).port));
  });

  it('replaces damaged and stale files', async () => {
    const home = await tempDir();
    const dataDir = join(home, 'data');
    const first = await startService({ home, dataDir });
    await first.service.stop();
    writeFileSync(join(dataDir, 'mcp.json'), '{"token":"short"');
    writeFileSync(discovery(home), JSON.stringify({ url: 'http://127.0.0.1:1/mcp', token: 'x', pid: 2 ** 22 + 1, exe: '' }));
    const { service } = await startService({ home, dataDir, firstRun: true });
    expect(service.endpoint!.token).toMatch(/^[\w-]{43}$/);
    expect(read(home).url).toBe(service.endpoint!.url);
  });

  it('lets the newest copy of the app answer, and the older one take over again', async () => {
    const older = await startService();
    const newer = await startService({ home: older.home, dataDir: join(older.home, 'other') });
    expect(read(older.home).url).toBe(newer.service.endpoint!.url);
    await newer.service.stop();
    await until(() => existsSync(discovery(older.home)), 'the older copy to announce itself', 9000);
    expect(read(older.home).url).toBe(older.service.endpoint!.url);
    // Stopping must not remove a file that belongs to someone else.
    const third = await startService({ home: older.home, dataDir: join(older.home, 'other') });
    await older.service.stop();
    expect(read(older.home).url).toBe(third.service.endpoint!.url);
  });

  it('answers calls that are still waiting when it stops', async () => {
    const { service, control } = await startService();
    control.add('One', []);
    control.approve = () => new Promise(() => {});
    const client = await connectHttp(service.endpoint!);
    const reply = call(client, 'run_macro', { macro: 'One' });
    await new Promise((r) => setTimeout(r, 100));
    const started = Date.now();
    await service.stop();
    expect(Date.now() - started).toBeLessThan(2000);
    expect(await reply).toMatchObject({ isError: true, text: expect.stringContaining('Frostkey was closed') });
  });

  it('reports a failure in its state instead of throwing', async () => {
    const home = await tempDir();
    writeFileSync(join(home, 'file'), '');
    const { createMcpService } = await import('../../src/main/mcp/server');
    const service = createMcpService({ control: new FakeControl(), version: '1', dataDir: join(home, 'file', 'data'), home });
    await service.start();
    expect(service.state).toMatchObject({ status: 'error', error: expect.stringMatching(/^The Claude connection could not start\./) });
    expect(service.endpoint).toBeNull();
  });
});
