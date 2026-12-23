import { readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { writePrivateFile } from './private-file';

/** What the running app tells the bridge about itself. */
export interface Discovery {
  url: string;
  token: string;
  pid: number;
  exe: string;
}

const schema = z.object({
  // Only this computer, so a tampered file cannot send the token anywhere else.
  url: z.string().regex(/^http:\/\/127\.0\.0\.1:\d{1,5}\/mcp$/),
  token: z.string().min(1),
  pid: z.number().int().positive(),
  exe: z.string(),
});

export const discoveryPath = (home = homedir()): string => join(home, '.frostkey', 'endpoint.json');

/** The app that is running right now, or null. Files left behind by a crash are ignored. */
export async function readDiscovery(path = discoveryPath()): Promise<Discovery | null> {
  try {
    const found = schema.parse(JSON.parse(await readFile(path, 'utf8')));
    return isRunning(found.pid) ? found : null;
  } catch {
    return null;
  }
}

export const writeDiscovery = (path: string, value: Discovery): Promise<void> =>
  writePrivateFile(path, `${JSON.stringify(value, null, 2)}\n`);

/** Removes the file only while it still describes this app, so a second copy keeps working. */
export async function removeDiscovery(path: string, mine: Discovery): Promise<void> {
  const current = await readDiscovery(path);
  if (current && !same(current, mine)) return;
  await rm(path, { force: true });
}

export const same = (a: Discovery, b: Discovery): boolean => a.pid === b.pid && a.url === b.url && a.token === b.token;

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}
