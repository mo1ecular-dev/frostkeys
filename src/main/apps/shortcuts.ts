import { readdir, readFile, stat } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import type { InstalledApp } from '../../shared/types';
import { decodeText } from '../importers/text';

export interface Shortcut {
  target: string;
  args: string;
  /** Icon file and working folder, when the shortcut names them. */
  icon?: string;
  cwd?: string;
}
type ReadShortcut = (path: string) => Shortcut | null;

const MAX_URL_FILE = 64 * 1024;
const MAX_DEPTH = 6;
const MAX_SHORTCUTS = 5000;

/** Reads the address and icon from a Windows .url file. */
export function parseUrlFile(bytes: Uint8Array): { url: string; icon: string | null } | null {
  if (bytes.length > MAX_URL_FILE) return null;
  let section = '';
  let url = '';
  let icon: string | null = null;
  for (const raw of decodeText(bytes).split(/\r\n|\n|\r/)) {
    const line = raw.trim();
    if (line.startsWith('[')) section = line.toLowerCase();
    if (section !== '[internetshortcut]') continue;
    const at = line.indexOf('=');
    const key = line.slice(0, Math.max(at, 0)).trim().toLowerCase();
    const value = line.slice(at + 1).trim();
    if (key === 'url' && !url) url = value;
    if (key === 'iconfile') icon = value || null;
  }
  return url ? { url, icon } : null;
}

/** Fills in %SystemRoot% and similar. Windows ignores the letter case of these names. */
export function expandEnv(text: string, env: NodeJS.ProcessEnv): string {
  return text.replace(/%([^%]+)%/g, (whole, name: string) => envValue(env, name) ?? whole);
}
export function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

const OPENABLE = new Set(['.lnk', '.url', '.appref-ms']);
const DOCUMENTS = new Set(['.txt', '.htm', '.html', '.mht', '.chm', '.hlp', '.pdf', '.rtf', '.md', '.url', '.doc', '.docx', '.xml', '.ini', '.log']);
const NOT_AN_APP = /\b(uninstall\w*|unins\d+|deinstall\w*|désinstaller|desinstalar|disinstalla|avinstallera|avinstaller|afinstaller|read ?me|release notes|change ?log|licen[cs]e (agreement|terms)|eula|documentation|user (guide|manual)|faqs?|website|web ?site|home ?page|online support)\b|\b(help|manual|licen[cs]e)$|^(visit|remove) /i;

/** Start menu shortcuts of all users and this user. */
export async function findInstalled(env: NodeJS.ProcessEnv, readShortcut: ReadShortcut): Promise<InstalledApp[]> {
  const found: { name: string; target: string; folder: string }[] = [];
  const seen = new Set<string>();
  // This user's shortcuts first, so they win over the same app installed for everyone.
  for (const base of [envValue(env, 'APPDATA'), envValue(env, 'ProgramData')]) {
    if (!base) continue;
    for (const { path, folder } of await listShortcuts(join(base, 'Microsoft', 'Windows', 'Start Menu', 'Programs'))) {
      const name = cleanName(path);
      if (NOT_AN_APP.test(name)) continue;
      const key = await launchKey(path, env, readShortcut);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      found.push({ name, target: path, folder });
    }
  }
  const uses = new Map<string, number>();
  for (const f of found) uses.set(f.name.toLowerCase(), (uses.get(f.name.toLowerCase()) ?? 0) + 1);
  return found
    .map(({ name, target, folder }) => ({ name: uses.get(name.toLowerCase())! > 1 && folder ? `${name} (${folder})` : name, target }))
    .filter((app, i, all) => all.findIndex((o) => o.name.toLowerCase() === app.name.toLowerCase()) === i)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
}

/** What the shortcut starts, for spotting duplicates. null when it is not an app. */
async function launchKey(path: string, env: NodeJS.ProcessEnv, readShortcut: ReadShortcut): Promise<string | null> {
  const ext = win32.extname(path).toLowerCase();
  if (ext === '.url') {
    const url = await readFile(path).then(parseUrlFile, () => null);
    // Games add steam: and similar shortcuts. Web addresses here are only help and shop pages.
    return url && !/^(https?|file):/i.test(url.url) ? url.url.toLowerCase() : null;
  }
  const shortcut = ext === '.lnk' ? readShortcut(path) : null;
  // Some installers create shortcuts without a readable target. They still open fine.
  if (!shortcut?.target) return path.toLowerCase();
  const target = expandEnv(shortcut.target, env);
  const program = win32.basename(target).toLowerCase();
  if (DOCUMENTS.has(win32.extname(program)) || /^unins(tall\w*|\d+)\.exe$/.test(program)) return null;
  if (program === 'msiexec.exe' && /[/-](x|uninstall)\b/i.test(shortcut.args)) return null;
  if (win32.isAbsolute(target) && !target.startsWith('\\\\')) {
    const info = await stat(target).catch((e: NodeJS.ErrnoException) => e.code);
    if (info === 'ENOENT' || info === 'ENOTDIR' || (typeof info === 'object' && info.isDirectory())) return null;
  }
  return `${target} ${shortcut.args.trim()}`.toLowerCase();
}

async function listShortcuts(root: string): Promise<{ path: string; folder: string }[]> {
  const out: { path: string; folder: string }[] = [];
  const walk = async (dir: string, folder: string, depth: number): Promise<void> => {
    // Missing folders and folders without access are normal here.
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (out.length >= MAX_SHORTCUTS) return;
      const path = join(dir, entry.name);
      if (entry.isDirectory() && depth < MAX_DEPTH) await walk(path, entry.name, depth + 1);
      else if (entry.isFile() && OPENABLE.has(win32.extname(entry.name).toLowerCase())) out.push({ path, folder });
    }
  };
  await walk(root, '', 1);
  return out;
}

const HIDDEN_ENDINGS = new Set(['.exe', '.com', '.bat', '.cmd', '.lnk', '.url', '.appref-ms', '.app', '.desktop']);

/** A tidy name for the tile, such as "Discord" for "Discord.lnk - Shortcut". */
export function cleanName(path: string): string {
  const base = win32.basename(path);
  const ext = win32.extname(base);
  const name = (HIDDEN_ENDINGS.has(ext.toLowerCase()) ? base.slice(0, -ext.length) : base)
    .replace(/^shortcut to /i, '')
    .replace(/ - shortcut( \(\d+\))?$/i, '')
    .replace(/\.(exe|lnk|url)$/i, '')
    .trim();
  return (name || base || path).slice(0, 80).trim();
}
