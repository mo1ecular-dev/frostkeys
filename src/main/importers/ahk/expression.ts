import { LIMITS } from '../../../shared/schema';

/** A value worked out from the script text. null when it depends on something only a running script knows. */
export type Value = string | number | null;

export interface Lookup {
  value: Value;
  /** The variable is set in more than one place or at random, so this is only one of its values. */
  varies: boolean;
}

const MAX_TOKENS = 2000;
const MAX_DEPTH = 60;

type Token = { type: 'number'; value: number } | { type: 'string'; value: string } | { type: 'name'; value: string } | { type: 'op'; value: string; spaced: boolean };

/**
 * Works out constant expressions: literals, joined text, arithmetic and variables with a known value.
 * Nothing from the script is run. Anything else gives null.
 * `assume` is the answer used for "a ? b : c" when the condition is not known.
 */
export function evaluate(source: string, v2: boolean, lookup: (name: string) => Lookup, assume = true): Lookup {
  const tokens = tokenize(source, v2);
  const reader = new Reader(tokens ?? [], lookup, assume);
  let value: Value = null;
  try {
    if (tokens?.length) value = reader.all();
  } catch (e) {
    if (!(e instanceof Unreadable)) throw e;
  }
  return { value, varies: reader.varies };
}

class Unreadable extends Error {}

const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', s: ' ', a: '\u0007', f: '\f', v: '\v' };

/** Replaces backtick escapes such as `n. */
export function unescapeText(text: string): string {
  return text.replace(/`([\s\S])/g, (_, c: string) => ESCAPES[c] ?? c);
}

const OPERATORS = ['>>>', '!==', '===', '<=>', ':=', '==', '!=', '<>', '<=', '>=', '&&', '||', '??', '//', '**', '++', '--', '+=', '-=', '*=', '/=', '.=', '=>', '<<', '>>', '~='];

function tokenize(source: string, v2: boolean): Token[] | null {
  const out: Token[] = [];
  let i = 0;
  while (i < source.length) {
    if (out.length > MAX_TOKENS) return null;
    const c = source[i]!;
    if (/\s/.test(c)) { i++; continue; }
    if (c === '"' || (v2 && c === "'")) {
      const text = readString(source, i, v2);
      if (!text) return null;
      out.push({ type: 'string', value: text.value });
      i = text.end;
      continue;
    }
    const rest = source.slice(i, i + 64);
    const number = /^(0x[0-9a-f]+|\d+(\.\d+)?|\.\d+)(?!\w)/i.exec(rest);
    if (number) {
      out.push({ type: 'number', value: Number(number[1]) });
      i += number[0].length;
      continue;
    }
    // %name% in an expression is a variable whose own value names another. Treating it as plain is right for commands.
    const name = /^%?([\p{L}_#@$][\p{L}\p{N}_#@$.]*)%?/u.exec(rest);
    if (name) {
      out.push({ type: 'name', value: name[1]!.toLowerCase() });
      i += name[0].length;
      continue;
    }
    const op = OPERATORS.find((o) => rest.startsWith(o)) ?? c;
    out.push({ type: 'op', value: op, spaced: /\s/.test(source[i - 1] ?? ' ') });
    i += op.length;
  }
  return out;
}

function readString(source: string, start: number, v2: boolean): { value: string; end: number } | null {
  const quote = source[start]!;
  let value = '';
  for (let i = start + 1; i < source.length; i++) {
    const c = source[i]!;
    if (c === '`') {
      value += unescapeText(source.slice(i, i + 2));
      i++;
    } else if (c !== quote) value += c;
    else if (!v2 && source[i + 1] === quote) { value += quote; i++; }
    else return { value, end: i + 1 };
  }
  return null;
}

class Reader {
  varies = false;
  private at = 0;
  private depth = 0;
  constructor(private readonly tokens: readonly Token[], private readonly lookup: (name: string) => Lookup, private readonly assume: boolean) {}

  all(): Value {
    const value = this.expression();
    if (this.at < this.tokens.length) throw new Unreadable();
    return value;
  }

  private op(...values: string[]): string | null {
    const token = this.tokens[this.at];
    if (token?.type !== 'op' || !values.includes(token.value)) return null;
    this.at++;
    return token.value;
  }
  private word(...values: string[]): boolean {
    const token = this.tokens[this.at];
    if (token?.type !== 'name' || !values.includes(token.value)) return false;
    this.at++;
    return true;
  }

  private expression(): Value {
    if (++this.depth > MAX_DEPTH) throw new Unreadable();
    const condition = this.logic();
    let value = condition;
    if (this.op('?')) {
      const yes = this.expression();
      if (!this.op(':')) throw new Unreadable();
      const no = this.expression();
      if (condition === null) this.varies = true;
      value = (condition === null ? this.assume : truthy(condition)) ? yes : no;
    } else if (this.op(':=', '+=', '-=', '*=', '/=', '.=', '=>')) {
      this.expression();
      value = null;
    }
    this.depth--;
    return value;
  }

  private logic(): Value {
    let value = this.joined();
    for (;;) {
      if (!this.op('&&', '||', '??', '==', '===', '!=', '!==', '<>', '=', '<', '>', '<=', '>=', '~=', '&', '|', '^', '<<', '>>', '>>>') && !this.word('and', 'or', 'is', 'in', 'contains')) return value;
      this.joined();
      value = null;
    }
  }

  /** Text joined with a dot or simply written next to each other. */
  private joined(): Value {
    let value = this.sum();
    for (;;) {
      const next = this.tokens[this.at];
      const dot = next?.type === 'op' && next.value === '.' && next.spaced;
      const operand = next && (next.type === 'string' || next.type === 'number' || (next.type === 'name' && !['and', 'or', 'is', 'in', 'contains', 'not'].includes(next.value)) || (next.type === 'op' && next.value === '(' && next.spaced));
      if (!dot && !operand) return value;
      if (dot) this.at++;
      const right = this.sum();
      const text = `${value}${right}`;
      // A script can double a text over and over, so there has to be an end to it.
      value = value === null || right === null || text.length > LIMITS.text ? null : text;
    }
  }

  private sum(): Value {
    let value = this.product();
    for (let op = this.op('+', '-'); op; op = this.op('+', '-')) value = calculate(op, value, this.product());
    return value;
  }
  private product(): Value {
    let value = this.unary();
    for (let op = this.op('*', '/', '//', '**'); op; op = this.op('*', '/', '//', '**')) value = calculate(op, value, this.unary());
    return value;
  }

  private unary(): Value {
    if (++this.depth > MAX_DEPTH) throw new Unreadable();
    let value: Value;
    const op = this.op('-', '+', '!', '~', '&', '++', '--') ?? (this.word('not') ? '!' : null);
    if (op) {
      const operand = this.unary();
      const n = toNumber(operand);
      value = n === null ? null : op === '-' ? -n : op === '+' ? n : null;
    } else {
      value = this.primary();
      while (this.op('++', '--')) value = null;
    }
    this.depth--;
    return value;
  }

  private primary(): Value {
    const token = this.tokens[this.at++];
    if (!token) throw new Unreadable();
    if (token.type === 'number' || token.type === 'string') return token.value;
    if (token.type === 'op') {
      if (token.value !== '(') throw new Unreadable();
      const value = this.expression();
      if (!this.op(')')) throw new Unreadable();
      return value;
    }
    const next = this.tokens[this.at];
    if (next?.type === 'op' && next.value === '(' && !next.spaced) return this.call(token.value);
    const found = this.lookup(token.value);
    if (found.varies) this.varies = true;
    return found.value;
  }

  private call(name: string): Value {
    this.at++;
    const args: Value[] = [];
    while (!this.op(')')) {
      if (this.op(',')) continue;
      args.push(this.expression());
    }
    const [a, b] = args.map(toNumber);
    if (name === 'random' && a != null && b != null) {
      this.varies = true;
      return Math.round((a + b) / 2);
    }
    if (name === 'chr' && a != null && a > 0 && a <= 0x10ffff) return String.fromCodePoint(Math.trunc(a));
    return null;
  }
}

const truthy = (v: string | number): boolean => v !== '' && v !== 0 && v !== '0';

export function toNumber(v: Value | undefined): number | null {
  if (v === null || v === undefined || (typeof v === 'string' && !v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function calculate(op: string, left: Value, right: Value): Value {
  const a = toNumber(left);
  const b = toNumber(right);
  if (a === null || b === null) return null;
  const result = op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : op === '**' ? a ** b : op === '/' ? a / b : Math.floor(a / b);
  return Number.isFinite(result) ? result : null;
}

/** Index of the bracket that closes the one at `open`, or -1. */
export function closingParen(text: string, open: number): number {
  let depth = 0;
  let quote = '';
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (c === '`') i++;
    else if (quote) quote = c === quote ? '' : quote;
    else if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return -1;
}

/** Splits at commas that are not inside brackets or quotes. */
export function splitArguments(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '`') i++;
    else if (quote) quote = c === quote ? '' : quote;
    else if (c === '"' || c === "'") quote = c;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ',' && depth <= 0) {
      out.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(text.slice(start).trim());
  return out;
}
