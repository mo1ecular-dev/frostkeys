import { describe, expect, test } from 'vitest';
import { exportMacros, importFile } from '../../src/main/importers';
import { macroDraftSchema } from '../../src/shared/schema';
import { bytesOf, macro } from './helpers';

/** Small seeded generator, so a failure can be repeated. */
function random(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const int = (max: number) => Math.floor(next() * max);
  return { int, pick: <T>(list: readonly T[]): T => list[int(list.length)]! };
}

const SCRIPTS = [
  'F6::\nToggle := !Toggle\nLoop\n{\n    If (!Toggle)\n        Break\n    Click\n    Sleep 83 ; slower\n}\nReturn\nF8::ExitApp',
  '#Requires AutoHotkey v2.0\non := false\nF6:: {\n global on\n on := !on\n SetTimer(DoClick, on ? 50 : 0)\n}\nDoClick() {\n Click "100 200 Right"\n}\nF7::SetTimer(() => Send("e"), 1000)',
  '::btw::by the way\n:*:sig::Best,{Enter}Me\n::addr::\n(\n1 Main St\nTown\n)\n^!m::\nSendRaw, 100`% {sure}\nreturn',
  'delay = 500\nF1::\nLoop, 5 {\nMouseMove, 10, 20, 50, R\nRandom, r, 1, 9\nSleep, % r * (delay + 2)\nMouseClickDrag, left, 0, 0, 200, 300, 50\nif x = 1\nSend ^+{a 3}{Shift down}(b){U+263A}{Click 5 6}\nelse if (y)\nGosub, L\nelse {\nSend c\n}\n}\nreturn\nL:\nSetTimer, L, -5\nGoto, L\nreturn',
];
const PIECES = [
  '{', '}', '(', ')', '::', ':', ',', '"', "'", '`', '%', '\n', '\r\n', ' ', '\t', ';', '/*', '*/', '=>', ':=', '?', 'Loop', 'Loop 99999999', 'if', 'else', 'while true', 'Send ', 'SendInput, ',
  'return', 'Goto, L', 'L:', 'F1::', '^!', '{Enter}', '{e 99999}', 'SetTimer, L, 10', 'x := x x', '\n(\n', '\n)\n', '\u0000', '\ud83d', '9'.repeat(400), '-', '%a%', '&&', 'Fn()', 'Fn() {', '#HotIf', 'Random(', '**', '1e999', 'Sleep ',
];

function mutate(source: string, r: ReturnType<typeof random>): string {
  let text = source;
  for (let n = 1 + r.int(12); n > 0; n--) {
    const at = r.int(text.length + 1);
    const len = r.int(20);
    switch (r.int(4)) {
      case 0: text = text.slice(0, at) + r.pick(PIECES) + text.slice(at); break;
      case 1: text = text.slice(0, at) + text.slice(at + len); break;
      case 2: text = text.slice(0, at) + text.slice(at, at + len * 5).repeat(3) + text.slice(at); break;
      case 3: text = text.slice(0, at) + String.fromCharCode(r.int(0x250)) + text.slice(at + 1); break;
    }
  }
  return text;
}

function check(name: string, bytes: Uint8Array, limitMs = 1500): number {
  const started = performance.now();
  const result = importFile(name, bytes);
  const took = performance.now() - started;
  if (took > limitMs) throw new Error(`${name} took ${Math.round(took)} ms for ${bytes.length} bytes`);
  expect(result.notes).not.toContain('The file could not be read.');
  if (!result.drafts.length) expect(result.notes.length).toBeGreaterThan(0);
  expect(result.notes.length).toBeLessThan(60);
  for (const draft of result.drafts) {
    const again = macroDraftSchema.safeParse(draft);
    if (!again.success) throw new Error(`Invalid draft from ${name}: ${again.error.message}`);
  }
  return result.drafts.length;
}

describe('fuzzing', () => {
  test('mutated scripts', () => {
    const r = random(20261223);
    let macros = 0;
    for (let i = 0; i < 12_000; i++) macros += check('a.ahk', bytesOf(mutate(r.pick(SCRIPTS), r)));
    expect(macros).toBeGreaterThan(5000);
  }, 60_000);

  test('scripts made only of odd pieces', () => {
    const r = random(7);
    for (let i = 0; i < 6000; i++) check('a.ahk', bytesOf(Array.from({ length: 1 + r.int(60) }, () => r.pick(PIECES)).join(r.pick(['', ' ', '\n']))));
  }, 60_000);

  test('random bytes in every format', () => {
    const r = random(99);
    for (let i = 0; i < 4000; i++) {
      const bytes = Uint8Array.from({ length: r.int(400) }, () => r.int(256));
      for (const name of ['a.ahk', 'a.rec', 'a.json', 'a.frostkey', 'a', 'a.txt']) check(name, bytes);
    }
  }, 60_000);

  test('mutated recordings', () => {
    const r = random(5);
    let accepted = 0;
    for (let i = 0; i < 5000; i++) {
      const rows = 1 + r.int(40);
      const view = new DataView(new ArrayBuffer(rows * 20));
      for (let row = 0, t = 0; row < rows; row++) {
        t += r.int(900);
        [r.pick([0x100, 0x101, 0x104, 0x105, 0x200, 0x200, 0x201, 0x202, 0x204, 0x205, 0x20a]), r.int(0x7000) + 1, r.int(0x9000), t, r.int(2 ** 32)].forEach((v, n) => view.setUint32(row * 20 + n * 4, v, true));
      }
      const bytes = new Uint8Array(view.buffer);
      if (r.int(3) === 0) bytes[r.int(bytes.length)] = r.int(256);
      accepted += check('a.rec', bytes);
    }
    expect(accepted).toBeGreaterThan(1000);
  }, 60_000);

  test('mutated Frostkey files', () => {
    const r = random(11);
    const source = exportMacros([macro({ steps: [{ id: 'a', type: 'repeat', times: 2, steps: [{ id: 'b', type: 'path', points: [[0, 1, 2], [5, 6, 7]] }] }] }), macro()]);
    for (let i = 0; i < 6000; i++) check('a.frostkey', bytesOf(mutate(source, r)));
  }, 60_000);

  test('files made to be slow', () => {
    const big = (piece: string, size = 1_900_000) => piece.repeat(Math.floor(size / piece.length));
    const scripts: Record<string, string> = {
      spaces: `F1::${big(' ')}x`,
      'spaces after a word': `Send${big(' ')}`,
      'spaces around a brace': `{${big(' ')}x`,
      requires: `#Requires AutoHotkey${big(' ')}x`,
      'long name': big('a'),
      'long name then brackets': `${big('a')}(${big(')', 100_000)}`,
      'open braces': big('{'),
      'close braces': big('}'),
      'braces around text': `${big('{', 100_000)}a${big('}', 100_000)}`,
      'open brackets': big('('),
      'open brackets in Send': `F1::Send ${big('^(')}`,
      'braces in Send': `F1::Send ${big('{')}`,
      'keys in Send': `F1::Send ${big('^+a')}`,
      'signs then a space': `F1::${big('^')} x`,
      'timer without a name': `F1::SetTimer, (${big(' ')}x`,
      'window rule': `#If${big(' ')}x`,
      'late equals': `x${big(' ')}5`,
      'loop head': `Loop${big(' ')}x {`,
      'if head': `if (${big('a ')}`,
      'wide braces': `F1::Send {a${big(' ')}x}`,
      'percent expression': `F1::Sleep %${big(' ')}x`,
      quotes: big('"'),
      percent: `F1::Send ${big('%a')}`,
      colons: big(':'),
      'hotkey signs': `${big('^')}a::Send x`,
      newlines: big('\n'),
      'section starts': big('(\n'),
      sections: `x := ${big('\n(\na\n)')}`,
      'comma lines': `Send${big('\n,a')}`,
      comments: big('/*\n*/\n'),
      semicolons: big(';;;x '),
      hotkeys: big('F1::Send a\n'),
      'stacked hotkeys': big('F1::\n'),
      hotstrings: big('::a::b\n'),
      loops: big('Loop {\n'),
      ifs: big('if x\n'),
      elses: `if x\na\n${big('else if x\na\n')}`,
      labels: big('a:\n'),
      functions: big('f() {\n}\n'),
      doubling: `x := "aaaaaaaaaaaaaaaa"\n${big('x := x . x\n', 200_000)}F1::Send %x%`,
      'nested calls': `F1::a0()\n${Array.from({ length: 11 }, (_, i) => `a${i}() {\n${`a${i + 1}()\n`.repeat(20)}}`).join('\n')}\na11() {\nSend x\n}`,
      'timers in timers': `F1::\n${big('SetTimer, L, 10\n', 100_000)}return\nL:\n${big('Send abc\n', 100_000)}return`,
      'long text many times': `x := "${'y'.repeat(19_000)}"\nF1::\n${big('Send %x%%x%%x%%x%%x%%x%\n', 400_000)}`,
      'goto web': `F1::\n${Array.from({ length: 2000 }, (_, i) => `l${i}:\nGoto, l${(i * 7) % 2000}`).join('\n')}`,
      expressions: `F1::Sleep ${big('1+')}1`,
      'bracket expressions': `F1::Sleep % ${big('(', 50_000)}1${big(')', 50_000)}`,
      'minus signs': `F1::Sleep % ${big('- ')}1`,
      assignments: big('a:=1\n'),
      'assignment lookalikes': `F1::x ${big('a ')}`,
    };
    const slow: string[] = [];
    for (const [name, script] of Object.entries(scripts)) {
      const started = performance.now();
      try {
        check('a.ahk', bytesOf(script), 6000);
      } catch (e) {
        slow.push(`${name}: ${(e as Error).message.slice(0, 200)}`);
      }
      const took = performance.now() - started;
      if (took > 1500) console.log(`${name}: ${Math.round(took)} ms`);
    }
    expect(slow).toEqual([]);
  }, 60_000);
});
