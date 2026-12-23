import { hotkeyLabel, newId } from '../../../shared/macro';
import { LIMITS } from '../../../shared/schema';
import type { Hotkey, Step } from '../../../shared/types';
import type { RawDraft } from '../finish';
import { isKeyName } from '../keynames';
import type { Notes } from '../notes';
import { closingParen, evaluate, splitArguments, toNumber, unescapeText, type Lookup } from './expression';
import { readHotkey } from './hotkeys';
import { checked, clickSteps, moveDuration, moveStep, readClick, type MouseAction } from './mouse';
import type { Node } from './parse';
import { sendSteps, UNKNOWN_PART, type SendMode } from './send';
import { isEndless, onlyReleases, settle, turnedOff, type Draft } from './settle';
import { ImportStop, tooLarge } from './stop';
import { Variables } from './variables';

/** Long enough for games to notice, short enough to keep the pace of the script. */
const KEY_HOLD_MS = 20;
const CLICK_HOLD_MS = 10;
const CHAR_MS = 10;
/** Used when a pause depends on something unknown. No pause at all could flood the computer with input. */
const UNKNOWN_PAUSE_MS = 100;
const DEFAULT_TIMER_MS = 250;
const MAX_HOTKEYS = 200;
const MAX_HOTSTRINGS = 100;
const MAX_CALLS = 12;
/** Bounds the work on a script made to be slow. One unit is about one statement. */
const MAX_WORK = 150_000;
const MAX_TEXT = 200_000;

/** How a piece of script ended. */
type Flow = 'next' | 'break' | 'continue' | 'return' | 'exit';

interface Modes {
  /** SendEvent honours key delays and pointer speed, SendInput does not. */
  event: boolean;
  keyDelay: number | null;
  keyPress: number;
  mouseSpeed: number;
  screen: boolean;
}
interface Frame {
  vars: Map<string, Lookup>;
  modes: Modes;
  held: Set<string>;
  /** Functions and labels being followed right now. */
  calls: string[];
  /** Where each label passed so far begins, for loops made with Goto. */
  labels: Map<string, { out: Draft[]; at: number }>;
  stopped: { yes: boolean };
}
type Trigger = Extract<Node, { kind: 'hotkey' | 'hotstring' }>;
const isTrigger = (node: Node | undefined): node is Trigger => node?.kind === 'hotkey' || node?.kind === 'hotstring';

interface Params {
  /** Source text of a parameter, '' when left out. */
  raw(i: number): string;
  value(i: number): Lookup;
  number(i: number): number | null;
  word(i: number): string;
  /** The whole rest of the line, for commands that take one text. */
  whole: string | null;
  count: number;
}

const SILENT = new Set([
  'setbatchlines', 'setworkingdir', 'listlines', 'critical', 'settitlematchmode', 'setwindelay', 'setcontroldelay', 'detecthiddenwindows', 'detecthiddentext',
  'process', 'processsetpriority', 'menu', 'autotrim', 'stringcasesense', 'setstorecapslockmode', 'sendlevel', 'thread', 'persistent', 'installkeybdhook', 'installmousehook',
  'keyhistory', 'listvars', 'outputdebug', 'setformat', 'fileencoding',
]);
const STOPPERS = new Set(['pause', 'suspend', 'reload']);

const REASON = {
  value: 'This uses a value that changes while the script runs, so one fixed value was used.',
  skipped: 'Frostkey can\'t check conditions, so this "if" was skipped.',
  always: 'Frostkey can\'t check conditions, so the steps under this "if" always run.',
  otherwise: 'Frostkey can\'t check conditions, so the steps under "else" always run.',
  release: 'Frostkey can\'t check conditions. The steps under this "if" only let keys go, so they were added but turned off.',
  sides: 'Frostkey can\'t check conditions, so one side of this "if" always runs. The other side was added but turned off.',
  loop: "Frostkey can't check what ends this loop, so that condition was left out.",
} as const;

export function translateScript(top: readonly Node[], v2: boolean, baseName: string, notes: Notes): RawDraft[] {
  return new Translator(top, v2, baseName, notes).drafts();
}

class Translator {
  private readonly variables: Variables;
  private readonly functions = new Map<string, Extract<Node, { kind: 'function' }>>();
  private readonly labels = new Map<string, number>();
  private readonly found: { label: string; hotkey: Hotkey | null; steps: Step[]; endless: boolean }[] = [];
  private work = 0;
  private depends = false;
  private windowPositions = false;

  constructor(private readonly top: readonly Node[], private readonly v2: boolean, private readonly baseName: string, private readonly notes: Notes) {
    this.variables = new Variables(top, v2);
    top.forEach((node, i) => {
      if (node.kind === 'label' && !this.labels.has(node.name)) this.labels.set(node.name, i + 1);
    });
    this.findFunctions(top);
  }

  private findFunctions(nodes: readonly Node[]): void {
    for (const node of nodes) {
      if (node.kind === 'function') this.functions.set(node.name.toLowerCase(), node);
      if (node.kind === 'function' || node.kind === 'block') this.findFunctions(node.body);
      if ((node.kind === 'hotkey' || node.kind === 'hotstring') && node.body) this.findFunctions(node.body);
    }
  }

  drafts(): RawDraft[] {
    try {
      this.follow();
    } catch (e) {
      if (!(e instanceof ImportStop)) throw e;
      this.notes.add(e.message);
    }
    if (this.windowPositions) this.notes.add('The script measures mouse positions from the active window, but Frostkey uses the whole screen. Check the positions before you use the macro.');
    if (this.depends) this.notes.add('The script depends on conditions or values that change while it runs, so the macro may behave differently. Check it before you use it.');
    const single = this.found.length === 1;
    return this.found.map(({ label, hotkey, steps, endless }) => ({
      name: single ? this.baseName : `${this.baseName.slice(0, 76 - Math.min(label.length, 40))} (${label.slice(0, 40)})`,
      steps,
      hotkey,
      playback: endless ? { mode: 'until-stopped' } : undefined,
    }));
  }

  private follow(): void {
    const start = this.frame({ event: !this.v2, keyDelay: null, keyPress: 0, mouseSpeed: 2, screen: false });
    const triggers = this.top.flatMap((node, i) => (isTrigger(node) ? [{ node, i }] : []));
    const out: Draft[] = [];
    this.run(this.top, out, start);
    // Scripts with hotkeys mostly prepare things on start. Only real input is worth a macro of its own.
    if (!triggers.length || out.some((s) => s.type !== 'wait' && !s.off)) this.keep(triggers.length ? 'on start' : '', null, this.top[0]?.line ?? 1, out);

    let hotkeys = 0;
    let hotstrings = 0;
    for (const { node, i } of triggers) {
      if (node.kind === 'hotkey' ? ++hotkeys > MAX_HOTKEYS : ++hotstrings > MAX_HOTSTRINGS) continue;
      if (node.kind === 'hotkey') this.hotkey(node, i, start.modes);
      else this.hotstring(node, i, start.modes);
    }
    if (hotkeys > MAX_HOTKEYS) this.notes.add(`Only the first ${MAX_HOTKEYS} hotkeys were added.`);
    if (hotstrings > MAX_HOTSTRINGS) this.notes.add(`Only the first ${MAX_HOTSTRINGS} text shortcuts were added.`);
  }

  private frame(modes: Modes): Frame {
    return { vars: new Map(), modes: { ...modes }, held: new Set(), calls: [], labels: new Map(), stopped: { yes: false } };
  }

  private hotkey(node: Extract<Node, { kind: 'hotkey' }>, index: number, modes: Modes): void {
    const { hotkey, note } = readHotkey(node.keys);
    const label = hotkey ? `${hotkeyLabel(hotkey)}${/ up$/i.test(node.keys) ? ' release' : ''}` : node.keys;
    const only = node.body?.length === 1 ? node.body[0]! : null;
    if (only?.kind === 'command' && isRemap(only.text)) {
      return this.notes.at(node.line, `"${label}" was turned into another key. Frostkey can't swap keys, so it was skipped.`);
    }
    const out: Draft[] = [];
    const frame = this.frame(modes);
    this.follows(node, index, out, frame);
    if (!out.some((s) => !s.off)) {
      return this.notes.at(node.line, frame.stopped.yes
        ? `"${label}" only stopped or paused the script, so it was not added. Use the stop key in Frostkey instead.`
        : `"${label}" has nothing Frostkey can play, so it was not added.`);
    }
    if (note) this.notes.at(node.line, note);
    this.keep(label, hotkey, node.line, out);
  }

  private hotstring(node: Extract<Node, { kind: 'hotstring' }>, index: number, modes: Modes): void {
    const out: Draft[] = [];
    const frame = this.frame(modes);
    const options = node.options.replace(/\s/g, '');
    if (!node.text) this.follows(node, index, out, frame);
    else if (/x(?!0)/.test(options)) this.command(node.text, node.line, out, frame);
    else this.send(unescapeText(node.text), /t(?!0)/.test(options) ? 'text' : /r(?!0)/.test(options) ? 'raw' : 'keys', false, node.line, out, frame);
    if (!out.length) return this.notes.at(node.line, `The text shortcut "${node.trigger.slice(0, 40)}" has nothing Frostkey can play, so it was not added.`);
    this.notes.at(node.line, "Frostkey can't watch for typed shortcuts. The text was added as a macro without a hotkey, so you can choose one.");
    this.keep(node.trigger, null, node.line, out);
  }

  /** Runs what belongs to a hotkey: its own block, or in version 1 everything up to the next return. */
  private follows(node: Trigger, index: number, out: Draft[], frame: Frame): void {
    let from = index + 1;
    let owner = node;
    // Hotkeys written directly below each other share the same steps.
    for (let next = this.top[from]; !owner.body && isTrigger(next); next = this.top[++from]) owner = next;
    if (owner.body) {
      this.run(owner.body, out, frame);
      return;
    }
    const end = this.top.findIndex((n, i) => i >= from && isTrigger(n));
    this.run(this.top.slice(from, end < 0 ? undefined : end), out, frame);
  }

  private keep(label: string, hotkey: Hotkey | null, line: number, out: Draft[]): void {
    const { steps, endless } = settle(out, line, this.notes);
    if (steps.length) this.found.push({ label, hotkey, steps, endless });
  }

  private run(nodes: readonly Node[], out: Draft[], frame: Frame, from = 0): Flow {
    for (let i = from; i < nodes.length; i++) {
      const flow = this.node(nodes[i]!, out, frame);
      if (flow !== 'next') return flow;
    }
    return 'next';
  }

  private charge(work: number): void {
    this.work += work;
    if (this.work > MAX_WORK) throw tooLarge();
  }

  private node(node: Node, out: Draft[], frame: Frame): Flow {
    this.charge(1);
    switch (node.kind) {
      case 'command': return this.command(node.text, node.line, out, frame);
      case 'block': return this.run(node.body, out, frame);
      case 'if': return this.condition(node, out, frame);
      case 'loop': return this.loop(node, out, frame);
      case 'while': return this.whileLoop(node, out, frame);
      case 'label':
        frame.labels.set(node.name, { out, at: out.length });
        return 'next';
      case 'unsupported':
        this.depends = true;
        this.notes.at(node.line, `"${node.what}" isn't supported, so it was skipped with everything inside it.`);
        return 'next';
      case 'function': return 'next';
      // Version 1 stops at the first hotkey. Version 2 steps over them.
      case 'hotkey': case 'hotstring': return this.v2 ? 'next' : 'return';
    }
  }

  // Conditions and loops

  private evaluate(source: string, frame: Frame, assume = true): Lookup {
    this.charge(source.length / 100);
    return evaluate(source, this.v2, (name) => frame.vars.get(name) ?? this.variables.lookup(name), assume);
  }
  private uncertain(line: number, reason: string): void {
    this.depends = true;
    this.notes.at(line, reason);
  }

  private condition(node: Extract<Node, { kind: 'if' }>, out: Draft[], frame: Frame): Flow {
    const known = this.evaluate(node.condition, frame);
    if (known.value !== null && !known.varies) return this.run(known.value && known.value !== '0' ? node.then : node.otherwise, out, frame);

    const then: Draft[] = [];
    const otherwise: Draft[] = [];
    const thenFlow = this.run(node.then, then, frame);
    const otherFlow = this.run(node.otherwise, otherwise, frame);
    const releases = onlyReleases(then);
    if (!then.length) {
      out.push(...otherwise);
      this.uncertain(node.line, otherwise.length ? REASON.otherwise : REASON.skipped);
    } else if (!otherwise.length) {
      // "if on: let go and return" is the off half of a toggle.
      const offHalf = releases && thenFlow !== 'next';
      out.push(...(offHalf ? then.map(turnedOff) : then));
      this.uncertain(node.line, offHalf ? REASON.release : REASON.always);
    } else {
      const offHalf = releases && !onlyReleases(otherwise);
      out.push(...(offHalf ? then.map(turnedOff) : then), ...(offHalf ? otherwise : otherwise.map(turnedOff)));
      this.uncertain(node.line, REASON.sides);
    }
    return thenFlow === otherFlow ? thenFlow : 'next';
  }

  private loop(node: Extract<Node, { kind: 'loop' }>, out: Draft[], frame: Frame): Flow {
    if (/^(files|parse|read|reg)\b/i.test(node.head)) {
      this.uncertain(node.line, "Loops over files or text aren't supported, so the loop was skipped.");
      return 'next';
    }
    let times: number | null = null;
    if (node.head) {
      const count = this.evaluate(node.head.replace(/^%\s/, ''), frame);
      times = toNumber(count.value);
      if (times === null) {
        times = 1;
        this.uncertain(node.line, 'The number of rounds is only known while the script runs, so one round was used.');
      } else if (count.varies) this.uncertain(node.line, REASON.value);
      times = Math.max(Math.trunc(times), 0);
      if (times > LIMITS.times) {
        times = LIMITS.times;
        this.notes.at(node.line, `The loop was shortened to ${LIMITS.times.toLocaleString('en-US')} rounds.`);
      }
    }
    if (times === 0) return 'next';
    if (node.until) this.uncertain(node.line, REASON.loop);
    return this.rounds(node.line, node.body, times, out, frame);
  }

  private whileLoop(node: Extract<Node, { kind: 'while' }>, out: Draft[], frame: Frame): Flow {
    const known = this.evaluate(node.condition, frame);
    const certain = known.value !== null && !known.varies;
    if (certain && (!known.value || known.value === '0')) return 'next';
    if (!certain) this.uncertain(node.line, REASON.loop);
    return this.rounds(node.line, node.body, null, out, frame);
  }

  /** times is null for a loop without an end. */
  private rounds(line: number, body: readonly Node[], times: number | null, out: Draft[], frame: Frame): Flow {
    const steps: Draft[] = [];
    const flow = this.run(body, steps, frame);
    const once = flow === 'break' || flow === 'return' || flow === 'exit' || times === 1;
    if (!steps.length) return flow === 'return' || flow === 'exit' ? flow : 'next';
    if (once) out.push(...steps);
    else if (times === null) out.push({ type: 'endless', line, timer: false, steps });
    else out.push({ id: newId(), type: 'repeat', times, steps });
    return flow === 'return' || flow === 'exit' ? flow : 'next';
  }

  // Commands

  private command(source: string, line: number, out: Draft[], frame: Frame): Flow {
    this.charge(1);
    const text = source.replace(/^(static|global|local)\s+/i, '');
    if (text !== source || /^([\p{L}_]\w*)\s*(:=|[-+*/.|&^]=|\+\+|--)/u.test(text) || /^(\+\+|--)/.test(text)) {
      for (const part of splitArguments(text)) this.assign(part, frame);
      return 'next';
    }
    const legacy = this.v2 ? null : /^(\w+)\s*=(?!=)/.exec(text);
    if (legacy) {
      const value = this.fill(text.slice(legacy[0].length).trim(), line, frame, null);
      this.set(legacy[1]!, { value, varies: false }, frame);
      return 'next';
    }
    if (text[0] === '#') return this.directive(text, line);

    const word = /^[\p{L}_][\w.]*/u.exec(text)?.[0];
    if (!word) {
      this.notes.at(line, "This line couldn't be read, so it was skipped.");
      return 'next';
    }
    const rest = text.slice(word.length);
    if (rest[0] === '(') {
      const end = closingParen(rest, 0);
      if (end > 0) {
        const flow = this.perform(word, this.params(splitArguments(rest.slice(1, end)), true, frame), line, out, frame);
        // "Click(), Sleep(50)" is two statements.
        const more = rest.slice(end + 1).trim();
        return flow === 'next' && more[0] === ',' && more.length > 1 ? this.command(more.slice(1).trim(), line, out, frame) : flow;
      }
    }
    const args = rest.replace(/^\s*,?\s*/, '');
    return this.perform(word, this.params(splitArguments(args), this.v2, frame, args), line, out, frame);
  }

  private assign(part: string, frame: Frame): void {
    const set = /^([\p{L}_]\w*)\s*(:=|[-+*/.]=|\+\+|--)/u.exec(part);
    const name = set?.[1] ?? /^(?:\+\+|--)\s*([\p{L}_]\w*)/u.exec(part)?.[1];
    if (!name) return;
    const op = set?.[2] ?? part.slice(0, 2);
    const value = part.slice(set?.[0].length ?? 0);
    const source = op === ':=' ? value : op === '++' || op === '--' ? `${name} ${op[0]} 1` : `${name} ${op[0]} (${value})`;
    this.set(name, this.evaluate(source, frame), frame);
  }
  private set(name: string, { value, varies }: Lookup, frame: Frame): void {
    const key = name.toLowerCase();
    frame.vars.set(key, { value, varies: varies || this.variables.varies(key) });
  }

  private params(list: string[], expression: boolean, frame: Frame, whole: string | null = null): Params {
    const raw = (i: number) => list[i] ?? '';
    const value = (i: number): Lookup => {
      const source = raw(i);
      if (!source) return { value: null, varies: false };
      // Version 1 commands take plain words, or an expression after "% ".
      return this.evaluate(expression ? source : source.replace(/^%\s/, ''), frame);
    };
    return {
      raw,
      value,
      number: (i) => toNumber(value(i).value),
      word: (i) => (expression ? String(value(i).value ?? '') : raw(i).replace(/^%\s*"?|"$/g, '')).trim().toLowerCase(),
      whole: expression ? null : whole,
      count: list.length === 1 && !list[0] ? 0 : list.length,
    };
  }

  /** Fills %variables% into version 1 text. Unknown ones become `gap`, or make the result null when there is none. */
  private fill(source: string, line: number, frame: Frame, gap: string | null): string | null {
    if (/^%\s/.test(source)) {
      const result = this.evaluate(source.slice(1), frame);
      if (result.varies && result.value !== null) this.uncertain(line, REASON.value);
      return result.value === null ? null : String(result.value);
    }
    this.charge(source.length / 100);
    let complete = true;
    let length = 0;
    const text = source.replace(/`([\s\S])|%([^%\s`]{1,100})%/g, (whole, escaped: string | undefined, name: string | undefined) => {
      if (escaped !== undefined) return unescapeText(whole);
      const found = frame.vars.get(name!.toLowerCase()) ?? this.variables.lookup(name!.toLowerCase());
      if (found.value === null) {
        complete = false;
        return gap ?? '';
      }
      if (found.varies) this.uncertain(line, REASON.value);
      const value = String(found.value);
      length += value.length;
      if (length > MAX_TEXT) throw tooLarge();
      return value;
    });
    if (complete) return text;
    if (gap === null) return null;
    this.uncertain(line, 'Part of this text is only known while the script runs, so it was left out.');
    return text;
  }

  private perform(word: string, p: Params, line: number, out: Draft[], frame: Frame): Flow {
    const name = word.toLowerCase();
    const skip = (reason: string): Flow => {
      this.notes.at(line, reason);
      return 'next';
    };
    /** A number that must be known, otherwise the step makes no sense. */
    const needed = (...indexes: number[]): number[] | null => {
      const values = indexes.map((i) => p.value(i));
      if (values.some((v) => v.varies)) this.uncertain(line, REASON.value);
      const numbers = values.map((v) => toNumber(v.value));
      if (numbers.every((n) => n !== null)) return numbers;
      this.uncertain(line, 'The position is only known while the script runs, so this was skipped.');
      return null;
    };
    const mouse = (action: MouseAction | string): Flow => {
      if (typeof action === 'string') return skip(action);
      this.usedPosition(action, frame);
      out.push(...clickSteps(action, CLICK_HOLD_MS));
      return 'next';
    };

    switch (name) {
      case 'send': case 'sendinput': case 'sendevent': case 'sendplay': case 'sendraw': case 'sendtext':
      case 'controlsend': case 'controlsendraw': case 'controlsendtext': {
        const control = name.startsWith('control');
        let text: string | null;
        if (p.whole !== null && !control) text = this.fill(p.whole, line, frame, UNKNOWN_PART);
        else if (p.whole !== null) text = this.fill(p.raw(1), line, frame, UNKNOWN_PART);
        else {
          const result = p.value(0);
          text = result.value === null ? null : String(result.value);
          if (text !== null && result.varies) this.uncertain(line, REASON.value);
        }
        if (text === null) {
          this.uncertain(line, 'The keys to send are only known while the script runs, so this was skipped.');
          return 'next';
        }
        if (control) this.notes.at(line, 'This sent keys to a window in the background. Frostkey sends them to the window in front.');
        const mode: SendMode = name.endsWith('raw') ? 'raw' : name.endsWith('text') ? 'text' : 'keys';
        this.send(text, mode, name === 'sendevent' || (frame.modes.event && (name === 'send' || name === 'sendraw')) || control, line, out, frame);
        return 'next';
      }
      case 'sleep': {
        const pause = p.value(0);
        const ms = toNumber(pause.value);
        if (ms === null) this.uncertain(line, `The length of this pause is only known while the script runs, so ${UNKNOWN_PAUSE_MS} ms was used.`);
        else if (pause.varies) this.uncertain(line, REASON.value);
        this.wait(ms ?? UNKNOWN_PAUSE_MS, out);
        return 'next';
      }
      case 'click': {
        let options: string | null;
        if (p.whole !== null) options = this.fill(p.whole, line, frame, null);
        // Version 1 style without quotes. Version 2 would join the numbers into one huge click count.
        else if (/^-?\d+ +-?\d+\b/.test(p.raw(0))) options = p.raw(0);
        else {
          const values = Array.from({ length: p.count }, (_, i) => (p.raw(i) ? p.value(i) : null));
          if (values.some((v) => v?.varies)) this.uncertain(line, REASON.value);
          options = values.some((v) => v?.value === null) ? null : values.map((v) => v?.value ?? '').join(',');
        }
        if (options !== null) return mouse(readClick(options));
        this.uncertain(line, 'The position is only known while the script runs, so this was skipped.');
        return 'next';
      }
      case 'mousemove': {
        const at = needed(0, 1);
        if (!at) return 'next';
        const action = checked({ button: 'left', dx: 0, dy: 0, x: at[0]!, y: at[1]!, count: 0, action: 'click', relative: p.word(3) === 'r' });
        if (typeof action === 'string') return skip(action);
        this.usedPosition(action, frame);
        out.push(moveStep(at[0]!, at[1]!, this.glide(p.number(2), frame), action.relative));
        return 'next';
      }
      case 'mouseclick': {
        const placed = p.raw(1) && p.raw(2) ? needed(1, 2) : [];
        if (!placed) return 'next';
        const action = readClick([p.word(0) || 'left', p.word(5), p.word(6) === 'r' ? 'rel' : ''].join(' '));
        if (typeof action === 'string') return skip(action);
        const count = p.raw(3) ? p.number(3) : 1;
        return mouse(checked({ ...action, x: placed[0] ?? null, y: placed[1] ?? null, count: count ?? 1 }));
      }
      case 'mouseclickdrag': {
        const from = p.raw(1) && p.raw(2) ? needed(1, 2) : [];
        const to = needed(3, 4);
        if (!from || !to) return 'next';
        const relative = p.word(6) === 'r';
        const button = readClick(p.word(0) || 'left');
        if (typeof button === 'string') return skip(button);
        const down = checked({ ...button, x: from[0] ?? null, y: from[1] ?? null, action: 'down', relative });
        const end = checked({ ...button, x: to[0]!, y: to[1]!, relative });
        if (typeof down === 'string') return skip(down);
        if (typeof end === 'string') return skip(end);
        this.usedPosition(end, frame);
        out.push(...clickSteps(down, CLICK_HOLD_MS), moveStep(to[0]!, to[1]!, this.glide(p.number(5), frame), relative));
        out.push(...clickSteps({ ...button, action: 'up' }, CLICK_HOLD_MS));
        return 'next';
      }
      case 'dllcall': {
        // Games are often turned with raw mouse motion: mouse_event with flag 1.
        if (!/^["'](user32\\)?mouse_event["']$/i.test(p.raw(0)) || p.number(2) !== 1) break;
        const by = needed(4, 6);
        if (by) out.push(moveStep(by[0]!, by[1]!, 0, true));
        return 'next';
      }
      case 'setkeydelay':
        frame.modes.keyDelay = p.raw(0) ? p.number(0) ?? frame.modes.keyDelay : frame.modes.keyDelay;
        frame.modes.keyPress = p.raw(1) ? p.number(1) ?? 0 : frame.modes.keyPress;
        return 'next';
      case 'setdefaultmousespeed':
        frame.modes.mouseSpeed = p.number(0) ?? frame.modes.mouseSpeed;
        return 'next';
      case 'sendmode':
        frame.modes.event = p.word(0) === 'event';
        return 'next';
      case 'coordmode':
        if (p.word(0) === 'mouse') frame.modes.screen = p.word(1) === '' || p.word(1) === 'screen';
        return 'next';
      case 'random': {
        const low = p.raw(1) ? p.number(1) : 0;
        const high = p.raw(2) ? p.number(2) : 2_147_483_647;
        if (/^\w+$/.test(p.raw(0))) frame.vars.set(p.raw(0).toLowerCase(), { value: low === null || high === null ? null : Math.round((low + high) / 2), varies: true });
        return 'next';
      }
      case 'settimer': return this.timer(p, line, out, frame);
      case 'gosub': return this.call(p.raw(0), [], line, out, frame) ?? skip(`"${p.raw(0).slice(0, 40)}" wasn't found in the script, so it was skipped.`);
      case 'goto': return this.goto(p.raw(0).replace(/^["']|["']$/g, '').toLowerCase(), line, out, frame);
      case 'break': case 'continue': return name;
      case 'return': case 'exit': return 'return';
      case 'exitapp':
        frame.stopped.yes = true;
        return 'exit';
      case 'run': case 'runwait': {
        const target = (p.whole !== null ? p.raw(0) : String(p.value(0).value ?? p.raw(0))).slice(0, 60);
        return skip(`Opening "${target}" was skipped. Add it under Apps, then add an "Open app" step to the macro.`);
      }
    }
    if (STOPPERS.has(name)) {
      frame.stopped.yes = true;
      return 'next';
    }
    if (SILENT.has(name)) return 'next';
    if (this.functions.has(name)) return this.call(name, Array.from({ length: p.count }, (_, i) => p.value(i)), line, out, frame) ?? 'next';
    return skip(`"${word.slice(0, 40)}" isn't supported, so it was skipped.`);
  }

  private directive(text: string, line: number): Flow {
    if (/^#(If|IfWin\w+|HotIf\w*)\b\s*,?\s*\S/i.test(text)) this.notes.at(line, 'The script limits hotkeys to certain windows. In Frostkey they work everywhere.');
    else if (/^#Include/i.test(text)) this.notes.at(line, "Other script files aren't read, so anything in them is missing.");
    return 'next';
  }

  private send(text: string, mode: SendMode, event: boolean, line: number, out: Draft[], frame: Frame): void {
    this.charge(text.length / 100);
    const { keyDelay, keyPress } = frame.modes;
    const delay = event && keyDelay !== null ? Math.min(Math.max(keyDelay, 0), LIMITS.waitMs) : null;
    const steps = sendSteps(text, mode, {
      holdMs: event && keyPress > 0 ? Math.min(keyPress, LIMITS.waitMs) : KEY_HOLD_MS,
      gapMs: delay ?? 0,
      charMs: delay ?? CHAR_MS,
      clickHoldMs: CLICK_HOLD_MS,
      held: frame.held,
      report: (reason) => this.notes.at(line, reason),
      usedPosition: (action) => this.usedPosition(action, frame),
    });
    this.charge(steps.length);
    out.push(...steps);
  }

  private wait(ms: number, out: Draft[]): void {
    if (ms > 0) out.push({ id: newId(), type: 'wait', ms: Math.min(Math.round(ms), LIMITS.waitMs) });
  }
  private glide(speed: number | null, { modes }: Frame): number {
    return modes.event ? moveDuration(speed ?? modes.mouseSpeed) : 0;
  }
  private usedPosition(action: MouseAction, frame: Frame): void {
    if (action.x !== null && !action.relative && !frame.modes.screen) this.windowPositions = true;
  }

  /** Follows a function or label as if its steps were written here. null when there is none. */
  private call(target: string, args: Lookup[], line: number, out: Draft[], frame: Frame): Flow | null {
    const name = target.trim().toLowerCase();
    const fn = this.functions.get(name);
    const label = this.labels.get(name);
    if (!fn && label === undefined) return null;
    if (frame.calls.includes(name) || frame.calls.length >= MAX_CALLS) {
      this.uncertain(line, `"${target.slice(0, 40)}" starts itself again. Only the first round was added.`);
      return 'next';
    }
    const inner: Frame = {
      ...frame,
      vars: fn ? new Map(fn.params.map((p, i) => [p, args[i] ?? { value: null, varies: false }])) : frame.vars,
      calls: [...frame.calls, name],
      labels: new Map(),
    };
    const flow = fn ? this.run(fn.body, out, inner) : this.run(this.top, out, inner, label);
    return flow === 'exit' ? 'exit' : 'next';
  }

  private goto(label: string, line: number, out: Draft[], frame: Frame): Flow {
    const seen = frame.labels.get(label);
    if (seen?.out === out) {
      const steps = out.splice(seen.at);
      if (steps.length) out.push({ type: 'endless', line, timer: false, steps });
      return 'return';
    }
    if (seen || !this.labels.has(label)) {
      this.uncertain(line, 'Jumping to another place in the script from here isn\'t supported, so it was skipped.');
      return 'next';
    }
    return this.call(label, [], line, out, frame) === 'exit' ? 'exit' : 'return';
  }

  private timer(p: Params, line: number, out: Draft[], frame: Frame): Flow {
    const target = p.raw(0).replace(/^["']|["']$/g, '').replace(/\.bind\(.*$/is, '');
    let period = p.value(1);
    // "on ? 0 : 50" switches the timer off first. The other half is the one with something to play.
    if (period.varies && (toNumber(period.value) ?? 0) === 0) period = this.evaluate(p.raw(1).replace(/^%\s/, ''), frame, false);
    let ms = p.raw(1) ? toNumber(period.value) : DEFAULT_TIMER_MS;
    if (ms === null && /^(off|delete)$/.test(p.word(1))) return 'next';
    if (ms === 0) return 'next';
    if (ms === null && p.word(1) === 'on') ms = DEFAULT_TIMER_MS;
    if (ms === null) {
      this.uncertain(line, `The length of this pause is only known while the script runs, so ${UNKNOWN_PAUSE_MS} ms was used.`);
      ms = UNKNOWN_PAUSE_MS;
    } else if (period.varies) this.uncertain(line, REASON.value);

    const steps: Draft[] = [];
    const arrow = target.indexOf('=>');
    const inner: Frame = { ...frame, labels: new Map() };
    if (arrow > 0) this.command(target.slice(arrow + 2).trim(), line, steps, inner);
    else if (this.call(target, [], line, steps, inner) === null) {
      this.notes.at(line, `The timer starts "${target.slice(0, 40)}", which wasn't found in the script, so it was skipped.`);
      return 'next';
    }
    if (!steps.length) return 'next';
    if (ms < 0) {
      this.wait(-ms, out);
      out.push(...steps);
      return 'next';
    }
    this.wait(ms, steps);
    out.push(steps.some(isEndless) ? steps.find(isEndless)! : { type: 'endless', line, timer: true, steps });
    return 'next';
  }
}

/** "a::b" makes one key act as another. Pause and Return are read as commands. */
function isRemap(text: string): boolean {
  if (text.length > 40) return false;
  const name = /^[\^!+#<>~*]*(\S+)$/.exec(text)?.[1] ?? '';
  return isKeyName(name) && !/^(pause|return|sleep|break|help)$/i.test(name);
}
