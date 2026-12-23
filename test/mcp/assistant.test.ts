import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createAssistant } from '../../src/main/assistant';
import { candidates, claudeEnv, commandLine, findClaude, systemProgram } from '../../src/main/assistant/command';
import { describeAction, explainFailure, TEXT } from '../../src/main/assistant/wording';
import type { ChatMessage } from '../../src/shared/types';
import type { Access } from '../../src/main/mcp/server';
import { call, connectHttp, startService, tempDir, until } from './helpers';

const access: Access = { url: 'http://127.0.0.1:27184/mcp', token: 'secret-token', revoke() {} };

/** Uses the fake command only. Should a real one ever be found, the address below keeps it from reaching anything. */
async function setUp(options: { silenceMs?: number; lend?: () => Access | null } = {}) {
  const home = await tempDir();
  const bin = join(home, '.local', 'bin');
  const dataDir = join(home, 'data');
  const logFile = join(home, 'log.jsonl');
  mkdirSync(bin, { recursive: true });
  copyFileSync(join(import.meta.dirname, 'fake-claude.mjs'), join(bin, 'claude.mjs'));
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/claude.mjs" "$@"\n`, { mode: 0o755 });
  let on = true;
  let revoked = 0;
  const assistant = createAssistant({
    lend: options.lend ?? (() => (on ? { ...access, revoke: () => void revoked++ } : null)),
    dataDir,
    machine: {
      platform: process.platform, home,
      env: { PATH: '/usr/bin:/bin', FAKE_LOG: logFile, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'x', ANTHROPIC_API_KEY: 'mine', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' },
    },
    ...(options.silenceMs && { silenceMs: options.silenceMs }),
  });
  onTestFinished(() => assistant.dispose());
  return {
    assistant, dataDir,
    turnOff: () => (on = false),
    revoked: () => revoked,
    log: () => readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)),
    ask: async (text: string): Promise<ChatMessage[]> => {
      await assistant.send(text);
      await until(() => !assistant.state.busy, 'the answer');
      return assistant.state.messages;
    },
  };
}
const last = (messages: ChatMessage[]) => messages.at(-1)!;

describe('chat', () => {
  it('streams an answer with its actions', async () => {
    const { assistant, ask, log, dataDir, revoked } = await setUp();
    const seen: string[] = [];
    assistant.onChange(() => seen.push(last(assistant.state.messages)?.text ?? ''));
    const messages = await ask('Make a jump macro');
    expect(messages).toMatchObject([
      { role: 'user', text: 'Make a jump macro', streaming: false },
      {
        role: 'assistant', text: 'Let me look.\n\nKlar ❄️ für dich', streaming: false,
        actions: ['Looked at your macros', 'Created "Jumper"', 'Could not start a macro'],
      },
    ]);
    await until(() => seen.at(-1) === messages[1]!.text, 'the last update');
    expect(seen).toContain('Let me look.');

    const [run] = log();
    expect(run.text).toBe('Make a jump macro');
    expect(run.args.join(' ')).not.toMatch(/jump|secret-token/);
    expect(run.args).toEqual(expect.arrayContaining(['--print', '--strict-mcp-config', '--disable-slash-commands']));
    expect(run.args[run.args.indexOf('--tools') + 1]).toBe('');
    expect(run.args[run.args.indexOf('--allowedTools') + 1]).toBe('mcp__frostkey');
    expect(run.config).toEqual({ mcpServers: { frostkey: { type: 'http', url: access.url, headers: { Authorization: 'Bearer secret-token' } } } });
    expect(run.configMode).toBe(0o600);
    expect(run.settings).toEqual({ disableAllHooks: true });
    expect(run.prompt).toContain('Frostkey');
    expect(run.env).toContain('ANTHROPIC_API_KEY');
    expect(run.env).not.toContain('CLAUDECODE');
    expect(run.env).not.toContain('CLAUDE_CODE_SESSION_ID');
    expect(run.noProxy).toContain('127.0.0.1');
    expect(run.cwd.endsWith(join('assistant', 'work'))).toBe(true);
    expect(readdirSync(run.cwd)).toEqual([]);
    expect(revoked()).toBeGreaterThan(0);
    expect(readdirSync(join(dataDir, 'assistant')).filter((f) => f.startsWith('mcp-'))).toEqual([]);
  });

  it('continues the same conversation until it is cleared', async () => {
    const { assistant, ask, log } = await setUp();
    await ask('one');
    await ask('two');
    assistant.clear();
    expect(assistant.state).toMatchObject({ busy: false, messages: [] });
    await ask('three');
    const resumes = log().map((r) => (r.args.includes('--resume') ? r.args[r.args.indexOf('--resume') + 1] : null));
    expect(resumes).toEqual([null, '7db9257b-c799-488b-b499-e1dd53b54403', null]);
  });
  it('starts over quietly when Claude no longer has the conversation', async () => {
    const { ask, log } = await setUp();
    await ask('one');
    const messages = await ask('forgotten');
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(last(messages).text).toContain('Klar');
    expect(log().map((r) => r.args.includes('--resume'))).toEqual([false, true, false]);
  });
  it('sends messages that start with a slash as text', async () => {
    const { ask, log } = await setUp();
    await ask('/clear the W key');
    expect(log()[0].text).toBe(' /clear the W key');
  });
  it('shows an answer that only comes with the result', async () => {
    const { ask } = await setUp();
    expect(last(await ask('plain result'))).toMatchObject({ role: 'assistant', text: 'Only at the end.' });
  });

  it.each([
    ['signed out', TEXT.signIn],
    ['no tools', TEXT.noTools],
    ['offline', TEXT.offline],
    ['old version', TEXT.outdated],
    ['limit', /^You have reached your Claude usage limit\. It resets (at|on) .+\.$/],
  ])('explains when it fails: %s', async (scenario, expected) => {
    const { ask, assistant } = await setUp();
    const messages = await ask(scenario);
    expect(messages.map((m) => m.role)).toEqual(['user', 'error']);
    expect(last(messages).text).toMatch(expected);
    expect(assistant.state.busy).toBe(false);
  });
  it('keeps what was said before a crash', async () => {
    const { ask } = await setUp();
    expect(await ask('crash')).toMatchObject([
      {}, { role: 'assistant', text: 'Half an ans', streaming: false }, { role: 'error', text: 'Claude Code stopped with a problem: Segmentation fault' },
    ]);
  });
  it('gives up when Claude goes silent', async () => {
    const { ask } = await setUp({ silenceMs: 500 });
    expect(last(await ask('hang'))).toMatchObject({ role: 'error', text: TEXT.timeout });
  });
  it('stops at once, with everything Claude started', async () => {
    const { assistant, log } = await setUp();
    await assistant.send('hang');
    await until(() => assistant.state.messages[1]?.text === 'Thinking about it', 'the first words');
    await expect(assistant.send('more')).rejects.toThrow(TEXT.busy);
    assistant.stop();
    await until(() => !assistant.state.busy, 'the stop');
    expect(assistant.state.messages.slice(1)).toMatchObject([{ role: 'assistant', text: 'Thinking about it' }, { role: 'notice', text: TEXT.stopped }]);
    const { pids } = log().find((l) => l.pids);
    await until(() => pids.every((pid: number) => !alive(pid)), 'the processes to end');
  });
  it.each(['stop', 'clear', 'dispose'] as const)('starts nothing after %s, even while Claude is still quitting', async (ending) => {
    const { service, control } = await startService();
    control.add('One', []);
    let sayYes = () => {};
    control.approve = () => new Promise((resolve) => (sayYes = resolve));
    const { assistant, log } = await setUp({ lend: () => service.lend() });
    await assistant.send('stubborn');
    await until(() => control.asking === 1, 'the question');
    assistant[ending]();
    expect(control.asking).toBe(0);
    sayYes();
    const { pids } = log().find((l) => l.pids);
    expect(alive(pids[0])).toBe(true);
    await until(() => !alive(pids[0]), 'the process to end');
    expect(control.log).toEqual([]);
    // Its key is gone, the other clients keep theirs.
    expect(log().at(-1)).toEqual({ late: 401 });
    expect((await call(await connectHttp(service.endpoint!), 'get_status')).isError).toBe(false);
  });
  it('can be cleared before Claude has started', async () => {
    const { assistant } = await setUp();
    const sent = assistant.send('hello');
    assistant.clear();
    await sent;
    expect(assistant.state).toMatchObject({ busy: false, messages: [] });
  });
  it('can be cleared in the middle of an answer', async () => {
    const { assistant, ask } = await setUp();
    await assistant.send('hang');
    await until(() => !!assistant.state.messages[1]?.text, 'the first words');
    assistant.clear();
    expect(assistant.state).toMatchObject({ busy: false, messages: [] });
    expect(await ask('hello')).toHaveLength(2);
  });

  it('refuses what cannot work', async () => {
    const { assistant, turnOff } = await setUp();
    expect(assistant.state.claudeCode).toBe('checking');
    await assistant.detect();
    expect(assistant.state.claudeCode).toBe('found');
    expect(assistant.command()).toMatchObject({ viaShell: false });
    await expect(assistant.send('  ')).rejects.toThrow(TEXT.empty);
    await expect(assistant.send('x'.repeat(30_000))).rejects.toThrow(TEXT.tooLong);
    turnOff();
    await expect(assistant.send('hi')).rejects.toThrow(TEXT.off);
    expect(assistant.state.messages).toEqual([]);
  });
  it('says so when Claude Code is not installed', async () => {
    const home = await tempDir();
    const machine = { platform: 'win32' as const, home, env: { PATH: '' } };
    const assistant = createAssistant({ lend: () => access, dataDir: home, machine });
    onTestFinished(() => assistant.dispose());
    await expect(assistant.send('hi')).rejects.toThrow(TEXT.missing);
    expect(assistant.state).toMatchObject({ claudeCode: 'missing', busy: false, messages: [] });
    expect(() => assistant.command()).toThrow(TEXT.missing);
  });
  it('removes files a crash left behind', async () => {
    const home = await tempDir();
    mkdirSync(join(home, 'assistant'));
    copyFileSync(import.meta.filename, join(home, 'assistant', 'mcp-old.json'));
    createAssistant({ lend: () => null, dataDir: home }).dispose();
    expect(existsSync(join(home, 'assistant'))).toBe(false);
  });
});

describe('finding and starting Claude Code', () => {
  it('looks in the usual Windows places and never opens Claude Desktop', () => {
    const list = candidates({
      platform: 'win32', home: 'C:\\Users\\Kim',
      env: {
        Path: 'C:\\Windows;"C:\\Tools\\";C:\\Users\\Kim\\AppData\\Local\\Microsoft\\WindowsApps;C:\\Users\\Kim\\AppData\\Local\\AnthropicClaude',
        APPDATA: 'C:\\Users\\Kim\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\Kim\\AppData\\Local',
      },
    });
    expect(list).toEqual([
      'C:\\Users\\Kim\\.local\\bin\\claude.exe', 'C:\\Windows\\claude.exe', 'C:\\Windows\\claude.cmd', 'C:\\Tools\\claude.exe', 'C:\\Tools\\claude.cmd',
      'C:\\Users\\Kim\\AppData\\Roaming\\npm\\claude.cmd', 'C:\\Users\\Kim\\AppData\\Local\\Microsoft\\WinGet\\Links\\claude.exe',
    ]);
  });
  it('never looks in the current folder', () => {
    const list = candidates({ platform: 'win32', home: 'C:\\Users\\Kim', env: { Path: '.;tools;\\tools;C:tools;%APPDATA%\\npm;..;D:/Tools;\\\\server\\tools', APPDATA: 'Roaming' } });
    expect(list).toEqual([
      'C:\\Users\\Kim\\.local\\bin\\claude.exe', 'D:/Tools\\claude.exe', 'D:/Tools\\claude.cmd', '\\\\server\\tools\\claude.exe', '\\\\server\\tools\\claude.cmd',
    ]);
    expect(candidates({ platform: 'linux', home: '/home/kim', env: { PATH: '.::bin:/usr/bin' } }).every((f) => f.startsWith('/'))).toBe(true);
  });
  it('finds Windows programs by their full path', () => {
    expect(systemProgram('taskkill.exe', { SystemRoot: 'D:\\WINDOWS\\' })).toBe('D:\\WINDOWS\\System32\\taskkill.exe');
    for (const SystemRoot of [undefined, '', '.', 'Windows', '\\Windows']) expect(systemProgram('cmd.exe', { SystemRoot })).toBe('C:\\Windows\\System32\\cmd.exe');
  });
  it('skips files that are not programs', async () => {
    const home = await tempDir();
    mkdirSync(join(home, '.local', 'bin', 'claude'), { recursive: true });
    expect(await findClaude({ platform: 'linux', home, env: { PATH: '' } })).toSatisfy((c: { file: string } | null) => !c || !c.file.startsWith(home));
  });
  it('quotes the command line for cmd.exe', () => {
    expect(commandLine('C:\\Users\\Tom & Jo\\claude.cmd', ['--tools', '', '--header', 'Authorization: Bearer x']))
      .toBe('""C:\\Users\\Tom & Jo\\claude.cmd" "--tools" "" "--header" "Authorization: Bearer x""');
    for (const bad of ['a"b', '%PATH%', 'a\nb']) expect(() => commandLine('claude.cmd', [bad])).toThrow();
  });
  it('drops session markers and keeps the sign-in', () => {
    const env = claudeEnv({
      CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SSE_PORT: '1', CLAUDE_CONFIG_DIR: '/c', CLAUDE_CODE_OAUTH_TOKEN: 't',
      CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_GIT_BASH_PATH: 'b', PATH: 'p', NO_PROXY: 'corp',
    });
    expect(Object.keys(env).sort()).toEqual([
      'CLAUDE_CODE_DISABLE_CLAUDE_MDS', 'CLAUDE_CODE_GIT_BASH_PATH', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CONFIG_DIR', 'NO_PROXY', 'NoDefaultCurrentDirectoryInExePath', 'PATH', 'no_proxy',
    ]);
    expect(env.NO_PROXY).toBe('corp,127.0.0.1,localhost');
  });
});

describe('wording', () => {
  it.each([
    ['authentication_failed', 'Not logged in · Please run /login', TEXT.signIn],
    ['unknown', 'Failed to authenticate. API Error: 401 {"type":"error"}', TEXT.signIn],
    ['', 'OAuth token has expired', TEXT.signIn],
    ['billing_error', 'Credit balance is too low', TEXT.credit],
    ['server_error', 'API Error: 529 Overloaded', TEXT.overloaded],
    ['rate_limit', "You've hit your session limit · resets 3pm (Europe/London)", 'You have reached your Claude usage limit. It resets 3pm (Europe/London).'],
    ['rate_limit', 'API Error: Request rejected (429)', 'You have reached your Claude usage limit. Try again later.'],
    ['', 'API Error: Connection error.', TEXT.offline],
    ['invalid_request', 'Prompt is too long', TEXT.full],
    ['', '', 'Claude Code stopped unexpectedly. Try again.'],
  ])('%s %s', (error, detail, expected) => expect(explainFailure(error, detail)).toBe(expected));
  it('describes tools', () => {
    expect(describeAction('mcp__frostkey__stop_macro', {}, true)).toBe('Stopped the macro');
    expect(describeAction('mcp__frostkey__toString', {}, true)).toBe('Used a tool');
  });
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    // A finished child that nobody has collected yet still has a process id.
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8'));
  } catch {
    return false;
  }
}
