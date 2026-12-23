import type { ToolName } from '../mcp/definitions';

export const PROMPT = `You are the assistant inside Frostkey, a desktop app that records, edits and plays keyboard and mouse macros. You are talking to the person who uses it, in a small chat panel next to their macros. They may not be technical.

Use the frostkey tools to look at, create, change and run their macros and to open their apps. You have no other tools, and you cannot see the screen.

- When the request is clear, do it right away and then say what you made in one or two short sentences, including the hotkey if it has one.
- Ask one short question only when you cannot make a sensible choice yourself, such as where on the screen to click. They can also pick the place in the step editor or record it.
- Never run a macro or open an app unless they ask, because it presses real keys on their computer.
- The chat shows plain text only, so do not use formatting marks such as ** or #. Leave out JSON, ids and key codes: say "Space" or "E", not "KeyE".
- If a tool fails, say what went wrong and what they can do about it.`;

/** What the chat shows for a finished tool call: when it worked, and when it did not. */
const ACTIONS: Record<ToolName, [done: string, failed: string]> = {
  get_status: ['Checked Frostkey', 'Could not check Frostkey'],
  list_macros: ['Looked at your macros', 'Could not look at your macros'],
  get_macro: ['Read a macro', 'Could not read a macro'],
  create_macro: ['Created a macro', 'Could not create a macro'],
  update_macro: ['Changed a macro', 'Could not change a macro'],
  edit_steps: ['Edited a macro', 'Could not edit a macro'],
  delete_macro: ['Deleted a macro', 'Could not delete a macro'],
  run_macro: ['Started a macro', 'Could not start a macro'],
  stop_macro: ['Stopped the macro', 'Could not stop the macro'],
  list_apps: ['Looked at your apps', 'Could not look at your apps'],
  launch_app: ['Opened an app', 'Could not open an app'],
  list_keys: ['Looked up key names', 'Could not look up key names'],
};

export function describeAction(tool: string, input: Record<string, unknown>, ok: boolean): string {
  const name = tool.replace(/^mcp__[^_]+__/, '');
  if (!Object.hasOwn(ACTIONS, name)) return ok ? 'Used a tool' : 'A tool did not work';
  const text = ACTIONS[name as ToolName][ok ? 0 : 1];
  return name === 'create_macro' && ok && typeof input.name === 'string' ? `Created "${input.name.trim()}"` : text;
}

export const TEXT = {
  missing: 'Claude Code was not found on this computer. Install it from claude.com/claude-code, then try again.',
  off: 'The Claude connection is turned off. Turn it on in Settings first.',
  busy: 'Claude is still working on your last message.',
  empty: 'Write a message first.',
  tooLong: 'That message is too long. Try a shorter one.',
  stopped: 'Stopped.',
  timeout: 'Claude took too long to answer. Try again.',
  offline: 'Claude could not be reached. Check your internet connection, then try again.',
  notStarted: 'Claude Code could not be started. Try installing it again.',
  noTools: 'Claude could not connect to Frostkey. Turn the Claude connection off and on in Settings, then try again.',
  signIn: 'Claude Code is not signed in. Open a terminal, run "claude" and sign in, then try again.',
  outdated: 'Your Claude Code is too old for this. Open a terminal, run "claude update", then try again.',
  overloaded: 'Claude is very busy right now. Try again in a minute.',
  full: 'This chat has become too long for Claude. Clear it, then ask again.',
  credit: 'Your Claude account has run out of credit. Add credit or change your plan, then try again.',
};

/** The most helpful message for whatever Claude Code reported. */
export function explainFailure(error: string, detail: string, resetsAt: number | null = null): string {
  const about = `${error} ${detail}`;
  if (/unknown option/i.test(detail)) return TEXT.outdated;
  if (/authentication|oauth|not logged in|\/login|invalid api key|api error: 40[13]/i.test(about)) return TEXT.signIn;
  if (/billing|credit balance/i.test(about)) return TEXT.credit;
  if (/prompt is too long/i.test(about)) return TEXT.full;
  if (/overloaded|server_error|api error: 5\d\d/i.test(about)) return TEXT.overloaded;
  if (/rate_limit|\blimit\b.*\breset|hit your .*limit|limit reached/i.test(about)) {
    const reset = resetsAt ? clock(resetsAt) : /\bresets (?:at )?([^\n·|]{2,40})/i.exec(detail)?.[1]?.trim();
    return `You have reached your Claude usage limit.${reset ? ` It resets ${reset}.` : ' Try again later.'}`.replace(/\.\.$/, '.');
  }
  if (/connection error|fetch failed|enotfound|econnrefused|unable to connect/i.test(about)) return TEXT.offline;
  const line = detail.split('\n').map((l) => l.trim()).find(Boolean)?.slice(0, 200);
  return line ? `Claude Code stopped with a problem: ${line}` : 'Claude Code stopped unexpectedly. Try again.';
}

function clock(at: number): string {
  const time = new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const today = at - Date.now() < 20 * 3_600_000;
  return today ? `at ${time}` : `on ${new Date(at).toLocaleDateString([], { weekday: 'long' })} at ${time}`;
}
