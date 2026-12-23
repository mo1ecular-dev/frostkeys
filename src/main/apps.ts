import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, win32 } from 'node:path';
import { newId } from '../shared/macro';
import type { AppItem, InstalledApp } from '../shared/types';
import { batchCommand, splitArgs } from './apps/args';
import { cleanLink } from './apps/links';
import { cleanName, envValue, expandEnv, findInstalled, parseUrlFile, type Shortcut } from './apps/shortcuts';

export interface AppsDeps {
  platform: NodeJS.Platform;
  /** PNG data URL. */
  iconFor(path: string): Promise<string | null>;
  /** Windows .lnk. Pass on icon and cwd when known, they give the right picture and working folder. */
  readShortcut(path: string): Shortcut | null;
  /** '' when fine, like Electron shell.openPath. */
  openPath(path: string): Promise<string>;
  openExternal(url: string): Promise<void>;
  env: NodeJS.ProcessEnv;
}
export interface Apps {
  fromFile(path: string): Promise<AppItem>;
  fromLink(name: string, url: string): Promise<AppItem>;
  listInstalled(): Promise<InstalledApp[]>;
  launch(app: AppItem): Promise<void>;
}

/** Opening can wait on a permission prompt or a sleeping drive. The app should not wait with it. */
const PATIENCE_MS = 4000;

export function createApps(deps: AppsDeps): Apps {
  const windows = deps.platform === 'win32';

  const item = (kind: AppItem['kind'], name: string, target: string, icon: string | null): AppItem => ({
    id: newId(), name, kind, target, args: '', icon, addedAt: Date.now(), launchCount: 0, lastLaunchedAt: null,
  });

  const readShortcut = (path: string): Shortcut | null => {
    try {
      return deps.readShortcut(path);
    } catch {
      return null;
    }
  };
  /** An icon library such as shell32.dll holds many icons, and only the first could be read. */
  const ownIcon = (icon: string | null | undefined): string | null => (icon && /\.(ico|exe)$/i.test(icon) ? icon : null);
  /** The first icon that can be read. A missing icon is never a reason to fail. */
  async function firstIcon(paths: (string | null | undefined)[]): Promise<string | null> {
    for (const raw of paths) {
      if (!raw) continue;
      const path = expandEnv(raw, deps.env);
      if (!(await stat(path).catch(() => null))) continue;
      const icon = await deps.iconFor(path).catch(() => null);
      if (icon) return icon;
    }
    return null;
  }

  async function fromFile(path: string): Promise<AppItem> {
    if (!isAbsolute(path) || path.includes('\0')) throw new Error('Choose a file or folder on this computer.');
    const name = cleanName(path);
    try {
      await stat(path);
    } catch (e) {
      throw new Error(isMissing(e) ? `"${name}" no longer exists.` : `Frostkey isn't allowed to read "${name}".`);
    }
    const ext = win32.extname(path).toLowerCase();
    if (ext === '.url') {
      const shortcut = await readFile(path).then(parseUrlFile, () => null);
      if (!shortcut) throw new Error(`"${name}" doesn't contain a link.`);
      return item('url', name, cleanLink(shortcut.url).url, await firstIcon([ownIcon(shortcut.icon)]));
    }
    if (ext === '.lnk') {
      const shortcut = readShortcut(path);
      // The plain file icon of a .lnk is a generic one, so what it points to comes first.
      return item('file', name, path, await firstIcon([ownIcon(shortcut?.icon), shortcut?.target, path]));
    }
    return item('file', name, path, await firstIcon([path]));
  }

  async function fromLink(name: string, url: string): Promise<AppItem> {
    const link = cleanLink(url);
    return item('url', name.trim().slice(0, 80).trim() || link.label, link.url, null);
  }

  async function launch(app: AppItem): Promise<void> {
    if (app.kind === 'url') return openLink(app);
    const info = await within(stat(app.target).catch((e: unknown) => (isMissing(e) ? 'missing' : null)), null);
    if (info === 'missing') throw new Error(`"${app.name}" was moved or deleted, or its drive isn't connected. Remove it and add it again.`);
    if (app.args.trim()) return launchWithArgs(app, splitArgs(app.args));

    const problem = await within(deps.openPath(app.target).catch((e: unknown) => textOf(e) || 'Unknown error'), '');
    if (problem) throw new Error(`"${app.name}" didn't open. ${problem}`);
  }

  async function openLink(app: AppItem): Promise<void> {
    // Checked again, because the saved list could have been edited outside the app.
    const { url } = cleanLink(app.target);
    const opened = await within(deps.openExternal(url).then(() => true, () => false), true);
    if (opened) return;
    const scheme = url.slice(0, url.indexOf(':') + 1);
    throw new Error(/^https?:/.test(scheme)
      ? `"${app.name}" didn't open. Check that a web browser is set as default.`
      : `"${app.name}" didn't open. The app that handles "${scheme}" links may not be installed.`);
  }

  async function launchWithArgs(app: AppItem, args: string[]): Promise<void> {
    if (!windows) return start(app.name, app.target, args, win32.dirname(app.target));
    let target = app.target;
    let cwd = win32.dirname(target);
    if (win32.extname(target).toLowerCase() === '.lnk') {
      const shortcut = readShortcut(target);
      if (!shortcut?.target) throw new Error(`Launch options can't be added to the shortcut "${app.name}". Add the program itself instead.`);
      target = expandEnv(shortcut.target, deps.env);
      cwd = shortcut.cwd ? expandEnv(shortcut.cwd, deps.env) : win32.dirname(target);
      args = [...splitArgs(shortcut.args), ...args];
    }
    switch (win32.extname(target).toLowerCase()) {
      case '.exe': case '.com':
        return start(app.name, target, args, cwd);
      case '.bat': case '.cmd': {
        const command = batchCommand(target, args);
        if (!command) throw new Error(`The launch options for "${app.name}" can't contain any of these: " % ! ^ & | < >`);
        const shell = `${envValue(deps.env, 'SystemRoot') ?? 'C:\\Windows'}\\System32\\cmd.exe`;
        return start(app.name, shell, command, cwd, true);
      }
      default:
        throw new Error(`Launch options only work with programs. Clear them to open "${app.name}".`);
    }
  }

  function start(name: string, file: string, args: string[], cwd: string, verbatim = false): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const child = spawn(file, args, {
        cwd, env: deps.env, detached: true, stdio: 'ignore', shell: false, windowsVerbatimArguments: verbatim,
      });
      child.on('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    }).catch((e: unknown) => {
      throw new Error(startProblem(name, codeOf(e)));
    });
  }

  return {
    fromFile,
    fromLink,
    launch,
    listInstalled: async () => (windows ? findInstalled(deps.env, readShortcut) : []),
  };
}

function startProblem(name: string, code: string): string {
  switch (code) {
    case 'ENOENT': return `"${name}" couldn't be started because the program or its folder wasn't found.`;
    // Windows reports "needs administrator rights" as EACCES here.
    case 'EACCES': case 'EPERM':
      return `Windows didn't let Frostkey start "${name}" with launch options. It may need administrator rights. Clear the launch options to get the permission prompt.`;
    default: return `"${name}" couldn't be started. It may be damaged or made for another kind of computer.`;
  }
}

const codeOf = (e: unknown): string => (typeof e === 'object' && e !== null && 'code' in e ? String(e.code) : '');
const isMissing = (e: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes(codeOf(e));
const textOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The result, or the fallback when it takes too long. */
function within<T, F>(work: Promise<T>, fallback: F): Promise<T | F> {
  let timer: NodeJS.Timeout;
  const patience = new Promise<F>((resolve) => { timer = setTimeout(() => resolve(fallback), PATIENCE_MS); });
  return Promise.race([work, patience]).finally(() => clearTimeout(timer));
}
