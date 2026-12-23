import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Replaces a file in one step, readable by its owner only. */
export async function writePrivateFile(path: string, data: string | Buffer): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    await writeFile(temp, data, { mode: 0o600 });
    await replace(temp, path);
  } catch (e) {
    await rm(temp, { force: true });
    throw e;
  }
}

/** Windows refuses to replace a file while another program is reading it, so try a few times. */
async function replace(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (e) {
      const busy = ['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '');
      if (!busy || attempt === 5) throw e;
      await new Promise((r) => setTimeout(r, 40));
    }
  }
}
