import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ConnectInfo } from '../../shared/types';
import { claudeEnv, killTree, runClaude, type ClaudeCommand } from '../assistant/command';
import { TOOLS } from './definitions';
import { writePrivateFile } from './private-file';
import { zip } from './zip';

/** How another program starts the bridge. It finds the app by itself, so nothing secret is stored elsewhere. */
export interface BridgeCommand {
  command: string;
  args: string[];
  env: Record<string, string>;
}
const NAME = 'frostkey';

/** --env takes everything up to the next option, so the name cannot come right after it. */
const addArgs = ({ command, args, env }: BridgeCommand): string[] =>
  ['mcp', 'add', ...Object.entries(env).flatMap(([k, v]) => ['--env', `${k}=${v}`]), '--scope', 'user', NAME, '--', command, ...args];

export function connectInfo({ command, args, env }: BridgeCommand): ConnectInfo {
  return {
    // Double quotes work in PowerShell, the command prompt and every Linux and macOS shell.
    claudeCodeCommand: ['claude', ...addArgs({ command, args, env })].map((a) => (/^[\w=-]+$/.test(a) ? a : `"${a}"`)).join(' '),
    configJson: JSON.stringify({ mcpServers: { [NAME]: { command, args, env } } }, null, 2),
  };
}

/** Adds Frostkey to the person's Claude Code, for every folder. Replaces an older entry. */
export async function connectClaudeCode(opts: { claude: ClaudeCommand; bridge: BridgeCommand; env?: NodeJS.ProcessEnv }): Promise<void> {
  const env = claudeEnv(opts.env ?? process.env);
  // Fails when there is no older entry, which is fine.
  await runToEnd(opts.claude, ['mcp', 'remove', '--scope', 'user', NAME], env);
  const added = await runToEnd(opts.claude, addArgs(opts.bridge), env);
  if (added.code !== 0) {
    const reason = added.output.trim().split('\n')[0];
    throw new Error(`Claude Code could not be connected.${reason ? ` It said: ${reason}` : ''}`);
  }
}

function runToEnd(claude: ClaudeCommand, args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = runClaude(claude, args, { cwd: homedir(), env });
    let output = '';
    const timer = setTimeout(() => {
      killTree(child);
      reject(new Error('Claude Code did not answer in time. Try again.'));
    }, 30_000);
    child.stdin?.end();
    child.stdout?.on('data', (d: Buffer) => (output += d.toString()));
    child.stderr?.on('data', (d: Buffer) => (output += d.toString()));
    child.once('error', () => {
      clearTimeout(timer);
      reject(new Error('Claude Code could not be started.'));
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

/** Builds the file that Claude Desktop installs with a click. It holds no token, the bridge reads that from the running app. */
export async function buildDesktopExtension(opts: { bridgeFile: string; outDir: string; version: string; iconFile?: string }): Promise<string> {
  const manifest = {
    manifest_version: '0.3',
    name: NAME,
    display_name: 'Frostkey',
    version: opts.version,
    description: 'Let Claude create, edit and run your keyboard and mouse macros.',
    long_description: 'Connects Claude to the Frostkey app on this computer. Keep Frostkey open while you use it. Nothing is sent anywhere else.',
    author: { name: 'Frostkey' },
    license: 'MIT',
    ...(opts.iconFile && { icon: 'icon.png' }),
    keywords: ['macro', 'keyboard', 'mouse', 'automation'],
    server: {
      type: 'node',
      entry_point: 'server/index.cjs',
      mcp_config: { command: 'node', args: ['${__dirname}/server/index.cjs'], env: {} },
    },
    tools: Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.title })),
    compatibility: { platforms: ['win32', 'darwin', 'linux'], runtimes: { node: '>=20.3.0' } },
  };
  const file = join(opts.outDir, 'Frostkey.mcpb');
  await writePrivateFile(file, zip([
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) },
    { name: 'server/index.cjs', data: await readFile(opts.bridgeFile) },
    ...(opts.iconFile ? [{ name: 'icon.png', data: await readFile(opts.iconFile) }] : []),
  ]));
  return file;
}
