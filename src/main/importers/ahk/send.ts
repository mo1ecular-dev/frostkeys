import { newId } from '../../../shared/macro';
import { LIMITS } from '../../../shared/schema';
import type { Step } from '../../../shared/types';
import { isKeyName, keyByName, keyForChar, MODIFIER_KEY, MODIFIER_SIGN, modifierOf, type CharKey, type Modifier } from '../keynames';
import { clickSteps, isMouseName, readClick, type MouseAction } from './mouse';
import { tooLarge } from './stop';

export type SendMode = 'keys' | 'raw' | 'text';
/** Stands for text only a running script knows. It is never typed, and no key is guessed from what is around it. */
export const UNKNOWN_PART = '\uffff';

export interface SendSettings {
  /** How long a key stays pressed. */
  holdMs: number;
  /** Pause after each key. */
  gapMs: number;
  /** Pause after each typed character. */
  charMs: number;
  clickHoldMs: number;
  /** Modifiers kept down by earlier commands, such as {Shift down}. Changed while reading. */
  held: Set<string>;
  report(reason: string): void;
  /** Called for clicks with a position. */
  usedPosition(action: MouseAction): void;
}

const ORDER: Modifier[] = ['ctrl', 'shift', 'alt', 'meta'];
const CONTROL_KEYS: Record<string, string> = { '\n': 'Enter', '\t': 'Tab', '\b': 'Backspace' };

/** Turns the text of a Send command into steps. */
export function sendSteps(text: string, mode: SendMode, settings: SendSettings): Step[] {
  return new Sender(mode, settings).read(text.replace(/\r\n?/g, '\n'));
}

class Sender {
  private readonly out: Step[] = [];
  /** Plain characters that become one text step. */
  private run = '';
  /** Modifiers written as ^, +, ! or #. They only affect the very next key. */
  private pending = new Set<Modifier>();

  constructor(private mode: SendMode, private readonly settings: SendSettings) {}

  read(text: string): Step[] {
    let lastBrace = text.lastIndexOf('}');
    for (let i = 0; i < text.length; ) {
      if (this.out.length > LIMITS.steps) throw tooLarge();
      const c = String.fromCodePoint(text.codePointAt(i)!);
      if (this.mode !== 'keys') {
        this.char(c);
        i += c.length;
        continue;
      }
      const sign = MODIFIER_SIGN[c];
      if (sign) this.pending.add(sign);
      else if (c === '{' && lastBrace > i) {
        // {}} is the closing brace itself.
        const end = text.indexOf('}', text[i + 1] === '}' && text[i + 2] === '}' ? i + 2 : i + 1);
        this.brace(text.slice(i + 1, end));
        i = end + 1;
        continue;
      } else if (c === '{') {
        this.settings.report('A "{" without a matching "}" was left out.');
        lastBrace = -1;
      } else if (c !== '}') this.char(c);
      i += c.length;
    }
    this.flush();
    return this.out;
  }

  private char(c: string): void {
    if (c === UNKNOWN_PART) return this.pending.clear();
    const control = CONTROL_KEYS[c];
    if (control) return this.press({ code: control, shift: false });
    if (c < ' ') return;
    if (!this.pending.size && ![...this.settings.held].some(modifierOf)) {
      this.run += c;
      return;
    }
    const key = keyForChar(c);
    if (key) return this.press(key);
    this.settings.report(`"${c}" can't be combined with Ctrl, Alt or Shift, so it is typed as text.`);
    this.pending.clear();
    this.run += c;
  }

  /** Writes the waiting characters. A single one becomes a key press, which games react to. */
  private flush(): void {
    const text = this.run;
    this.run = '';
    if (!text) return;
    const key = this.mode === 'text' ? undefined : keyForChar(text);
    if (key && !key.shift) return this.tap(key.code);
    for (let start = 0; start < text.length; ) {
      let end = Math.min(start + LIMITS.text, text.length);
      if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1]!)) end--;
      this.out.push({ id: newId(), type: 'text', text: text.slice(start, end), delayMs: this.settings.charMs });
      start = end;
    }
  }

  private brace(content: string): void {
    if (content.includes(UNKNOWN_PART)) return this.pending.clear();
    const inner = content.trim();
    if (!inner) return content ? this.press({ code: 'Space', shift: false }) : this.settings.report('Empty braces were left out.');
    if (/^click(?![a-z0-9_])/i.test(inner)) return this.mouse(inner.slice(5));
    if (/^blind[\^!+#<>]*$/i.test(inner)) return;
    if (/^(text|raw)$/i.test(inner)) {
      this.flush();
      this.mode = inner.toLowerCase() as SendMode;
      return;
    }
    const unicode = /^U\+([0-9a-f]{1,6})$/i.exec(inner);
    if (unicode) return this.codePoint(parseInt(unicode[1]!, 16));
    const ascii = /^asc\s+(\d{1,5})$/i.exec(inner)?.[1];
    // A leading zero selects the Windows code page. Without one it depends on the computer.
    if (ascii && Number(ascii) < (ascii[0] === '0' ? 256 : 128)) return this.codePoint(new TextDecoder('windows-1252').decode(Uint8Array.of(Number(ascii))).codePointAt(0)!);

    const space = inner.search(/\s/);
    const name = space < 0 ? inner : inner.slice(0, space);
    const suffix = space < 0 ? '' : inner.slice(space).trim().toLowerCase();
    const count = suffix === '' ? 1 : /^\d{1,9}$/.test(suffix) ? Math.min(Number(suffix), LIMITS.times) : null;
    const action = /^down(temp|r)?$/.test(suffix) ? 'down' : suffix === 'up' ? 'up' : null;
    if (count === null && !action) return this.settings.report(`"{${inner.slice(0, 40)}}" couldn't be read, so it was skipped.`);
    if (isMouseName(name)) return this.mouse(`${name} ${suffix}`);

    const key = keyByName(name);
    if (!key) {
      // Any single character can be typed, even without a key of its own.
      if (count !== null && Array.from(name).length === 1) return this.char(name);
      const why = isKeyName(name) ? `Frostkey has no "${name}" key` : `"${name.slice(0, 40)}" isn't a key Frostkey knows`;
      return this.settings.report(`${why}, so it was skipped.`);
    }
    if (action) return this.hold(key.code, action);
    if (count === 1 && Array.from(name).length === 1) return this.char(name);
    if (count) this.press(key, count);
  }

  private codePoint(value: number): void {
    if (value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff) || !value) return this.settings.report('A character number that does not exist was left out.');
    const c = String.fromCodePoint(value);
    if (keyForChar(c) || CONTROL_KEYS[c]) this.char(c);
    else {
      this.pending.clear();
      this.run += c;
    }
  }

  private mouse(options: string): void {
    this.flush();
    const action = readClick(options);
    if (typeof action === 'string') return this.settings.report(action);
    this.settings.usedPosition(action);
    this.withModifiers(false, () => this.out.push(...clickSteps(action, this.settings.clickHoldMs)));
  }

  private hold(code: string, action: 'down' | 'up'): void {
    this.flush();
    this.withModifiers(false, () => this.key(code, action));
    if (!modifierOf(code)) return;
    if (action === 'down') this.settings.held.add(code);
    else this.settings.held.delete(code);
  }

  private press(key: CharKey, count = 1): void {
    this.flush();
    this.withModifiers(key.shift, () => {
      if (count === 1) return this.tap(key.code);
      const start = this.out.length;
      this.tap(key.code);
      this.out.push({ id: newId(), type: 'repeat', times: count, steps: this.out.splice(start) });
    });
  }

  /** Holds the waiting modifiers around one key. */
  private withModifiers(shift: boolean, write: () => void): void {
    if (shift) this.pending.add('shift');
    const down = ORDER.filter((m) => this.pending.has(m) && !this.isDown(m));
    this.pending.clear();
    for (const m of down) this.key(MODIFIER_KEY[m], 'down');
    write();
    for (const m of down.reverse()) this.key(MODIFIER_KEY[m], 'up');
  }
  private isDown(mod: Modifier): boolean {
    return [...this.settings.held].some((code) => modifierOf(code) === mod);
  }

  private tap(code: string): void {
    this.key(code, 'tap');
    if (this.settings.gapMs) this.out.push({ id: newId(), type: 'wait', ms: this.settings.gapMs });
  }
  private key(code: string, action: 'tap' | 'down' | 'up'): void {
    this.out.push({ id: newId(), type: 'key', code, action, holdMs: this.settings.holdMs });
  }
}
