import { spawn, type ChildProcess } from 'node:child_process';
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** The installed Claude Code command. */
export interface ClaudeCommand {
  file: string;
  /** npm installs a .cmd script on Windows, which only cmd.exe can run. */
  viaShell: boolean;
}

export interface Machine {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
}
export const thisMachine = (): Machine => ({ platform: process.platform, env: process.env, home: homedir() });

export async function findClaude(machine: Machine = thisMachine()): Promise<ClaudeCommand | null> {
  for (const file of candidates(machine)) {
    if (await isProgram(file, machine.platform)) return { file, viaShell: /\.cmd$/i.test(file) };
  }
  return null;
}

/** Known places come first, because a program that was just installed is not on this process's PATH yet. */
export function candidates({ platform, env, home }: Machine): string[] {
  if (platform === 'win32') {
    const path = (env.Path ?? env.PATH ?? '').split(';').map((d) => d.trim().replace(/^"|"$/g, '')).filter(Boolean)
      // The Claude Desktop app also answers to "claude" there, and would open its window instead.
      .filter((d) => !/\\(WindowsApps|AnthropicClaude)(\\|$)/i.test(d));
    return [
      win(home, '.local', 'bin', 'claude.exe'),
      ...path.flatMap((d) => [win(d, 'claude.exe'), win(d, 'claude.cmd')]),
      ...(env.APPDATA ? [win(env.APPDATA, 'npm', 'claude.cmd')] : []),
      ...(env.LOCALAPPDATA ? [win(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'claude.exe')] : []),
    ].filter(isFull);
  }
  const path = (env.PATH ?? '').split(':').filter((d) => d.startsWith('/'));
  return [join(home, '.local/bin/claude'), ...path.map((d) => join(d, 'claude')), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'];
}
const win = (...parts: string[]): string => parts.map((p) => p.replace(/\\+$/, '')).join('\\');
/** A full Windows path. Anything shorter depends on the current folder, where anyone may have put a program. */
const isFull = (path: string): boolean => /^([a-z]:[\\/]|\\\\)/i.test(path);

/** A program that comes with Windows, by its full path for the same reason. */
export function systemProgram(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot ?? '';
  return win(isFull(root) ? root : 'C:\\Windows', 'System32', name);
}

async function isProgram(file: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    if (!(await stat(file)).isFile()) return false;
    if (platform !== 'win32') await access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Starts Claude Code without a console window. args must only hold text chosen by Frostkey. */
export function runClaude(claude: ClaudeCommand, args: readonly string[], opts: { cwd: string; env: NodeJS.ProcessEnv }): ChildProcess {
  if (claude.viaShell) {
    return spawn(systemProgram('cmd.exe'), ['/d', '/s', '/c', commandLine(claude.file, args)], {
      ...opts, windowsHide: true, windowsVerbatimArguments: true,
    });
  }
  // Its own process group on Linux and macOS, so stopping it also stops what it started.
  return spawn(claude.file, args, { ...opts, windowsHide: true, detached: process.platform !== 'win32' });
}

/** With /s, cmd.exe removes the outer quotes and runs the rest as it is. */
export function commandLine(file: string, args: readonly string[]): string {
  const quoted = [file, ...args].map((part) => {
    // These would end the quotes or be replaced by cmd.exe.
    if (/["%\r\n]/.test(part)) throw new Error('Claude Code or Frostkey is installed in a folder with " or % in its name. Move it to another folder and try again.');
    return `"${part}"`;
  });
  return `"${quoted.join(' ')}"`;
}

/** Stops the process and everything it started. */
export function killTree(child: ChildProcess): void {
  const { pid } = child;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    spawn(systemProgram('taskkill.exe'), ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
    return;
  }
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-pid, name);
    } catch {
      // Already gone.
    }
  };
  signal('SIGTERM');
  const force = setTimeout(() => signal('SIGKILL'), 2000).unref();
  child.once('close', () => clearTimeout(force));
}

/**
 * The environment for Claude Code. Frostkey may itself have been started from a Claude session,
 * whose own markers would confuse a second one. Everything about signing in stays.
 */
export function claudeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const session = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|AI_AGENT|TRACEPARENT|MCP_CONNECTION_NONBLOCKING|MCP_TOOL_TIMEOUT|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|CHILD_SESSION|SSE_PORT|SESSION_\w+|REMOTE\w*|MESSAGING_\w+|SAFE_MODE|SIMPLE))$/i;
  const clean = Object.fromEntries(Object.entries(env).filter(([name]) => !session.test(name)));
  // A company proxy must not get requests meant for this computer.
  const bypass = [clean.NO_PROXY ?? clean.no_proxy, '127.0.0.1', 'localhost'].filter(Boolean).join(',');
  return {
    ...clean, NO_PROXY: bypass, no_proxy: bypass,
    // Personal instructions for coding do not belong in this chat.
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    // Windows: a "node" or "git" lying in the current folder must not be started instead of the real one.
    NoDefaultCurrentDirectoryInExePath: '1',
  };
}
