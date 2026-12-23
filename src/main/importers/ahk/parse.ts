import { closingParen } from './expression';
import { splitHotkey, splitHotstring } from './hotkeys';
import type { Line } from './lines';
import { ImportStop } from './stop';

export type Node =
  | { kind: 'command'; line: number; text: string }
  | { kind: 'block'; line: number; body: Node[] }
  | { kind: 'if'; line: number; condition: string; then: Node[]; otherwise: Node[] }
  | { kind: 'loop'; line: number; head: string; body: Node[]; until: string | null }
  | { kind: 'while'; line: number; condition: string; body: Node[] }
  | { kind: 'unsupported'; line: number; what: string }
  | { kind: 'label'; line: number; name: string }
  | { kind: 'function'; line: number; name: string; params: string[]; body: Node[] }
  /** body is null when the statements that follow belong to it, as in version 1. */
  | { kind: 'hotkey'; line: number; keys: string; body: Node[] | null }
  | { kind: 'hotstring'; line: number; options: string; trigger: string; text: string; body: Node[] | null };

type Token =
  | { type: '{' | '}'; line: number }
  | { type: 'text'; line: number; text: string; inline?: boolean }
  | { type: 'hotkey'; line: number; keys: string }
  | { type: 'hotstring'; line: number; options: string; trigger: string; text: string };

const MAX_NESTING = 250;
const BLOCK_WORDS = new Set(['if', 'loop', 'while', 'for', 'catch', 'switch', 'class', 'ifwinactive', 'ifwinexist', 'ifwinnotactive', 'ifwinnotexist', 'ifequal', 'ifnotequal', 'ifgreater', 'ifless', 'ifgreaterorequal', 'iflessorequal', 'ifinstring', 'ifnotinstring', 'ifexist', 'ifnotexist', 'ifmsgbox']);
const PREFIX_WORDS = new Set(['else', 'try', 'finally']);

export function parseScript(lines: readonly Line[], v2: boolean): Node[] {
  return new Parser(lines.flatMap(tokens), v2).top();
}

function tokens({ no: line, text: source }: Line): Token[] {
  const out: Token[] = [];
  let text = source;
  let opened = 0;
  let inline = false;
  while (text) {
    if (text[0] === '{' || text[0] === '}') {
      out.push({ type: text[0], line });
      opened += text[0] === '{' ? 1 : -1;
      text = text.slice(1).trimStart();
      inline = false;
      continue;
    }
    const hotstring = splitHotstring(text);
    if (hotstring) {
      const { options, trigger, rest } = hotstring;
      out.push({ type: 'hotstring', line, options, trigger, text: rest === '{' ? '' : rest });
      text = rest === '{' ? rest : '';
      continue;
    }
    const hotkey = splitHotkey(text);
    if (hotkey) {
      out.push({ type: 'hotkey', line, keys: hotkey.keys });
      text = hotkey.rest;
      inline = true;
      continue;
    }
    const word = firstWord(text);
    if (PREFIX_WORDS.has(word)) {
      out.push({ type: 'text', line, text: word });
      text = text.slice(word.length).replace(/^[\s,]+/, '');
      continue;
    }
    const brace = BLOCK_WORDS.has(word) || /^[\w.]+\(/.test(text) ? blockBrace(text) : -1;
    if (brace > 0) {
      out.push({ type: 'text', line, text: text.slice(0, brace).trimEnd(), inline });
      text = text.slice(brace);
      continue;
    }
    // "{ Click }" on one line: the last braces close the block, unless they belong to the statement.
    let spare = opened > 0 && text.endsWith('}') ? -braceBalance(text) : 0;
    let closers = 0;
    while (opened > 0 && spare > 0 && text.endsWith('}')) {
      text = text.slice(0, -1).trimEnd();
      opened--;
      spare--;
      closers++;
    }
    if (text) out.push({ type: 'text', line, text, inline });
    for (; closers > 0; closers--) out.push({ type: '}', line });
    break;
  }
  return out;
}

const firstWord = (text: string): string => /^[a-z]+(?!\w)/i.exec(text)?.[0].toLowerCase() ?? '';

/** Where the block of a statement such as "Loop 5 {" starts, or -1. */
function blockBrace(text: string): number {
  if (text.endsWith('{')) return text.length - 1;
  let depth = 0;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '`') i++;
    else if (quote) quote = c === quote ? '' : quote;
    else if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === '{' && depth <= 0 && (text[i - 1] === ' ' || text[i - 1] === ')')) return i;
  }
  return -1;
}

function braceBalance(text: string): number {
  let balance = 0;
  for (const c of text) balance += c === '{' ? 1 : c === '}' ? -1 : 0;
  return balance;
}

class Parser {
  private at = 0;
  constructor(private readonly tokens: readonly Token[], private readonly v2: boolean) {}

  top(): Node[] {
    const out: Node[] = [];
    while (this.at < this.tokens.length) {
      const token = this.tokens[this.at]!;
      if (token.type === '}') this.at++;
      else if (token.type === 'hotkey' || token.type === 'hotstring') out.push(this.trigger(token));
      else out.push(this.statement(0));
    }
    return out;
  }

  private trigger(token: Extract<Token, { type: 'hotkey' | 'hotstring' }>): Node {
    this.at++;
    const next = this.tokens[this.at];
    let body: Node[] | null = null;
    if (next?.type === 'text' && next.inline) body = [this.statement(1)];
    else if (next?.type === '{' && this.v2) body = this.body(1);
    const { line } = token;
    return token.type === 'hotkey'
      ? { kind: 'hotkey', line, keys: token.keys, body }
      : { kind: 'hotstring', line, options: token.options, trigger: token.trigger, text: token.text, body };
  }

  /** The block or single statement that belongs to a loop, condition or function. */
  private body(depth: number): Node[] {
    const token = this.tokens[this.at];
    if (token?.type === 'text') return [this.statement(depth)];
    if (token?.type !== '{') return [];
    this.at++;
    const out: Node[] = [];
    while (this.at < this.tokens.length) {
      const inner = this.tokens[this.at]!;
      if (inner.type === '}') {
        this.at++;
        break;
      }
      // A hotkey cannot be inside a block, so a closing brace is missing.
      if (inner.type === 'hotkey' || inner.type === 'hotstring') break;
      out.push(this.statement(depth));
    }
    return out;
  }

  private takeWord(...words: string[]): Extract<Token, { type: 'text' }> | null {
    const token = this.tokens[this.at];
    if (token?.type !== 'text' || !words.includes(firstWord(token.text))) return null;
    this.at++;
    return token;
  }

  /** "Name(params) {" or "Name(params) => expression". A call looks the same without what follows. */
  private definition(text: string, line: number, depth: number): Node | null {
    const start = /^(?:static\s+)?(\w+)\(/i.exec(text);
    const end = start ? closingParen(text, start[0].length - 1) : -1;
    if (!start || end < 0) return null;
    const rest = text.slice(end + 1).trim();
    const params = text.slice(start[0].length, end).split(',')
      .map((p) => /(\w+)/.exec(p.replace(/^\s*ByRef\s/i, ''))?.[1]?.toLowerCase() ?? '').filter(Boolean);
    const name = start[1]!;
    if (!rest && this.tokens[this.at]?.type === '{') return { kind: 'function', line, name, params, body: this.body(depth + 1) };
    if (!rest.startsWith('=>')) return null;
    return { kind: 'function', line, name, params, body: [{ kind: 'command', line, text: rest.slice(2).trim() }] };
  }

  private statement(depth: number): Node {
    if (depth > MAX_NESTING) throw new ImportStop('The script has too many blocks inside each other.');
    const token = this.tokens[this.at]!;
    const { line } = token;
    if (token.type !== 'text') return { kind: 'block', line, body: this.body(depth + 1) };
    this.at++;
    const { text } = token;
    const word = firstWord(text);
    const head = text.slice(word.length).replace(/^[\s,]+/, '');
    if (word === 'loop') {
      const body = this.body(depth + 1);
      const until = this.takeWord('until');
      return { kind: 'loop', line, head, body, until: until && until.text };
    }
    if (word === 'while') return { kind: 'while', line, condition: head, body: this.body(depth + 1) };
    if (word === 'for' || word === 'switch' || word === 'class') {
      this.body(depth + 1);
      return { kind: 'unsupported', line, what: word };
    }
    if (BLOCK_WORDS.has(word) && word !== 'catch') {
      const then = this.body(depth + 1);
      const otherwise = this.takeWord('else') ? this.body(depth + 1) : [];
      return { kind: 'if', line, condition: head, then, otherwise };
    }
    if (word === 'try') {
      const body = this.body(depth + 1);
      while (this.takeWord('catch', 'else')) this.body(depth + 1);
      if (this.takeWord('finally')) body.push(...this.body(depth + 1));
      return { kind: 'block', line, body };
    }
    if (word === 'else' || word === 'catch' || word === 'finally') {
      this.body(depth + 1);
      return { kind: 'unsupported', line, what: word };
    }
    const definition = this.definition(text, line, depth);
    if (definition) return definition;
    if (/^[^\s,(){}"'%`]+:$/.test(text)) return { kind: 'label', line, name: text.slice(0, -1).toLowerCase() };
    return { kind: 'command', line, text };
  }
}
