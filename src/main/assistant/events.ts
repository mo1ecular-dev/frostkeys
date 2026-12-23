import { StringDecoder } from 'node:string_decoder';

/** The parts of Claude Code's stream-json output that the chat needs. */
export type ClaudeEvent =
  | { kind: 'session'; id: string; connected: boolean }
  | { kind: 'text'; text: string }
  /** A new piece of the answer starts, for example after a tool was used. */
  | { kind: 'break' }
  | { kind: 'tool'; id: string; name: string; input: Record<string, unknown> }
  | { kind: 'tool-result'; id: string; ok: boolean }
  | { kind: 'retry'; attempt: number; error: string; offline: boolean }
  | { kind: 'limit'; resetsAt: number | null }
  | { kind: 'failure'; error: string; text: string }
  | { kind: 'done'; ok: boolean; text: string };

type Json = Record<string, unknown>;
const object = (v: unknown): Json => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(object) : []);
const string = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Turns raw output into events. Lines that are not understood are skipped, so newer versions keep working. */
export function createEventReader(serverName: string, emit: (event: ClaudeEvent) => void) {
  const decoder = new StringDecoder('utf8');
  let rest = '';
  /** Messages whose text already arrived piece by piece. */
  const streamed = new Set<string>();
  let current = '';

  function read(line: string): void {
    let event: Json;
    try {
      event = object(JSON.parse(line));
    } catch {
      return;
    }
    switch (event.type) {
      case 'system':
        if (event.subtype === 'init') {
          const server = list(event.mcp_servers).find((s) => s.name === serverName);
          emit({ kind: 'session', id: string(event.session_id), connected: !!server && server.status !== 'failed' });
        } else if (event.subtype === 'api_retry') {
          emit({ kind: 'retry', attempt: Number(event.attempt) || 0, error: string(event.error), offline: event.error_status == null });
        }
        return;
      case 'stream_event':
        partial(object(event.event));
        return;
      case 'assistant':
        message(event);
        return;
      case 'user':
        for (const c of list(object(event.message).content)) {
          if (c.type === 'tool_result') emit({ kind: 'tool-result', id: string(c.tool_use_id), ok: c.is_error !== true });
        }
        return;
      case 'rate_limit_event': {
        const info = object(event.rate_limit_info);
        if (info.status === 'rejected') emit({ kind: 'limit', resetsAt: typeof info.resetsAt === 'number' ? info.resetsAt * 1000 : null });
        return;
      }
      case 'result':
        emit({
          kind: 'done',
          ok: event.is_error !== true && event.subtype === 'success',
          text: string(event.result) || (Array.isArray(event.errors) ? event.errors.map(string).join(' ') : ''),
        });
    }
  }

  function partial(event: Json): void {
    if (event.type === 'message_start') current = string(object(event.message).id);
    else if (event.type === 'content_block_start' && object(event.content_block).type === 'text') emit({ kind: 'break' });
    else if (event.type === 'content_block_delta') {
      const delta = object(event.delta);
      if (delta.type !== 'text_delta') return;
      streamed.add(current);
      emit({ kind: 'text', text: string(delta.text) });
    }
  }

  function message(event: Json): void {
    const { id, content } = object(event.message);
    const text = list(content).filter((c) => c.type === 'text').map((c) => string(c.text)).join('\n\n');
    if (typeof event.error === 'string') {
      emit({ kind: 'failure', error: event.error, text });
      return;
    }
    if (text && !streamed.has(string(id))) {
      emit({ kind: 'break' });
      emit({ kind: 'text', text });
    }
    for (const c of list(content)) if (c.type === 'tool_use') emit({ kind: 'tool', id: string(c.id), name: string(c.name), input: object(c.input) });
  }

  return {
    push(chunk: Buffer): void {
      const lines = (rest + decoder.write(chunk)).split('\n');
      rest = lines.pop()!;
      lines.forEach(read);
    },
    end(): void {
      read(rest + decoder.end());
      rest = '';
    },
  };
}
