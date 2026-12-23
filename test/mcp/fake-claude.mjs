#!/usr/bin/env node
// Stands in for the claude command. Prints what the real one prints, picked by the message it gets.
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, statSync } from 'node:fs';

const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const text = readFileSync(0, 'utf8');
const config = option('--mcp-config');
appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({
  args, text, cwd: process.cwd(), env: Object.keys(process.env), noProxy: process.env.NO_PROXY,
  config: JSON.parse(readFileSync(config, 'utf8')), configFile: config, configMode: statSync(config).mode & 0o777,
  prompt: readFileSync(option('--system-prompt-file'), 'utf8'), settings: JSON.parse(readFileSync(option('--settings'), 'utf8')),
})}\n`);

const session_id = '7db9257b-c799-488b-b499-e1dd53b54403';
const out = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const stream = (event) => out({ type: 'stream_event', event, session_id, parent_tool_use_id: null });
const init = (status = 'connected') => out({ type: 'system', subtype: 'init', session_id, tools: [], mcp_servers: [{ name: 'frostkey', status }], model: 'x' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (id, pieces) => {
  stream({ type: 'message_start', message: { id } });
  stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  for (const piece of pieces) stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } });
  out({ type: 'assistant', message: { id, content: [{ type: 'text', text: pieces.join('') }] }, session_id });
};
const tool = (id, name, input, failed = false) => {
  out({ type: 'assistant', message: { id: `msg_${id}`, content: [{ type: 'tool_use', id, name: `mcp__frostkey__${name}`, input }] }, session_id });
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'x', ...(failed && { is_error: true }) }] }, session_id });
};
const refuse = (error, message, status) => {
  out({ type: 'assistant', message: { id: 'synthetic', content: [{ type: 'text', text: message }] }, error, session_id });
  out({ type: 'result', subtype: 'success', is_error: true, api_error_status: status, result: message, session_id });
  process.exitCode = 1;
};

const resumed = args.includes('--resume');
if (resumed && text.includes('forgotten')) {
  console.error(`No conversation found with session ID: ${option('--resume')}`);
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [`No conversation found with session ID: ${option('--resume')}`] });
  process.exit(1);
}
if (text.includes('old version')) {
  console.error("error: unknown option '--tools'");
  process.exit(1);
}
if (text.includes('crash')) {
  init();
  say('msg_1', ['Half an ans']);
  console.error('Segmentation fault\n    at somewhere');
  process.exit(139);
}
init(text.includes('no tools') ? 'failed' : 'connected');
if (text.includes('no tools')) await sleep(20_000);
else if (text.includes('signed out')) refuse('authentication_failed', 'Not logged in · Please run /login', null);
else if (text.includes('limit')) {
  out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 3600 }, session_id });
  refuse('rate_limit', "You've hit your limit · resets 3pm (Europe/London)", 429);
} else if (text.includes('offline')) {
  for (let attempt = 1; attempt <= 10; attempt++) {
    out({ type: 'system', subtype: 'api_retry', attempt, max_retries: 10, error_status: null, error: 'unknown', session_id });
    await sleep(20);
  }
  await sleep(20_000);
} else if (text.includes('hang')) {
  // A child of its own, to prove that stopping takes the whole tree down.
  const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ pids: [process.pid, helper.pid] })}\n`);
  say('msg_1', ['Thinking about it']);
  await sleep(20_000);
} else if (text.includes('stubborn')) {
  // Asks to play a macro, and takes its time to quit.
  process.on('SIGTERM', () => {});
  appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ pids: [process.pid] })}\n`);
  const { url, headers } = JSON.parse(readFileSync(config, 'utf8')).mcpServers.frostkey;
  const post = (method, params, extra) => fetch(url, {
    method: 'POST', headers: { ...headers, accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...extra },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const hello = await post('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } });
  await hello.text();
  await post('tools/call', { name: 'run_macro', arguments: { macro: 'One' } }, { 'mcp-session-id': hello.headers.get('mcp-session-id') }).then((r) => r.text()).catch(() => {});
  const late = await post('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } });
  appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ late: late.status })}\n`);
  await sleep(20_000);
} else if (text.includes('plain result')) {
  out({ type: 'result', subtype: 'success', is_error: false, result: 'Only at the end.', session_id });
} else {
  out({ type: 'something_new', data: [1, 2] });
  process.stdout.write('not json at all\n\n');
  say('msg_1', ['Let me ', 'look.']);
  tool('toolu_1', 'list_macros', {});
  tool('toolu_2', 'create_macro', { name: 'Jumper', steps: [] });
  tool('toolu_3', 'run_macro', { macro: 'Jumper' }, true);
  // One character split over two writes, and two events in one write.
  const line = Buffer.from(`${JSON.stringify({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_2' } } })}\n${
    JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text' } } })}\n${
    JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Klar ❄️ für dich' } } })}\n`);
  const cut = line.indexOf(Buffer.from('❄')) + 1;
  process.stdout.write(line.subarray(0, cut));
  await sleep(60);
  process.stdout.write(line.subarray(cut));
  await sleep(60);
  out({ type: 'assistant', message: { id: 'msg_2', content: [{ type: 'text', text: 'Klar ❄️ für dich' }] }, session_id });
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Klar ❄️ für dich', session_id }));
}
