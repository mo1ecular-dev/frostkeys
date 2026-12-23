import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { AssistantState, ChatMessage } from '../../shared/types';
import { writePrivateFile } from '../mcp/private-file';
import type { Access } from '../mcp/server';
import { claudeEnv, findClaude, killTree, runClaude, thisMachine, type ClaudeCommand, type Machine } from './command';
import { createEventReader, type ClaudeEvent } from './events';
import { describeAction, explainFailure, PROMPT, TEXT } from './wording';

const SERVER = 'frostkey';
const MAX_MESSAGE = 20_000;
const REFRESH_MS = 40;

export interface Assistant {
  readonly state: AssistantState;
  detect(): Promise<void>;
  /** Resolves once Claude has the message. The answer, and anything that goes wrong later, shows up in state. */
  send(text: string): Promise<void>;
  stop(): void;
  clear(): void;
  /** The installed Claude Code. Throws a readable Error when there is none. */
  command(): ClaudeCommand;
  onChange(listener: () => void): () => void;
  dispose(): void;
}

interface Turn {
  access: Access;
  child: ChildProcess | null;
  replyId: string;
  tools: Map<string, { name: string; input: Record<string, unknown> }>;
  /** Text of the reply so far ends a paragraph, so the next piece starts a new one. */
  needsBreak: boolean;
  /** Why the turn ended early. The first reason wins. */
  problem: string | null;
  done: boolean;
  resetsAt: number | null;
  resumed: boolean;
}

export function createAssistant(deps: {
  /** Asked for every turn. null while the connection is off. */
  lend(): Access | null;
  dataDir: string;
  machine?: Machine;
  /** Gives up when Claude is silent for this long. Longer than the time a person gets to approve a run. */
  silenceMs?: number;
}): Assistant {
  const { lend, silenceMs = 180_000, machine = thisMachine() } = deps;
  const dir = join(deps.dataDir, 'assistant');
  const listeners = new Set<() => void>();
  let state: AssistantState = { claudeCode: 'checking', busy: false, messages: [] };
  let claude: ClaudeCommand | null = null;
  let sessionId: string | null = null;
  let turn: Turn | null = null;
  let refresh: NodeJS.Timeout | null = null;
  try {
    // A crash may have left a file with the token behind.
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // In use. The files are only readable by this person anyway.
  }

  // Tokens arrive many times a second. Listeners hear about them in small batches.
  function set(patch: Partial<AssistantState>): void {
    state = { ...state, ...patch };
    refresh ??= setTimeout(() => {
      refresh = null;
      for (const l of listeners) l();
    }, REFRESH_MS);
  }
  const message = (role: ChatMessage['role'], text: string, streaming = false): ChatMessage => ({ id: randomUUID(), role, text, actions: [], streaming });
  const change = (id: string, edit: (m: ChatMessage) => ChatMessage): void => set({ messages: state.messages.map((m) => (m.id === id ? edit(m) : m)) });

  async function detect(): Promise<void> {
    claude = await findClaude(machine);
    set({ claudeCode: claude ? 'found' : 'missing' });
  }
  function command(): ClaudeCommand {
    if (!claude) throw new Error(TEXT.missing);
    return claude;
  }

  async function send(input: string): Promise<void> {
    const text = input.trim();
    if (!text) throw new Error(TEXT.empty);
    if (text.length > MAX_MESSAGE) throw new Error(TEXT.tooLong);
    if (turn) throw new Error(TEXT.busy);
    const access = lend();
    if (!access) throw new Error(TEXT.off);
    const mine: Turn = { access, child: null, replyId: '', tools: new Map(), needsBreak: false, problem: null, done: false, resetsAt: null, resumed: !!sessionId };
    turn = mine;
    try {
      // Checked each time, because it may have been installed or moved since.
      await detect();
      command();
    } catch (e) {
      access.revoke();
      turn = null;
      throw e;
    }
    // The chat was cleared meanwhile.
    if (turn !== mine) return;
    const reply = message('assistant', '', true);
    mine.replyId = reply.id;
    set({ busy: true, messages: [...state.messages, message('user', text), reply] });
    void answer(mine, text);
  }

  async function answer(mine: Turn, text: string): Promise<void> {
    let crash = '';
    try {
      crash = await run(mine, text);
    } catch (e) {
      mine.problem ??= e instanceof Error ? e.message : TEXT.notStarted;
    }
    // Claude Code deletes old conversations. Start a new one without bothering the person.
    if (mine.resumed && !mine.done && !mine.problem && /no conversation found/i.test(crash) && turn === mine) {
      sessionId = null;
      mine.resumed = false;
      return answer(mine, text);
    }
    mine.access.revoke();
    if (turn !== mine) return;
    if (!mine.done) mine.problem ??= explainFailure('', crash, mine.resetsAt);
    turn = null;
    const messages = state.messages.flatMap((m) => {
      if (m.id !== mine.replyId) return [m];
      return m.text || m.actions.length ? [{ ...m, streaming: false }] : [];
    });
    set({ busy: false, messages: mine.problem ? [...messages, message(mine.problem === TEXT.stopped ? 'notice' : 'error', mine.problem)] : messages });
  }

  /** Runs Claude Code for one message. Resolves with what it said on its way out, for when it failed. */
  async function run(mine: Turn, text: string): Promise<string> {
    const work = join(dir, 'work');
    const config = join(dir, `mcp-${randomUUID()}.json`);
    await mkdir(work, { recursive: true });
    await writeFile(join(dir, 'prompt.md'), PROMPT);
    // The person's own hooks are for coding sessions and could block or slow down this chat.
    await writeFile(join(dir, 'settings.json'), JSON.stringify({ disableAllHooks: true }));
    const { url, token } = mine.access;
    await writePrivateFile(config, JSON.stringify({ mcpServers: { [SERVER]: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } }));
    if (mine.problem) {
      rmSync(config, { force: true });
      return '';
    }

    const args = [
      '--print', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--system-prompt-file', '../prompt.md', '--settings', '../settings.json',
      '--mcp-config', `../${basename(config)}`, '--strict-mcp-config',
      '--tools', '', '--allowedTools', `mcp__${SERVER}`, '--permission-mode', 'dontAsk', '--disable-slash-commands',
      ...(sessionId ? ['--resume', sessionId] : []),
    ];
    return new Promise((resolve) => {
      const child = runClaude(command(), args, { cwd: work, env: claudeEnv(machine.env) });
      mine.child = child;
      let problems = '';
      let silence: NodeJS.Timeout | undefined;
      const heard = () => {
        clearTimeout(silence);
        silence = setTimeout(() => abort(mine, TEXT.timeout), silenceMs);
      };
      const reader = createEventReader(SERVER, (event) => {
        if (event.kind === 'done' && !event.ok) problems += `${event.text}\n`;
        handle(mine, event);
      });
      const finish = () => {
        clearTimeout(silence);
        mine.child = null;
        rmSync(config, { force: true });
        resolve(problems);
      };
      heard();
      child.stdout!.on('data', (chunk: Buffer) => {
        heard();
        reader.push(chunk);
      });
      child.stderr!.on('data', (chunk: Buffer) => (problems = (problems + chunk.toString()).slice(-4000)));
      child.once('error', () => {
        mine.problem ??= TEXT.notStarted;
        finish();
      });
      child.once('close', () => {
        reader.end();
        finish();
      });
      // Claude Code may quit before it has read everything. Its own message says why.
      child.stdin!.on('error', () => {});
      // Claude Code would take a message that starts with a slash for one of its commands.
      child.stdin!.end(text.startsWith('/') ? ` ${text}` : text);
    });
  }

  function handle(mine: Turn, event: ClaudeEvent): void {
    if (turn !== mine || mine.problem) return;
    const { replyId } = mine;
    switch (event.kind) {
      case 'session':
        // Goes back in as an argument, so it has to be a plain id.
        if (/^[\w-]{1,64}$/.test(event.id)) sessionId = event.id;
        if (!event.connected) abort(mine, TEXT.noTools);
        return;
      case 'break':
        mine.needsBreak = true;
        return;
      case 'text': {
        const gap = mine.needsBreak;
        mine.needsBreak = false;
        change(replyId, (m) => ({ ...m, text: gap && m.text ? `${m.text.trimEnd()}\n\n${event.text}` : m.text + event.text }));
        return;
      }
      case 'tool':
        mine.tools.set(event.id, event);
        return;
      case 'tool-result': {
        const tool = mine.tools.get(event.id);
        if (!tool) return;
        const action = describeAction(tool.name, tool.input, event.ok);
        change(replyId, (m) => (m.actions.at(-1) === action ? m : { ...m, actions: [...m.actions, action] }));
        return;
      }
      case 'retry':
        // Claude Code keeps trying for minutes. These two will not fix themselves.
        if (event.error === 'authentication_failed' && event.attempt >= 2) abort(mine, TEXT.signIn);
        else if (event.offline && event.attempt >= 5) abort(mine, TEXT.offline);
        return;
      case 'limit':
        mine.resetsAt = event.resetsAt;
        return;
      case 'failure':
        abort(mine, explainFailure(event.error, event.text, mine.resetsAt));
        return;
      case 'done': {
        if (!event.ok) return;
        mine.done = true;
        change(replyId, (m) => ({ ...m, streaming: false, text: m.text || (m.actions.length ? '' : event.text) }));
        // Normally it quits by itself right away.
        const { child } = mine;
        if (child) setTimeout(() => killTree(child), 3000).unref();
      }
    }
  }

  function abort(mine: Turn, problem: string): void {
    mine.problem ??= problem;
    // The process takes a moment to end. Nothing it asked for may start in the meantime.
    mine.access.revoke();
    if (mine.child) killTree(mine.child);
  }

  return {
    get state() { return state; },
    detect,
    send,
    command,
    stop() {
      if (turn && !turn.done) abort(turn, TEXT.stopped);
    },
    clear() {
      if (turn) abort(turn, TEXT.stopped);
      // Whatever the old process still says is ignored from here on.
      turn = null;
      sessionId = null;
      set({ busy: false, messages: [] });
    },
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    dispose() {
      if (turn) abort(turn, TEXT.stopped);
      turn = null;
      if (refresh) clearTimeout(refresh);
      listeners.clear();
    },
  };
}
