import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppState, MacroDraft, Step } from '../../src/shared/types';

/**
 * The built app, for real: its own X display, real key presses into another program, real recording.
 * Needs Xvfb, openbox, xdotool and xterm, and `npm run build` first. Skipped where those are missing.
 */
const root = join(import.meta.dirname, '../..');
const tools = ['Xvfb', 'openbox', 'xdotool', 'xterm'];
const ready = process.platform === 'linux' && existsSync(join(root, 'dist/main/index.cjs')) && tools.every((t) => {
  try { execFileSync('which', [t], { stdio: 'ignore' }); return true; } catch { return false; }
});
const DISPLAY = process.env.TEST_DISPLAY ?? ':88';
const home = mkdtempSync(join(tmpdir(), 'frostkey-app-'));
const env = { ...process.env, DISPLAY, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), LC_ALL: 'C.UTF-8' } as Record<string, string>;
const shots = process.env.SHOTS;
const typed = join(home, 'typed.txt');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(done: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${done}`);
    await sleep(50);
  }
}
const x = (...args: string[]) => execFileSync('xdotool', args, { env, encoding: 'utf8' }).trim();
const running: ChildProcess[] = [];
const start = (command: string, args: string[]) => running.push(spawn(command, args, { env, stdio: 'ignore' }));
const content = () => (existsSync(typed) ? readFileSync(typed, 'utf8') : '');

let app: ElectronApplication;
let page: Page;
const problems: string[] = [];
const state = (): Promise<AppState> => page.evaluate(() => window.frostkey.getState());
const make = async (draft: MacroDraft) => {
  const r = await page.evaluate((d) => window.frostkey.createMacro(d), draft);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
const s = (step: Record<string, unknown>) => ({ id: crypto.randomUUID(), ...step }) as unknown as Step;
const typeStep = (text: string) => [s({ type: 'text', text, delayMs: 5 }), s({ type: 'key', code: 'Enter', action: 'tap', holdMs: 20 })];
const idle = () => expect.poll(async () => (await state()).run.status, { timeout: 10_000 }).toBe('idle');
const focusTerminal = async () => { x('search', '--sync', '--name', '^target$', 'windowactivate', '--sync'); await sleep(150); };

async function launch() {
  app = await _electron.launch({ executablePath: join(root, 'node_modules/electron/dist/electron'), args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', root], env });
  app.process().stderr!.on('data', (d: Buffer) => { if (process.env.VERBOSE) process.stderr.write(d); });
  const main = () => app.windows().find((w) => w.url().includes('/renderer/index.html'));
  await until(() => Boolean(main() && overlay()));
  page = main()!;
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await page.waitForSelector('.dock');
}
function overlay() { return app.windows().find((w) => w.url().includes('/overlay/index.html'))!; }
const visible = (title: string) => app.evaluate(({ BrowserWindow }, t) => BrowserWindow.getAllWindows().find((w) => w.getTitle() === t)!.isVisible(), title);

describe.runIf(ready)('the app on a real display', { timeout: 40_000 }, () => {
  beforeAll(async () => {
    start('Xvfb', [DISPLAY, '-screen', '0', '1600x1000x24']);
    await until(() => { try { return x('getdisplaygeometry') === '1600 1000'; } catch { return false; } });
    start('openbox', []);
    await sleep(500);
    start('xterm', ['-u8', '-T', 'target', '-geometry', '60x10+1100+700', '-e', `cat > ${typed}`]);
    await launch();
  }, 40_000);
  afterAll(async () => {
    await app?.close().catch(() => undefined);
    for (const p of running.reverse()) p.kill();
    await sleep(200);
    rmSync(home, { recursive: true, force: true });
  }, 15_000);

  it('opens with nothing wrong', async () => {
    const first = await state();
    expect(first).toMatchObject({ macros: [], apps: [], run: { status: 'idle' }, record: { status: 'idle' }, hotkeyConflicts: [] });
    await expect.poll(async () => (await state()).mcp.status, { timeout: 8000 }).toBe('on');
    if (shots) await page.screenshot({ path: join(shots, 'app-first-run.png') });
    expect(problems).toEqual([]);
  });

  it('gets out of the way and types into the window behind it', async () => {
    await focusTerminal();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getTitle() === 'Frostkey')!.focus());
    await page.evaluate(() => window.frostkey.updateSettings({ playCountdown: 1 }));
    await make({ name: 'Say hello', steps: typeStep('Hello, World! é ß 42 #@') });
    await page.getByRole('button', { name: 'Play Say hello' }).click();
    await expect.poll(() => visible('Frostkey status')).toBe(true);
    if (shots) await overlay().screenshot({ path: join(shots, 'app-overlay-countdown.png'), omitBackground: true });
    await idle();
    await expect.poll(content).toBe('Hello, World! é ß 42 #@\n');
    await expect.poll(() => visible('Frostkey status')).toBe(false);
  });

  it('starts and stops with global hotkeys while another window has focus', async () => {
    const plain = { ctrl: false, alt: false, shift: false, meta: false };
    await make({
      name: 'Loop', hotkey: { code: 'F6', ...plain }, playback: { mode: 'until-stopped', times: 1, speed: 1, gapMs: 100 },
      steps: [s({ type: 'key', code: 'ShiftLeft', action: 'down', holdMs: 0 }), s({ type: 'key', code: 'ControlLeft', action: 'down', holdMs: 0 }), s({ type: 'wait', ms: 60 })],
    });
    await focusTerminal();
    x('key', 'F6');
    await expect.poll(async () => (await state()).run, { timeout: 4000 }).toMatchObject({ status: 'running', macroName: 'Loop' });
    await sleep(400);
    expect((await state()).run.round).toBeGreaterThan(1);
    x('key', 'F8');
    await idle();
    // Shift and Ctrl were held down by the macro and must be let go, or this would come out as capitals.
    const before = content();
    x('type', '--delay', '20', 'still small\n');
    await expect.poll(() => content().slice(before.length)).toBe('still small\n');
    x('key', 'F6');
    await expect.poll(async () => (await state()).run.status).toBe('running');
    await sleep(150);
    x('key', 'F6');
    await idle();
    // Holding the key repeats it. That must not flicker the macro on and off.
    x('keydown', 'F6');
    await sleep(1200);
    x('keyup', 'F6');
    await sleep(150);
    expect((await state()).run.status).toBe('running');
    x('key', 'F6');
    await idle();
  });

  it('records keys, clicks and movement, then opens the result', async () => {
    await page.evaluate(() => window.frostkey.updateSettings({ recordCountdown: 0 }));
    await focusTerminal();
    x('key', 'F7');
    await expect.poll(async () => (await state()).record.status, { timeout: 5000 }).toBe('recording');
    await sleep(200);
    x('mousemove', '1200', '760');
    await sleep(60);
    x('mousemove', '1250', '780', 'click', '1');
    await sleep(120);
    x('type', '--delay', '60', 'ok');
    await sleep(100);
    x('key', 'F7');
    await expect.poll(async () => (await state()).record.status, { timeout: 5000 }).toBe('idle');
    await expect.poll(async () => (await state()).macros.length).toBe(3);
    const recorded = (await state()).macros.find((m) => m.name !== 'Loop' && m.name !== 'Say hello')!;
    const kinds = recorded.steps.filter((k) => k.type !== 'wait').map((k) => (k.type === 'key' ? `${k.action} ${k.code}` : k.type));
    expect(kinds.filter((k) => k !== 'path' && k !== 'move')).toEqual(['click', 'tap KeyO', 'tap KeyK']);
    expect(recorded.steps.find((k) => k.type === 'click')).toMatchObject({ at: { x: 1250, y: 780 }, button: 'left' });
    await expect.poll(() => page.locator('.name-input').inputValue()).toBe(recorded.name);
    if (shots) await page.screenshot({ path: join(shots, 'app-recorded.png') });
  });

  it('plays back what it recorded', async () => {
    await focusTerminal();
    x('key', 'Return');
    await sleep(100);
    const before = content();
    const recorded = (await state()).macros.find((m) => m.name !== 'Loop' && m.name !== 'Say hello')!;
    await page.evaluate((id) => window.frostkey.runMacro(id), recorded.id);
    await idle();
    expect(x('getmouselocation')).toMatch(/^x:1250 y:780/);
    x('key', 'Return');
    await expect.poll(() => content().slice(before.length)).toBe('ok\n');
  });

  it('picks a point on screen', async () => {
    const picked = page.evaluate(() => window.frostkey.pickPoint());
    await sleep(700);
    x('mousemove', '333', '444', 'click', '1');
    expect(await picked).toEqual({ ok: true, value: { x: 333, y: 444 } });
  });

  it('lets Claude build a macro, and asks before it runs one', async () => {
    const found = JSON.parse(readFileSync(join(home, '.frostkey/endpoint.json'), 'utf8')) as { url: string; token: string };
    const client = new Client({ name: 'claude-code', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(found.url), { requestInit: { headers: { Authorization: `Bearer ${found.token}` } } }));
    const { tools: offered } = await client.listTools();
    expect(offered.map((t) => t.name)).toEqual(expect.arrayContaining(['create_macro', 'run_macro']));
    const made = await client.callTool({ name: 'create_macro', arguments: { name: 'From Claude', hotkey: 'F9', steps: [{ type: 'text', text: 'claude was here' }, { type: 'key', code: 'Enter' }] } });
    expect(made.isError, JSON.stringify(made.content)).toBeFalsy();
    const macro = (await state()).macros.find((m) => m.name === 'From Claude')!;
    expect(macro.steps.map((k) => k.type)).toEqual(['text', 'key']);

    // Its hotkey does nothing until the person has agreed to it.
    const before = content();
    // F9 itself reaches the terminal as long as nothing listens for it.
    const added = () => content().slice(before.length).replaceAll('\x1b[20~', '');
    expect(macro.unconfirmed).toBe('claude');
    await focusTerminal();
    x('key', 'F9');
    await sleep(500);
    expect((await state()).run.status).toBe('idle');

    const args = { name: 'run_macro', arguments: { macro: macro.id } };
    const refused = client.callTool(args);
    await page.locator('.ask .pill', { hasText: 'No' }).click();
    expect((await refused).isError).toBe(true);
    const nagging = await client.callTool(args);
    expect(JSON.stringify(nagging.content)).toContain('just said no');
    await sleep(10_000);
    expect(content()).toBe(before);

    await focusTerminal();
    const allowed = client.callTool(args);
    await page.locator('.ask .is-primary').waitFor();
    if (shots) await page.screenshot({ path: join(shots, 'app-ask.png') });
    await page.locator('.ask .is-primary').click();
    const result = await allowed;
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    await idle();
    await expect.poll(() => added(), { timeout: 5000 }).toBe('claude was here\n');

    // Now the person agrees to the hotkey. A key press works, but not one that comes from another macro.
    await sleep(600);
    const now = (await state()).macros.find((m) => m.id === macro.id)!;
    expect(await page.evaluate((m) => window.frostkey.confirmMacro(m.id, m.updatedAt), now)).toMatchObject({ ok: true });
    const presser = await make({ name: 'Presser', steps: [s({ type: 'key', code: 'F9', action: 'tap', holdMs: 30 }), s({ type: 'wait', ms: 300 })] });
    await page.evaluate((id) => window.frostkey.runMacro(id), presser.id);
    await idle();
    await sleep(300);
    expect(added()).toBe('claude was here\n');
    await focusTerminal();
    x('key', 'F9');
    await expect.poll(() => added(), { timeout: 5000 }).toBe('claude was here\nclaude was here\n');
    await idle();
    await client.close();
  });

  it('turns away web pages and programs without the token', async () => {
    const { url, token } = JSON.parse(readFileSync(join(home, '.frostkey/endpoint.json'), 'utf8')) as { url: string; token: string };
    const post = (headers: Record<string, string>) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
    expect((await post({})).status).toBe(401);
    expect((await post({ authorization: 'Bearer nope' })).status).toBe(401);
    expect((await post({ authorization: `Bearer ${token}`, origin: 'https://evil.example' })).status).toBe(403);
  });

  /** Where something in the window is on the screen. */
  const onScreen = async (selector: string) => {
    const box = (await page.locator(selector).first().boundingBox())!;
    const at = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getTitle() === 'Frostkey')!.getContentBounds());
    return [at.x + box.x + box.width / 2, at.y + box.y + box.height / 2].map((n) => String(Math.round(n)));
  };
  const focusFrostkey = async () => { await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find((v) => v.getTitle() === 'Frostkey')!; w.show(); w.focus(); }); await sleep(300); };

  it('leaves the click on its own Finish button out of the recording', async () => {
    await focusFrostkey();
    const before = (await state()).macros.length;
    x('key', 'F7');
    await expect.poll(async () => (await state()).record.status, { timeout: 5000 }).toBe('recording');
    await sleep(150);
    x('key', 'j');
    await sleep(100);
    x('mousemove', ...await onScreen('.cta'));
    await sleep(60);
    x('click', '1');
    await expect.poll(async () => (await state()).macros.length, { timeout: 5000 }).toBe(before + 1);
    expect((await state()).macros[0]!.steps.filter((k) => k.type !== 'wait').map((k) => (k.type === 'key' ? k.code : k.type))).toEqual(['KeyJ']);
  });

  it('stays out of the way of picking a spot when the record key is pressed, and the stop key ends it', async () => {
    const minimized = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getTitle() === 'Frostkey')!.isMinimized());
    const picked = page.evaluate(() => window.frostkey.pickPoint());
    await sleep(700);
    x('key', 'F7');
    await sleep(400);
    expect(await minimized()).toBe(true);
    expect((await state()).record.status).toBe('idle');
    x('key', 'F8');
    expect(await picked).toEqual({ ok: true, value: null });
  });

  it('does not set off a hotkey while the key that chose it is still down', async () => {
    await focusFrostkey();
    const target = await make({ name: 'Held', steps: [s({ type: 'wait', ms: 5000 })] });
    await page.locator('.tabs button', { hasText: 'Macros' }).click();
    await page.locator('.row-main', { hasText: 'Held' }).click();
    await page.locator('.hotkey button').first().click();
    x('keydown', 'F4');
    await sleep(1300);
    expect((await state()).macros.find((m) => m.id === target.id)).toMatchObject({ hotkey: { code: 'F4' }, runCount: 0 });
    x('keyup', 'F4');
    await sleep(200);
    x('key', 'F4');
    await expect.poll(async () => (await state()).run.macroName).toBe('Held');
    x('key', 'F8');
    await idle();
  });

  it('shows what is in an opened file before its hotkeys work', async () => {
    const file = join(home, 'two.frostkey');
    const one = (name: string, code: string, ms: number) => ({ name, hotkey: { code, ctrl: true, alt: true, shift: false, meta: false }, steps: [{ type: 'wait', ms }] });
    writeFileSync(file, JSON.stringify({ macros: [one('First', 'KeyK', 11), one('Second', 'KeyL', 22)] }));
    start(join(root, 'node_modules/electron/dist/electron'), ['--no-sandbox', root, file]);
    await page.locator('.toast button', { hasText: 'Look' }).click({ timeout: 10_000 });
    const lines = () => page.locator('.outline li').allTextContents();
    const waiting = async () => (await state()).macros.filter((m) => m.unconfirmed === 'import').length;
    const [first] = await lines();
    expect(await waiting()).toBe(2);
    await page.locator('.ask .is-primary').click();
    // The first question fades out before the second one is there.
    await expect.poll(lines).toEqual([first === 'Wait 11 ms' ? 'Wait 22 ms' : 'Wait 11 ms']);
    expect(await waiting()).toBe(1);
    await page.locator('.ask .is-primary').click();
    await expect.poll(waiting).toBe(0);
    expect(await page.locator('.ask').count()).toBe(0);
  });

  it('keeps an edit made right before closing', async () => {
    await page.locator('.tabs button', { hasText: 'Macros' }).click();
    await page.locator('.row-main', { hasText: 'Held' }).click();
    await page.locator('.adders button', { hasText: 'Wait' }).click();
    await page.getByLabel('Wait', { exact: true }).fill('777');
    await app.close();
    await launch();
    expect((await state()).macros.find((m) => m.name === 'Held')!.steps).toMatchObject([{ ms: 5000 }, { ms: 777 }]);
    await page.locator('.row-main', { hasText: 'Held' }).click();
    await page.locator('.adders button', { hasText: 'Scroll' }).click();
    const closed = app.waitForEvent('close');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await closed;
    await launch();
    expect((await state()).macros.find((m) => m.name === 'Held')!.steps).toHaveLength(3);
  });

  it('keeps macros and Christmas after a restart, and puts the discovery file away', async () => {
    await page.getByRole('switch', { name: 'Christmas', exact: true }).click();
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('christmas');
    await sleep(600);
    if (shots) await page.screenshot({ path: join(shots, 'app-christmas.png') });
    const names = (await state()).macros.map((m) => m.name);
    await app.close();
    expect(existsSync(join(home, '.frostkey/endpoint.json'))).toBe(false);
    await launch();
    const again = await state();
    expect(again.macros.map((m) => m.name)).toEqual(names);
    expect(again.settings.christmas).toBe(true);
    expect(problems).toEqual([]);
  });
});
