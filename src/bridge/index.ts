/**
 * Runs inside Claude Desktop and passes its tool calls on to the Frostkey app.
 * It starts and lists its tools even while the app is closed.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { version } from '../../package.json';
import { INSTRUCTIONS, toolList } from '../main/mcp/definitions';
import { createLink } from './link';

// Claude Desktop reads stdout as protocol messages, so nothing else may ever be written there.
console.log = console.info = console.debug = console.error;

const server = new Server(
  { name: 'frostkey', title: 'Frostkey', version },
  { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
);
// Passed on so Frostkey shows the real name of the client instead of this bridge.
const link = createLink(() => server.getClientVersion() ?? { name: 'claude-ai', version });

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: (await link.tools()) ?? toolList() }));
server.setRequestHandler(CallToolRequestSchema, ({ params }, { signal }) => link.call(params, signal));

let closing = false;
async function quit(): Promise<void> {
  if (closing) return;
  closing = true;
  await link.close();
  process.exit(0);
}
process.stdin.once('end', quit);
process.stdin.once('close', quit);
process.stdout.once('error', quit);
process.once('SIGTERM', quit);
process.once('SIGINT', quit);

void server.connect(new StdioServerTransport());
