import type { ChildProcess } from 'node:child_process';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { killTree, runClaude } from '../../src/main/assistant/command';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn((..._: unknown[]) => ({ on: () => undefined })) }));
vi.mock('node:child_process', () => ({ spawn }));

const real = process.platform;
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' });
  vi.stubEnv('SystemRoot', 'C:\\WINDOWS');
  spawn.mockClear();
});
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: real });
  vi.unstubAllEnvs();
});

// Windows looks for a program without a path in the current folder first.
it('ends processes with the taskkill of Windows', () => {
  killTree({ pid: 42, exitCode: null, signalCode: null } as ChildProcess);
  expect(spawn).toHaveBeenCalledExactlyOnceWith('C:\\WINDOWS\\System32\\taskkill.exe', ['/pid', '42', '/T', '/F'], expect.anything());
});
it('runs scripts with the cmd.exe of Windows, whatever ComSpec says', () => {
  runClaude({ file: 'C:\\npm\\claude.cmd', viaShell: true }, ['mcp'], { cwd: 'C:\\', env: { ComSpec: 'cmd.exe' } });
  expect(spawn).toHaveBeenCalledExactlyOnceWith('C:\\WINDOWS\\System32\\cmd.exe', ['/d', '/s', '/c', '""C:\\npm\\claude.cmd" "mcp""'], expect.anything());
});
