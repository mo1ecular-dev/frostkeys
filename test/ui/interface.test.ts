import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Drives the real interface against the preview backend. Build it first with `npm run preview:build`.
const root = process.env.PREVIEW_DIR ?? join(import.meta.dirname, '../../dist/preview');
const executablePath = process.env.CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };

let server: Server;
let browser: Browser;
let page: Page;
const problems: string[] = [];

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const file = join(root, new URL(req.url!, 'http://x').pathname);
    const body = await readFile(file).catch(() => null);
    res.writeHead(body ? 200 : 404, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(body);
  }).listen(0, '127.0.0.1');
  browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
});
afterAll(async () => {
  await browser?.close();
  server?.close();
});
beforeEach(async () => {
  problems.length = 0;
  page = await browser.newPage({ viewport: { width: 1180, height: 780 } });
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !m.location().url.includes('favicon')) problems.push(m.text()); });
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/renderer/index.html`);
  await page.waitForSelector('.row');
  await page.evaluate(() => window.frostkey.updateSettings({ reduceMotion: true }));
});
afterEach(async () => {
  await page.close();
  expect(problems).toEqual([]);
});

const steps = () => page.locator('.step .step-title').allTextContents();
const saved = (name: string) => page.evaluate(async (n) => {
  await new Promise((r) => setTimeout(r, 450));
  return (await window.frostkey.getState()).macros.find((m) => m.name === n);
}, name);
const open = (name: string) => page.locator('.row-main', { hasText: name }).click();
const tab = (name: string) => page.locator('.tabs button', { hasText: name }).click();
const FISHER = ['Left click', 'Wait 1.8 s', 'Repeat 6 times', 'Left click', 'Wait 120 ms', 'Press E', 'Wait 800 ms'];

describe('editor', () => {
  it('adds, changes, undoes and saves steps', async () => {
    await open('Auto fisher');
    expect(await steps()).toEqual(FISHER);
    await page.locator('.adders button', { hasText: 'Wait' }).click();
    const field = page.getByLabel('Wait', { exact: true });
    await field.fill('2500');
    await field.press('Enter');
    expect(await steps()).toEqual([...FISHER, 'Wait 2.5 s']);
    expect((await saved('Auto fisher'))!.steps.at(-1)).toMatchObject({ type: 'wait', ms: 2500 });
    await field.blur();
    await page.keyboard.press('Control+z');
    expect((await steps()).at(-1)).toBe('Wait 500 ms');
    await page.keyboard.press('Control+z');
    expect(await steps()).toEqual(FISHER);
    await page.keyboard.press('Control+y');
    await page.keyboard.press('Control+Shift+z');
    expect((await steps()).at(-1)).toBe('Wait 2.5 s');
  });

  it('captures a key for a new key step', async () => {
    await open('Look around');
    await page.locator('.adders button', { hasText: 'Key' }).click();
    await page.keyboard.press('q');
    expect((await steps()).at(-1)).toBe('Press Q');
    await page.getByRole('radio', { name: 'Hold' }).click();
    expect((await steps()).at(-1)).toBe('Hold down Q');
  });

  it('selects ranges, wraps them in a repeat, removes it and deletes', async () => {
    await open('Auto fisher');
    await page.locator('.step').nth(0).click();
    await page.locator('.step').nth(1).click({ modifiers: ['Shift'] });
    await page.locator('.pill', { hasText: 'Repeat these' }).click();
    expect((await steps()).slice(0, 3)).toEqual(['Repeat 2 times', 'Left click', 'Wait 1.8 s']);
    await page.locator('.pill', { hasText: 'Remove repeat' }).click();
    expect(await steps()).toEqual(FISHER);
    await page.locator('.step').nth(2).click();
    await page.keyboard.press('Delete');
    expect(await steps()).toEqual(['Left click', 'Wait 1.8 s', 'Press E', 'Wait 800 ms']);
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+d');
    expect(await steps()).toHaveLength(8);
  });

  it('reorders with the pointer, including into a repeat', async () => {
    await open('Auto fisher');
    const drag = async (from: number, to: number) => {
      const grip = (await page.locator('.step-grip').nth(from).boundingBox())!;
      const target = (await page.locator('.step').nth(to).boundingBox())!;
      await page.mouse.move(grip.x + 10, grip.y + 24);
      await page.mouse.down();
      await page.mouse.move(grip.x + 10, grip.y + 40, { steps: 2 });
      await page.mouse.move(target.x + 60, target.y + 2, { steps: 4 });
      await page.mouse.up();
    };
    await drag(6, 0);
    expect(await steps()).toEqual(['Wait 800 ms', 'Left click', 'Wait 1.8 s', 'Repeat 6 times', 'Left click', 'Wait 120 ms', 'Press E']);
    await drag(6, 4);
    const macro = (await saved('Auto fisher'))!;
    const repeat = macro.steps[3]!;
    expect(repeat.type === 'repeat' && repeat.steps.map((s) => s.type)).toEqual(['key', 'click', 'wait']);
  });

  it('keeps edits made elsewhere, such as by Claude, and lets the user undo them', async () => {
    await open('Look around');
    await page.evaluate(async () => {
      const m = (await window.frostkey.getState()).macros.find((x) => x.name === 'Look around')!;
      await new Promise((r) => setTimeout(r, 5));
      await window.frostkey.updateMacro(m.id, { steps: m.steps.slice(0, 1) });
    });
    await expect.poll(steps).toHaveLength(1);
    await page.keyboard.press('Control+z');
    expect(await steps()).toHaveLength(4);
  });

  it('stays fast with a 5,000 step recording', async () => {
    await page.evaluate(() => window.frostkey.createMacro({ name: 'Huge', steps: Array.from({ length: 5000 }, (_, i) => ({ id: `s${i}`, type: 'wait' as const, ms: i })) }));
    await open('Huge');
    expect(await page.locator('.step').count()).toBeLessThan(40);
    await page.locator('.steps').evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect.poll(async () => (await steps()).at(-1)).toBe('Wait 5 s');
  });

  it('refuses a hotkey that is already taken and accepts a free one', async () => {
    await open('Look around');
    const field = page.locator('.hotkey button').first();
    await field.click();
    await page.keyboard.press('F6');
    expect(await page.locator('.field-error').textContent()).toContain('Auto fisher');
    await page.keyboard.press('Control+Shift+KeyG');
    await expect.poll(() => field.textContent()).toBe('Ctrl + Shift + G');
    expect((await saved('Look around'))!.hotkey).toMatchObject({ code: 'KeyG', ctrl: true, shift: true });
  });
});

describe('editing with the keyboard', () => {
  const chosen = () => page.locator('.step.is-selected .step-title').allTextContents();
  const focus = () => page.evaluate(() => document.activeElement?.className ?? '');

  it('grows and shrinks a selection, moves it through a repeat and skips it', async () => {
    await open('Auto fisher');
    await page.locator('.step').nth(1).click();
    await page.locator('.steps').focus();
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Shift+ArrowDown');
    expect(await chosen()).toEqual(['Wait 1.8 s', 'Repeat 6 times', 'Left click']);
    await page.keyboard.press('Shift+ArrowUp');
    await page.keyboard.press('Shift+ArrowUp');
    await page.keyboard.press('Shift+ArrowUp');
    expect(await chosen()).toEqual(['Left click', 'Wait 1.8 s']);
    await page.keyboard.press('Home');
    expect(await chosen()).toEqual(['Left click']);
    await page.keyboard.press('End');
    for (let i = 0; i < 2; i++) await page.keyboard.press('Alt+ArrowUp');
    expect(await steps()).toEqual(['Left click', 'Wait 1.8 s', 'Repeat 6 times', 'Left click', 'Wait 120 ms', 'Wait 800 ms', 'Press E']);
    await page.keyboard.press('Space');
    const repeat = (await saved('Auto fisher'))!.steps[2]!;
    expect(repeat.type === 'repeat' && repeat.steps.at(-1)).toMatchObject({ ms: 800, off: true });
    await page.keyboard.press('Space');
    await page.keyboard.press('Enter');
    expect(await page.evaluate(() => (document.activeElement as HTMLInputElement).value)).toBe('800');
  });

  it('keeps focus in the list after deleting, and only deletes from there', async () => {
    await open('Look around');
    await page.locator('.step').nth(1).click();
    await page.locator('.step-actions button', { hasText: 'Delete' }).click();
    expect(await steps()).toHaveLength(3);
    expect(await focus()).toContain('steps');
    await page.keyboard.press('Delete');
    expect(await steps()).toHaveLength(2);
    await page.locator('.icon-button[aria-label="Undo"]').focus();
    await page.keyboard.press('Delete');
    expect(await steps()).toHaveLength(2);
  });

  it('drops onto a repeat, and out of it at the end depending on how far left the pointer is', async () => {
    await open('Auto fisher');
    const drop = async (from: number, x: number, y: (box: { y: number; height: number }) => number, over: number) => {
      const grip = (await page.locator('.step-grip').nth(from).boundingBox())!;
      const list = (await page.locator('.steps').boundingBox())!;
      const target = (await page.locator('.step').nth(over).boundingBox())!;
      await page.mouse.move(grip.x + 10, grip.y + 24);
      await page.mouse.down();
      await page.mouse.move(list.x + x, y(target), { steps: 4 });
    };
    await drop(0, 60, (b) => b.y + b.height / 2, 2);
    expect(await page.locator('.step.is-target .step-title').textContent()).toBe('Repeat 6 times');
    await page.mouse.up();
    const inside = async () => { const r = (await saved('Auto fisher'))!.steps.find((s) => s.type === 'repeat')!; return r.type === 'repeat' ? r.steps.map((s) => s.type) : []; };
    expect(await inside()).toEqual(['click', 'wait', 'click']);
    // Under the last step inside: far right stays in the repeat, far left leaves it.
    await drop(5, 60, (b) => b.y + b.height - 1, 4);
    await page.mouse.up();
    expect(await inside()).toEqual(['click', 'wait', 'click', 'key']);
    await drop(5, 10, (b) => b.y + b.height - 1, 4);
    await page.mouse.up();
    expect(await inside()).toEqual(['click', 'wait', 'click']);
  });

  it('leaves the order alone when a handle is only clicked, and keeps Redo when nothing changed', async () => {
    await open('Auto fisher');
    await page.locator('.step').nth(0).click();
    await page.locator('.step').nth(5).click({ modifiers: ['Control'] });
    await page.locator('.step-grip').nth(5).click();
    expect(await steps()).toEqual(FISHER);
    expect(await page.getByRole('button', { name: 'Undo' }).isDisabled()).toBe(true);
    await page.locator('.adders button', { hasText: 'Scroll' }).click();
    await page.locator('.steps').focus();
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Delete');
    await page.locator('.step').nth(0).click();
    await page.keyboard.press('Alt+ArrowUp');
    expect(await steps()).toEqual(FISHER);
    await page.keyboard.press('Control+y');
    expect(await steps()).toHaveLength(FISHER.length + 1);
  });

  it('knows its shortcuts by the letter on the key', async () => {
    await open('Auto fisher');
    const press = (key: string, code: string, more: { altKey?: boolean } = {}) => page.evaluate((init) => { document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); }, { key, code, ctrlKey: true, ...more });
    await page.locator('.adders button', { hasText: 'Wait' }).click();
    // Z and Y trade places on a German keyboard, Z and W on a French one, and Russian has neither.
    for (const { undo, redo } of [{ undo: ['z', 'KeyY'], redo: ['y', 'KeyZ'] }, { undo: ['z', 'KeyW'], redo: ['y', 'KeyY'] }, { undo: ['\u044f', 'KeyZ'], redo: ['\u043d', 'KeyY'] }]) {
      await press(undo[0]!, undo[1]!);
      await expect.poll(steps).toHaveLength(FISHER.length);
      await press(redo[0]!, redo[1]!);
      await expect.poll(steps).toHaveLength(FISHER.length + 1);
    }
    // AltGr + Z types a letter in Polish.
    await press('\u017c', 'KeyZ', { altKey: true });
    expect(await steps()).toHaveLength(FISHER.length + 1);
  });

  it('lets a name be typed slowly, and only offers a new one to be typed over', async () => {
    await page.getByRole('button', { name: 'New', exact: true }).click();
    await page.keyboard.type('Auto ');
    await page.waitForTimeout(700);
    await page.keyboard.type('clicker');
    expect(await page.locator('.name-input').inputValue()).toBe('Auto clicker');
    await page.locator('.name-input').press('Enter');
    expect(await saved('Auto clicker')).toBeDefined();
    expect(await page.locator('.name-input').inputValue()).toBe('Auto clicker');
    await page.getByRole('button', { name: 'Back to macros' }).click();
    await open('Auto clicker');
    expect(await page.evaluate(() => document.activeElement?.className)).not.toBe('name-input');
  });

  it('keeps both versions when Claude edits at the same moment', async () => {
    await open('Look around');
    await page.locator('.adders button', { hasText: 'Wait' }).click();
    await page.evaluate(async () => {
      const m = (await window.frostkey.getState()).macros.find((x) => x.name === 'Look around')!;
      await new Promise((r) => setTimeout(r, 5));
      await window.frostkey.updateMacro(m.id, { steps: m.steps.slice(0, 1) });
    });
    expect((await saved('Look around'))!.steps).toHaveLength(5);
    expect(await steps()).toHaveLength(5);
    await page.locator('.steps').focus();
    await page.keyboard.press('Control+z');
    expect(await steps()).toHaveLength(1);
    await page.keyboard.press('Control+z');
    expect(await steps()).toHaveLength(4);
  });

  it('understands times the way people write them', async () => {
    await open('Look around');
    await page.locator('.step').nth(1).click();
    const field = page.getByLabel('Wait', { exact: true });
    for (const [typed, value] of [['2s', '2000'], ['1,5 s', '1500'], ['250 ms', '250'], ['1 min', '60000'], ['soon', '60000'], ['-5', '0']] as const) {
      await field.fill(typed);
      await field.press('Enter');
      expect(await field.inputValue(), typed).toBe(value);
    }
    await field.fill('2s');
    await field.press('ArrowUp');
    expect(await field.inputValue()).toBe('2050');
    // Two edits with a pause in between are two steps back.
    await page.waitForTimeout(1100);
    await field.fill('3000');
    await field.press('Enter');
    await field.press('Control+z');
    expect(await field.inputValue()).toBe('2050');
  });
});

describe('what Claude or a file puts in a macro', () => {
  const claudeEdits = async () => {
    await page.getByLabel('Ask Claude').fill('change Jump and sprint');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.actions');
    await tab('Macros');
  };
  const state = (name: string) => page.evaluate(async (n) => { const s = await window.frostkey.getState(); return { macro: s.macros.find((m) => m.name === n)!, run: s.run.macroName }; }, name);

  it('has to be looked at before Play works', async () => {
    await claudeEdits();
    await page.getByRole('button', { name: 'Play Jump and sprint' }).click();
    expect(await page.locator('.outline li').allTextContents()).toEqual(['Hold down W', 'Wait 900 ms', 'Press Space', 'Wait 700 ms', 'Let go of W', 'Wait 1 s']);
    const agree = page.locator('.ask .is-primary');
    expect(await agree.isDisabled()).toBe(true);
    await page.keyboard.press('Enter');
    expect(await page.locator('.ask').count()).toBe(0);
    expect((await state('Jump and sprint')).macro.unconfirmed).toBe('claude');
    await page.getByRole('button', { name: 'Play Jump and sprint' }).click();
    await agree.click();
    await expect.poll(async () => (await state('Jump and sprint')).run).toBe('Jump and sprint');
    expect((await state('Jump and sprint')).macro.unconfirmed).toBeUndefined();
  });

  it('can be allowed in the editor, or taken back from the Assistant page', async () => {
    await claudeEdits();
    await open('Jump and sprint');
    await page.locator('.notice button').click();
    await expect.poll(async () => (await state('Jump and sprint')).macro.unconfirmed).toBeUndefined();
    expect(await page.locator('.notice').count()).toBe(0);
    await tab('Assistant');
    await page.locator('.history button', { hasText: 'Undo' }).click();
    await expect.poll(async () => (await state('Jump and sprint')).macro.steps.length).toBe(5);
    await page.locator('.history li button', { hasText: 'Redo' }).click();
    await expect.poll(async () => (await state('Jump and sprint')).macro.steps.length).toBe(6);
    await page.locator('.toast button', { hasText: 'Undo' }).last().click();
    await expect.poll(async () => (await state('Jump and sprint')).macro.steps.length).toBe(5);
    await page.locator('.history button', { hasText: 'Clear' }).click();
    await expect.poll(() => page.locator('.history li', { hasText: 'Took back' }).count()).toBe(0);
  });

  it('does not bring a question back after its macro was deleted', async () => {
    await claudeEdits();
    await page.locator('.check-pill').click();
    await page.waitForSelector('.ask');
    const undo = await page.evaluate(async () => {
      const m = (await window.frostkey.getState()).macros.find((x) => x.name === 'Jump and sprint')!;
      const r = await window.frostkey.deleteMacro(m.id);
      return r.ok ? r.value : '';
    });
    await expect.poll(() => page.locator('.ask').count()).toBe(0);
    await page.evaluate((id) => window.frostkey.undo(id), undo);
    await page.waitForSelector('.check-pill');
    expect(await page.locator('.ask').count()).toBe(0);
  });
});

describe('the rest of the app', () => {
  it('shows whole menus above everything and hands focus back', async () => {
    const more = page.getByRole('button', { name: 'More for Look around' });
    await more.click();
    const box = (await page.locator('.menu').boundingBox())!;
    expect(box.y + box.height).toBeLessThan(780);
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('.menu') !== null, [box.x + 40, box.y + box.height - 20])).toBe(true);
    await page.keyboard.press('End');
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Delete');
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('More for Look around');
    await page.locator('.row-main').first().press('Enter');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Back to macros' }).press('Enter');
    expect(await page.evaluate(() => document.activeElement?.textContent)).toContain('Auto fisher');
  });

  it('starts typing in the right field of a dialog and a new macro', async () => {
    await page.locator('.prompt .icon-button').first().click();
    await page.getByRole('menuitem', { name: 'Add an app' }).click();
    await page.getByRole('menuitem', { name: 'Add a link' }).click();
    await page.keyboard.type('example.com');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.locator('.tile-main').count()).toBe(5);
    await page.locator('.prompt .icon-button').first().click();
    await page.getByRole('menuitem', { name: 'New macro' }).click();
    await page.waitForSelector('.name-input');
    await page.keyboard.type('Typed over');
    expect(await page.locator('.name-input').inputValue()).toBe('Typed over');
  });

  it('puts a removed app back where it was, and moves apps from their menu', async () => {
    await tab('Apps');
    const names = () => page.locator('.tile-main > span:last-child').allTextContents();
    const before = await names();
    const pick = async (name: string, item: string) => {
      await page.locator('.tile', { hasText: name }).hover();
      await page.getByRole('button', { name: `More for ${name}` }).click();
      await page.getByRole('menuitem', { name: item }).click();
    };
    await pick('Discord', 'Remove');
    await expect.poll(names).toHaveLength(3);
    await page.locator('.toast button', { hasText: 'Undo' }).click();
    await expect.poll(names).toEqual(before);
    await pick('Discord', 'Move left');
    await expect.poll(names).toEqual(['Discord', 'Roblox', 'Spotify', 'YouTube']);
  });

  it('offers a search once there are many macros', async () => {
    expect(await page.locator('.list-search').count()).toBe(0);
    await page.evaluate(async () => { for (let i = 0; i < 10; i++) await window.frostkey.createMacro({ name: `Extra ${i}`, steps: [] }); });
    await page.getByLabel('Find a macro').fill('fish');
    expect(await page.locator('.row-text b').allTextContents()).toEqual(['Auto fisher']);
  });

  it('plays a macro, shows progress and stops', async () => {
    await page.evaluate(() => window.frostkey.updateSettings({ playCountdown: 0 }));
    await page.getByRole('button', { name: 'Play Auto fisher' }).click();
    await expect.poll(() => page.locator('.today-line').textContent()).toMatch(/^Round 1/);
    await page.locator('.stop').click();
    await expect.poll(() => page.locator('.today-line').textContent()).toBe('4 macros ready');
  });

  it('records into a new macro and opens it', async () => {
    await page.evaluate(() => window.frostkey.updateSettings({ recordCountdown: 0 }));
    await page.locator('.cta').click();
    await expect.poll(() => page.locator('.today-line').textContent()).toBe('Recording');
    await page.locator('.cta').click();
    await expect.poll(() => page.locator('.name-input').inputValue()).toBe('Recording 1');
  });

  it('undoes deleting a macro', async () => {
    const names = () => page.locator('.row-text b').allTextContents();
    const before = await names();
    await page.getByRole('button', { name: 'More for Daily login' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    expect(await page.locator('.row').count()).toBe(3);
    await page.locator('.toast button', { hasText: 'Undo' }).click();
    await expect.poll(names).toEqual(before);
  });

  it('adds, edits and removes apps', async () => {
    await tab('Apps');
    await page.locator('.tile-add').click();
    await page.getByRole('menuitem', { name: 'Add a link' }).click();
    await page.getByLabel('Web address or app link').fill('nonsense');
    await page.locator('.dialog .is-primary').click();
    expect(await page.locator('.dialog .field-error').textContent()).toContain('link');
    await page.getByLabel('Web address or app link').fill('github.com');
    await page.locator('.dialog .is-primary').click();
    await expect.poll(() => page.locator('.tile-main').count()).toBe(5);
    await page.locator('.tile-add').click();
    await page.getByRole('menuitem', { name: 'Installed apps' }).click();
    await page.getByLabel('Search installed apps').fill('stea');
    await page.locator('.installed button').click();
    await page.keyboard.press('Escape');
    await expect.poll(() => page.locator('.dialog').count()).toBe(0);
    expect(await page.locator('.tile-main').count()).toBe(6);
    await page.locator('.tile', { hasText: 'github.com' }).hover();
    await page.getByRole('button', { name: 'More for github.com' }).click();
    await page.getByRole('menuitem', { name: 'Remove' }).click();
    await expect.poll(() => page.locator('.tile-main').count()).toBe(5);
  });

  it('turns Christmas on from the title bar and off from Settings', async () => {
    const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
    await page.getByRole('switch', { name: 'Christmas', exact: true }).click();
    await expect.poll(theme).toBe('christmas');
    await tab('Settings');
    await page.getByRole('switch', { name: 'Christmas theme' }).click();
    await expect.poll(theme).toBe('dusk');
  });

  it('sends a chat from the prompt bar', async () => {
    await page.getByLabel('Ask Claude').fill('Make an auto clicker');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.locator('.message.is-user').textContent()).toBe('Make an auto clicker');
    await expect.poll(() => page.locator('.message.is-assistant .bubble').textContent(), { timeout: 4000 }).toContain('preview');
  });

  it('asks before Claude runs something, with "No" focused', async () => {
    const ask = async () => {
      await page.getByLabel('Ask Claude').fill('Run Look around');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.ask');
    };
    const status = () => page.evaluate(async () => (await window.frostkey.getState()).run.status);
    await ask();
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('No');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.locator('.ask').count()).toBe(0);
    expect(await status()).toBe('idle');
    await ask();
    await page.locator('.ask .is-primary').click();
    await expect.poll(status).not.toBe('idle');
  });

  it('fits its smallest window without sideways overflow', async () => {
    await page.setViewportSize({ width: 980, height: 560 });
    for (const name of ['Macros', 'Apps', 'Assistant', 'Settings']) {
      await tab(name);
      const wide = await page.evaluate(() => [...document.querySelectorAll('.view, .view *')].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.right > innerWidth - 28;
      }).map((el) => el.className));
      expect(wide, name).toEqual([]);
    }
  });
});
