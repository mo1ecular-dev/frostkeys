import { EventEmitter } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { AppsDeps } from '../../src/main/apps';
import type { AppItem } from '../../src/shared/types';
import { batchCommand, splitArgs } from '../../src/main/apps/args';
import { cleanLink } from '../../src/main/apps/links';
import { cleanName, parseUrlFile } from '../../src/main/apps/shortcuts';
import { bytesOf } from './helpers';

type Call = { file: string; args: string[]; options: Record<string, unknown> };
const spawning = vi.hoisted(() => ({ fake: false, error: null as string | null, calls: [] as unknown[] }));
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>();
  return {
    ...real,
    spawn: (file: string, args: string[], options: Record<string, unknown>) => {
      if (!spawning.fake) return real.spawn(file, args, options);
      spawning.calls.push({ file, args, options });
      const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
      setImmediate(() => (spawning.error ? child.emit('error', Object.assign(new Error('spawn'), { code: spawning.error })) : child.emit('spawn')));
      return child;
    },
  };
});
const { createApps } = await import('../../src/main/apps');
const calls = () => spawning.calls as Call[];

let dir: string;
let shortcuts: Record<string, ReturnType<AppsDeps['readShortcut']>>;
let opened: string[];
let links: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'frostkey apps-'));
  shortcuts = {};
  opened = [];
  links = [];
  Object.assign(spawning, { fake: false, error: null, calls: [] });
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

const make = (path: string, content = ''): string => {
  const full = join(dir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return full;
};
const link = (path: string, target: string, args = '', more: object = {}): string => {
  const full = make(path);
  shortcuts[full] = { target, args, ...more };
  return full;
};
const apps = (over: Partial<AppsDeps> = {}) => createApps({
  platform: 'win32',
  iconFor: async (path) => `data:image/png;base64,${Buffer.from(path).toString('base64')}`,
  readShortcut: (path) => shortcuts[path] ?? null,
  openPath: async (path) => { opened.push(path); return ''; },
  openExternal: async (url) => { links.push(url); },
  env: { SystemRoot: 'C:\\Windows', appdata: join(dir, 'me'), PROGRAMDATA: join(dir, 'all'), PATH: process.env.PATH },
  ...over,
});
const iconOf = (path: string) => `data:image/png;base64,${Buffer.from(path).toString('base64')}`;
const item = (over: Partial<AppItem>): AppItem => ({ id: 'i', name: 'Game', kind: 'file', target: '', args: '', icon: null, addedAt: 1, launchCount: 0, lastLaunchedAt: null, ...over });

describe('arguments', () => {
  // From the Windows documentation of CommandLineToArgvW and the C runtime.
  test.each<[string, string[]]>([
    ['', []],
    ['   ', []],
    ['--fullscreen -w 800', ['--fullscreen', '-w', '800']],
    ['"a b" c', ['a b', 'c']],
    ['a"b c"d', ['ab cd']],
    ['""', ['']],
    ['a "" b', ['a', '', 'b']],
    ['"abc" d e', ['abc', 'd', 'e']],
    ['a\\\\b d"e f"g h', ['a\\\\b', 'de fg', 'h']],
    ['a\\\\\\"b c d', ['a\\"b', 'c', 'd']],
    ['a\\\\\\\\"b c" d e', ['a\\\\b c', 'd', 'e']],
    ['"C:\\Program Files\\x\\\\" y', ['C:\\Program Files\\x\\', 'y']],
    ['--path=C:\\Games\\', ['--path=C:\\Games\\']],
    ['"he said ""hi"" there"', ['he said "hi" there']],
    ['"open to the end', ['open to the end']],
    ['a\tb\nc', ['a', 'b', 'c']],
    ["'single quotes' stay", ["'single", "quotes'", 'stay']],
  ])('%j', (line, expected) => expect(splitArgs(line)).toEqual(expected));

  test('batch files only get arguments cmd reads as text', () => {
    expect(batchCommand('C:\\my tools\\run & go.bat', ['fast', 'two words', '-x=1'])).toEqual(['/d', '/v:off', '/s', '/c', '""C:\\my tools\\run & go.bat" fast "two words" "-x=1""']);
    for (const bad of ['a&calc', 'a|b', '%PATH%', '^', 'a"b', '<x', '>x', '!x!', 'a\nb', 'a\rb', '\0']) expect(batchCommand('C:\\a.bat', [bad]), bad).toBeNull();
    expect(batchCommand('C:\\100%\\a.bat', [])).toBeNull();
  });
});

describe('links', () => {
  test.each([
    ['https://www.roblox.com/games/1?x=1#a', 'https://www.roblox.com/games/1?x=1#a', 'roblox.com'],
    ['youtube.com', 'https://youtube.com/', 'youtube.com'],
    ['  www.youtube.com/watch?v=1 ', 'https://www.youtube.com/watch?v=1', 'youtube.com'],
    ['localhost:3000/x', 'http://localhost:3000/x', 'localhost'],
    ['192.168.1.5:8123', 'http://192.168.1.5:8123/', '192.168.1.5'],
    ['example.com:8080', 'https://example.com:8080/', 'example.com'],
    ['http://192.168.0.1', 'http://192.168.0.1/', '192.168.0.1'],
    ['bücher.de', 'https://xn--bcher-kva.de/', 'xn--bcher-kva.de'],
    ['steam://rungameid/730', 'steam://rungameid/730', 'Steam'],
    ['roblox://placeId=123', 'roblox://placeId=123', 'Roblox'],
    ['roblox-player:1+launchmode:play+gameinfo:abc%20', 'roblox-player:1+launchmode:play+gameinfo:abc%20', 'Roblox-player'],
    ['com.epicgames.launcher://apps/Fortnite?action=launch&silent=true', 'com.epicgames.launcher://apps/Fortnite?action=launch&silent=true', 'Com.epicgames.launcher'],
    ['spotify:playlist:37i9', 'spotify:playlist:37i9', 'Spotify'],
    ['discord://-/channels/@me', 'discord://-/channels/@me', 'Discord'],
    ['steam://run/1//" --evil "', 'steam://run/1//%22%20--evil%20%22', 'Steam'],
  ])('%s', (input, url, label) => expect(cleanLink(input)).toEqual({ url, label }));

  test.each([
    'javascript:alert(1)', 'JavaScript:alert(1)', ' java\nscript:alert(1)', 'java\tscript:alert(1)', '\u0001javascript:alert(1)', 'java\u200bscript:alert(1)', 'data:text/html,x', 'file:///C:/Windows/System32/calc.exe', 'FILE://server/share',
    'vbscript:msgbox', 'ms-msdt:/id', 'search-ms:query=x', 'ms-officecmd:x', 'ms-word:ofe|u|http://x', 'shell:startup', 'ldap://x', 'about:blank', 'view-source:https://x.com', 'mhtml:file://x', 'jar:x', 'vnd.ms.radio:x',
  ])('%j is refused as unsafe', (url) => expect(() => cleanLink(url)).toThrow(/can be unsafe/));

  test.each([
    ['', /Enter a link/], ['hello', /does not look like a link/], ['two words.com', /does not look like a link/], ['C:\\Games\\a.exe', /is a file/], ['\\\\server\\share', /is a file/], ['/usr/bin/x', /is a file/],
    ['notepad.exe', /file name/], ['https://', /complete web address/], ['steam:', /not complete/], ['steam://', /not complete/], [`https://a.com/${'x'.repeat(3000)}`, /too long/], ['://x', /does not look like a link/],
  ])('%j is refused', (url, reason) => expect(() => cleanLink(url)).toThrow(reason));

  test('adding and opening', async () => {
    const a = apps();
    expect(await a.fromLink('  My game ', 'steam://rungameid/1')).toMatchObject({ name: 'My game', kind: 'url', target: 'steam://rungameid/1', args: '', icon: null, launchCount: 0 });
    expect((await a.fromLink('', 'www.twitch.tv')).name).toBe('twitch.tv');
    await expect(a.fromLink('x', 'javascript:1')).rejects.toThrow(/unsafe/);
    await a.launch(item({ kind: 'url', target: 'steam://rungameid/1' }));
    expect(links).toEqual(['steam://rungameid/1']);
  });
  test('a saved link is checked again, and failures are explained', async () => {
    await expect(apps().launch(item({ kind: 'url', target: 'file:///C:/x.exe' }))).rejects.toThrow(/unsafe/);
    expect(links).toEqual([]);
    const broken = apps({ openExternal: async () => { throw new Error('0x483'); } });
    await expect(broken.launch(item({ kind: 'url', target: 'steam://x' }))).rejects.toThrow('"Game" didn\'t open. The app that handles "steam:" links may not be installed.');
    await expect(broken.launch(item({ kind: 'url', target: 'https://x.com' }))).rejects.toThrow(/web browser/);
  });
});

describe('adding files', () => {
  test('programs, folders and documents', async () => {
    const a = apps();
    const exe = make('Roblox/RobloxPlayerBeta.exe');
    const added = await a.fromFile(exe);
    expect(added).toMatchObject({ name: 'RobloxPlayerBeta', kind: 'file', target: exe, args: '', icon: iconOf(exe), launchCount: 0, lastLaunchedAt: null });
    expect(added.id).toBeTruthy();
    expect((await a.fromFile(join(dir, 'Roblox'))).name).toBe('Roblox');
    expect((await a.fromFile(make('notes v1.2.txt'))).name).toBe('notes v1.2.txt');
    expect((await a.fromFile(make('run.CMD'))).name).toBe('run');
  });
  test('a shortcut stays the target but shows the icon of its program', async () => {
    const a = apps();
    const exe = make('app/Discord.exe');
    const lnk = link('Discord.lnk - Shortcut.lnk', exe, '--processStart Discord.exe');
    expect(await a.fromFile(lnk)).toMatchObject({ name: 'Discord', kind: 'file', target: lnk, args: '', icon: iconOf(exe) });
    const ico = make('app/web.ico');
    const chat = link('Chat.lnk', exe, '--app-id=1', { icon: '%GAMES%/web.ico' });
    expect((await apps({ env: { games: join(dir, 'app') } }).fromFile(chat)).icon).toBe(iconOf(ico));
    expect((await a.fromFile(link('Dead.lnk', join(dir, 'gone.exe')))).icon).toBe(iconOf(join(dir, 'Dead.lnk')));
    expect((await a.fromFile(link('Own icon.lnk', exe, '', { icon: ico }))).icon).toBe(iconOf(ico));
    expect((await a.fromFile(link('Library.lnk', exe, '', { icon: make('app/shell32.dll') }))).icon).toBe(iconOf(exe));
  });
  test('a shortcut that cannot be read, or an icon that fails, is still added', async () => {
    const a = apps({ readShortcut: () => { throw new Error('Failed to read shortcut link'); }, iconFor: async () => { throw new Error('x'); } });
    expect(await a.fromFile(make('Thing.lnk'))).toMatchObject({ name: 'Thing', icon: null });
  });
  test('internet shortcuts become links', async () => {
    const a = apps();
    const ico = make('game.ico');
    const url = make('Portal 2.url', `[{000214A0}]\r\nProp3=19,0\r\n[InternetShortcut]\r\nIDList=\r\nURL=steam://rungameid/620\r\nIconIndex=0\r\nIconFile=${ico}\r\n`);
    expect(await a.fromFile(url)).toMatchObject({ name: 'Portal 2', kind: 'url', target: 'steam://rungameid/620', icon: iconOf(ico) });
    await expect(a.fromFile(make('bad.url', '[InternetShortcut]\r\nURL=file:///C:/evil.exe'))).rejects.toThrow(/unsafe/);
    await expect(a.fromFile(make('none.url', 'hello'))).rejects.toThrow('"none" doesn\'t contain a link.');
    expect(parseUrlFile(bytesOf('[Other]\nURL=https://a\n[InternetShortcut]\nurl = https://b=c'))).toEqual({ url: 'https://b=c', icon: null });
    expect(parseUrlFile(new Uint8Array(100_000))).toBeNull();
  });
  test('readable errors', async () => {
    await expect(apps().fromFile(join(dir, 'gone.exe'))).rejects.toThrow('"gone" no longer exists.');
    await expect(apps().fromFile('relative.exe')).rejects.toThrow(/Choose a file/);
    await expect(apps().fromFile('/a\0b')).rejects.toThrow(/Choose a file/);
  });
  test('names', () => {
    for (const [path, name] of [
      ['C:\\x\\Discord.lnk', 'Discord'], ['C:\\x\\Shortcut to Paint.lnk', 'Paint'], ['C:\\x\\Game.exe - Shortcut (2).lnk', 'Game'], ['D:\\', 'D:\\'], ['C:\\x\\.exe', '.exe'], ['/a/b c.exe', 'b c'], ['C:\\x\\My.Game.v2.exe', 'My.Game.v2'],
    ] as const) expect(cleanName(path), path).toBe(name);
  });
});

describe('launching', () => {
  test('without options Windows opens the item itself', async () => {
    const lnk = link('A.lnk', make('a.exe'));
    await apps().launch(item({ target: lnk }));
    expect(opened).toEqual([lnk]);
  });
  test('missing files and refusals are explained', async () => {
    await expect(apps().launch(item({ target: join(dir, 'gone.exe') }))).rejects.toThrow('"Game" was moved or deleted, or its drive isn\'t connected. Remove it and add it again.');
    await expect(apps({ openPath: async () => 'Access is denied. (0x5)' }).launch(item({ target: make('a.exe') }))).rejects.toThrow('"Game" didn\'t open. Access is denied. (0x5)');
    await expect(apps({ openPath: async () => { throw new Error('boom'); } }).launch(item({ target: make('a.exe') }))).rejects.toThrow(/boom/);
  });
  test('a waiting permission prompt does not hold up the app', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const done = apps({ openPath: () => new Promise(() => {}) }).launch(item({ target: make('a.exe') }));
    await vi.waitFor(async () => { await vi.advanceTimersByTimeAsync(5000); expect(vi.getTimerCount()).toBe(0); });
    await done;
  });
  test('a program with options starts directly, without a shell', async () => {
    spawning.fake = true;
    const exe = make('my games/game.exe');
    await apps().launch(item({ target: exe, args: '--name "two words" & calc | x' }));
    expect(calls()).toHaveLength(1);
    expect(calls()[0]).toMatchObject({ file: exe, args: ['--name', 'two words', '&', 'calc', '|', 'x'], options: { cwd: join(dir, 'my games'), detached: true, stdio: 'ignore', shell: false, windowsVerbatimArguments: false } });
    expect(opened).toEqual([]);
  });
  test('a shortcut with options starts its program with both sets of options', async () => {
    spawning.fake = true;
    const exe = make('app/a.exe');
    await apps().launch(item({ target: link('A.lnk', exe, '--from "the link"'), args: '--mine' }));
    await apps().launch(item({ target: link('B.lnk', exe, '', { cwd: dir }), args: '--mine' }));
    expect(calls().map((c) => [c.file, c.args, c.options.cwd])).toEqual([[exe, ['--from', 'the link', '--mine'], join(dir, 'app')], [exe, ['--mine'], dir]]);
    await expect(apps().launch(item({ target: make('Store app.lnk'), args: '-x' }))).rejects.toThrow(/can't be added to the shortcut/);
    await expect(apps().launch(item({ target: link('Doc.lnk', make('a.txt')), args: '-x' }))).rejects.toThrow(/only work with programs/);
  });
  test('batch files run through cmd with checked options', async () => {
    spawning.fake = true;
    const bat = make('run it.bat');
    await apps().launch(item({ target: bat, args: 'one "two three"' }));
    expect(calls()[0]).toMatchObject({ file: 'C:\\Windows\\System32\\cmd.exe', args: ['/d', '/v:off', '/s', '/c', `""${bat}" one "two three""`], options: { windowsVerbatimArguments: true, shell: false, cwd: dir } });
    for (const args of ['x & calc', '%COMSPEC%', 'a "b\\" & calc"', '"a & calc"']) await expect(apps().launch(item({ target: bat, args }))).rejects.toThrow(/can't contain any of these/);
    expect(calls()).toHaveLength(1);
  });
  test('options for documents and scripts are refused instead of ignored', async () => {
    for (const name of ['a.txt', 'a.ps1', 'a.vbs', 'a.msi']) await expect(apps().launch(item({ target: make(name), args: '-x' }))).rejects.toThrow('Launch options only work with programs. Clear them to open "Game".');
  });
  test.each([['ENOENT', /wasn't found/], ['EACCES', /administrator rights/], ['UNKNOWN', /couldn't be started/]])('%s while starting', async (code, message) => {
    Object.assign(spawning, { fake: true, error: code });
    await expect(apps().launch(item({ target: make('a.exe'), args: '-x' }))).rejects.toThrow(message);
  });
  test('really starting a program elsewhere: detached, right folder, exact arguments, no waiting', async () => {
    const out = join(dir, 'out');
    const script = make('sub folder/run.sh', `#!/bin/sh\npwd > "${out}.tmp"\nfor a in "$@"; do echo "[$a]" >> "${out}.tmp"; done\nmv "${out}.tmp" "${out}"\nsleep 2\n`);
    chmodSync(script, 0o755);
    const started = Date.now();
    await apps({ platform: 'linux' }).launch(item({ target: script, args: 'a "b c" $(touch x) ; "" *' }));
    expect(Date.now() - started).toBeLessThan(1000);
    await vi.waitFor(() => expect(readFileSync(out, 'utf8')).toBe(`${join(dir, 'sub folder')}\n[a]\n[b c]\n[$(touch]\n[x)]\n[;]\n[]\n[*]\n`), 3000);
    chmodSync(script, 0o644);
    await expect(apps({ platform: 'linux' }).launch(item({ target: script, args: 'a' }))).rejects.toThrow(/start "Game"/);
  });
});

describe('installed apps', () => {
  const START = 'Microsoft/Windows/Start Menu/Programs';
  test('lists apps of everyone and this user, without duplicates, help and uninstallers', async () => {
    const exe = (name: string) => make(`bin/${name}`);
    const steam = exe('steam.exe');
    const word = exe('word.exe');
    link(`all/${START}/Steam/Steam.lnk`, steam);
    link(`all/${START}/Steam/Uninstall Steam.lnk`, exe('uninst.exe'));
    make(`all/${START}/Steam/Steam Support Center.url`, '[InternetShortcut]\nURL=https://support.example.com');
    make(`me/${START}/Steam/Portal 2.url`, '[InternetShortcut]\nURL=steam://rungameid/620');
    link(`me/${START}/Steam.lnk`, steam);
    link(`all/${START}/apple app.lnk`, exe('apple.exe'));
    link(`all/${START}/Word.lnk`, word);
    link(`all/${START}/Word (safe mode).lnk`, word, '/safe');
    link(`all/${START}/Tool/ReadMe.lnk`, exe('readme2.exe'));
    link(`all/${START}/Tool/Manual thing.lnk`, make('bin/manual.pdf'));
    link(`all/${START}/Tool/Clean up.lnk`, exe('unins000.exe'));
    link(`all/${START}/Tool/Remover.lnk`, 'C:\\Windows\\System32\\msiexec.exe', '/x {GUID}');
    link(`all/${START}/Tool/Gone.lnk`, join(dir, 'bin/gone.exe'));
    link(`all/${START}/Tool/Folder.lnk`, join(dir, 'bin'));
    link(`all/${START}/Python 3.12/IDLE.lnk`, exe('idle312.exe'));
    link(`all/${START}/Python 3.13/IDLE.lnk`, exe('idle313.exe'));
    make(`all/${START}/Store thing.lnk`);
    make(`all/${START}/desktop.ini`);
    make(`all/${START}/ClickOnce.appref-ms`);
    const list = await apps().listInstalled();
    expect(list.map((a) => a.name)).toEqual(['apple app', 'ClickOnce', 'IDLE (Python 3.12)', 'IDLE (Python 3.13)', 'Portal 2', 'Steam', 'Store thing', 'Word', 'Word (safe mode)']);
    expect(list.find((a) => a.name === 'Steam')!.target).toBe(join(dir, 'me', START, 'Steam.lnk'));
    for (const app of list) await apps().fromFile(app.target);
  });
  test('nothing there, or not Windows', async () => {
    expect(await apps().listInstalled()).toEqual([]);
    expect(await apps({ env: {} }).listInstalled()).toEqual([]);
    expect(await apps({ platform: 'linux' }).listInstalled()).toEqual([]);
  });
  test('apps whose names only sound like help are kept', async () => {
    for (const name of ['HTML Help Workshop', 'Manual Camera', 'Google Docs', 'License Plate Game', 'SupportAssist', 'Visiting Hours']) link(`all/${START}/${name}.lnk`, make(`bin/${name}.exe`));
    for (const name of ['Git FAQs', 'Tool Help', 'License Agreement', 'Release Notes', 'Tool on the Web site', 'Remove Tool', 'Tool User Guide']) link(`all/${START}/${name}.lnk`, make(`bin/${name}.exe`));
    expect((await apps().listInstalled()).map((a) => a.name)).toEqual(['Google Docs', 'HTML Help Workshop', 'License Plate Game', 'Manual Camera', 'SupportAssist', 'Visiting Hours']);
  });
});
