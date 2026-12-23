import { evaluate, type Lookup, type Value } from './expression';
import type { Node } from './parse';

/** Commands whose arguments never receive a result. Any other command may change the variables it names. */
const READ_ONLY = /^(send\w*|controlsend\w*|sleep|click|mousemove|mouseclick\w*|loop|settimer|gosub|goto|return|run\w*|msgbox|tooltip|traytip|setkeydelay|setmousedelay|setdefaultmousespeed|coordmode|sendmode|soundbeep|soundplay|keywait|win(activate|close|wait)\w*)$/i;
const ASSIGNMENT = /(?<![\w%])([\p{L}_]\w*)\s*(?::=|[-+*/.|&^]=|\+\+|--)/gu;
const PREFIX_STEP = /(?:\+\+|--)\s*([\p{L}_]\w*)/gu;

const BUILT_IN = new Map<string, Value>([['a_space', ' '], ['a_tab', '\t'], ['true', 1], ['false', 0], ['a_index', null]]);
const UNKNOWN: Lookup = { value: null, varies: false };

/** The variables of a script: the first plain value each one gets, and whether it changes later. */
export class Variables {
  private readonly first = new Map<string, Lookup>();
  private readonly sites = new Map<string, number>();

  constructor(nodes: readonly Node[], private readonly v2: boolean) {
    this.scan(nodes);
  }

  readonly lookup = (name: string): Lookup => {
    const builtIn = BUILT_IN.get(name);
    if (builtIn !== undefined) return { value: builtIn, varies: false };
    const found = this.first.get(name);
    return found ? { value: found.value, varies: found.varies || this.varies(name) } : UNKNOWN;
  };
  /** Set in more than one place. */
  varies(name: string): boolean {
    return (this.sites.get(name) ?? 0) > 1;
  }

  private changed(name: string): void {
    const key = name.toLowerCase();
    this.sites.set(key, (this.sites.get(key) ?? 0) + 1);
  }
  private start(name: string, value: Lookup): void {
    const key = name.toLowerCase();
    if (value.value !== null && !this.first.has(key)) this.first.set(key, value);
  }

  private scan(nodes: readonly Node[]): void {
    for (const node of nodes) {
      switch (node.kind) {
        case 'command': this.command(node.text); break;
        case 'block': case 'function': this.scan(node.body); break;
        case 'hotkey': case 'hotstring': if (node.body) this.scan(node.body); break;
        case 'if':
          this.assignments(node.condition);
          this.scan(node.then);
          this.scan(node.otherwise);
          break;
        case 'loop': case 'while':
          this.assignments(node.kind === 'while' ? node.condition : node.head);
          this.scan(node.body);
          break;
        case 'label': case 'unsupported': break;
      }
    }
  }

  private assignments(text: string): void {
    for (const match of text.matchAll(ASSIGNMENT)) this.changed(match[1]!);
    for (const match of text.matchAll(PREFIX_STEP)) this.changed(match[1]!);
    if (this.v2) for (const match of text.matchAll(/&([\p{L}_]\w*)/gu)) this.changed(match[1]!);
  }

  private command(source: string): void {
    const text = source.replace(/^(static|global|local)\s+/i, '');
    this.assignments(text);
    const set = /^([\p{L}_]\w*)\s*:=/u.exec(text);
    if (set) return this.start(set[1]!, evaluate(text.slice(set[0].length), this.v2, this.lookup));
    if (this.v2) return;
    const legacy = /^(\w+)\s*=/.exec(text);
    if (legacy) {
      this.changed(legacy[1]!);
      const value = text.slice(legacy[0].length).trim();
      return this.start(legacy[1]!, { value: value.includes('%') ? null : value, varies: false });
    }
    const command = /^(\w+)[\s,]/.exec(text)?.[1];
    if (!command || READ_ONLY.test(command)) return;
    if (/^gui$/i.test(command)) for (const match of text.matchAll(/(?<!\w)v([\p{L}_]\w*)/gu)) this.changed(match[1]!);
    for (const part of text.slice(command.length).split(',')) if (/^\w+$/.test(part.trim())) this.changed(part.trim());
  }
}
