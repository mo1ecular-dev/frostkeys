import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { writePrivateFile } from './private-file';

/**
 * Kept across restarts for clients that were set up with the address and token. The port is only
 * saved the first time: if another program borrows it for a while, Frostkey goes back to it afterwards.
 */
export interface Identity {
  token: string;
  port: number | null;
}

/** Below the range Windows and Linux hand out to other programs. Tried in order. */
export const PORTS = [27184, 31415, 23571, 28657, 17711];

const schema = z.object({
  token: z.string().regex(/^[\w-]{43}$/),
  port: z.number().int().min(1024).max(65535).nullable(),
});
export const newToken = (): string => randomBytes(32).toString('base64url');
const file = (dataDir: string) => join(dataDir, 'mcp.json');

export async function loadIdentity(dataDir: string): Promise<Identity> {
  let text = '';
  try {
    text = await readFile(file(dataDir), 'utf8');
  } catch (e) {
    // Any other problem may pass, and a new token would cut off every client that is set up.
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    const fresh: Identity = { token: newToken(), port: null };
    await saveIdentity(dataDir, fresh);
    return fresh;
  }
}

export const saveIdentity = (dataDir: string, identity: Identity): Promise<void> =>
  writePrivateFile(file(dataDir), `${JSON.stringify(identity)}\n`);
