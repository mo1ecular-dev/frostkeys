import { describe, expect, test } from 'vitest';
import { importFile } from '../../src/main/importers';
import { macroDraftSchema } from '../../src/shared/schema';
import { brief } from './helpers';

type Row = [message: number, paramL: number, paramH: number, time: number];
const DOWN = 0x100, UP = 0x101, MOVE = 0x200, LDOWN = 0x201, LUP = 0x202, RDOWN = 0x204, RUP = 0x205, WHEEL = 0x20a;

function rec(rows: Row[]): Uint8Array {
  const view = new DataView(new ArrayBuffer(rows.length * 20));
  rows.forEach(([message, l, h, time], i) => {
    [message, l, h, time, 0x10a2].forEach((v, n) => view.setUint32(i * 20 + n * 4, v >>> 0, true));
  });
  return new Uint8Array(view.buffer);
}
const vk = (key: number, scan: number) => (scan << 8) | key;
const E = vk(0x45, 0x12);
const read = (rows: Row[]) => importFile('farm run.rec', rec(rows));
const steps = (rows: Row[]) => brief(read(rows).drafts[0]!.steps);

describe('TinyTask recordings', () => {
  test('keys, clicks, trails and pauses', () => {
    const { drafts, notes } = read([
      [MOVE, 100, 200, 5000], [MOVE, 110, 205, 5016], [MOVE, 130, 215, 5032],
      [LDOWN, 130, 215, 5232], [LUP, 131, 215, 5300],
      [DOWN, E, 1, 6300], [UP, E, 1, 6350],
      [WHEEL, 0xff88_0000, 0, 7000],
    ]);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.name).toBe('farm run');
    expect(brief(drafts[0]!.steps)).toBe('path 0:100:200 16:110:205 16:130:215; wait 200; click left 130,215; wait 1000; tap KeyE; wait 650; scroll 0,1');
    expect(drafts[0]!.steps[2]).toMatchObject({ holdMs: 68 });
    expect(drafts[0]!.steps[4]).toMatchObject({ holdMs: 50 });
    expect(notes).toEqual([expect.stringMatching(/Check the steps before you use the macro/)]);
    macroDraftSchema.parse(drafts[0]);
  });
  test('overlapping keys, key repeat and system keys', () => {
    const W = vk(0x57, 0x11), SPACE = vk(0x20, 0x39), ALT = vk(0x12, 0x38), TAB = vk(0x09, 0x0f);
    expect(steps([
      [DOWN, W, 1, 0], [DOWN, W, 1, 500], [DOWN, W, 1, 530], [DOWN, SPACE, 1, 600], [UP, SPACE, 1, 640], [UP, W, 1, 700],
      [0x104, ALT, 1, 800], [0x104, TAB, 1, 850], [0x105, TAB, 1, 900], [0x105, ALT, 1, 950],
    ])).toBe('down KeyW; wait 600; tap Space; wait 60; up KeyW; wait 100; down AltLeft; wait 50; tap Tab; wait 50; up AltLeft');
  });
  test('extended keys from either marker, and layouts by scan code', () => {
    expect(steps([[DOWN, vk(0x0d, 0x1c), 0x8001, 0], [UP, vk(0x0d, 0x1c), 0x8001, 40]])).toBe('tap NumpadEnter');
    expect(steps([[DOWN, vk(0x0d, 0x9c), 1, 0], [UP, vk(0x0d, 0x9c), 1, 40]])).toBe('tap NumpadEnter');
    expect(steps([[DOWN, vk(0x25, 0x4b), 1, 0], [UP, vk(0x25, 0x4b), 1, 40]])).toBe('tap ArrowLeft');
    expect(steps([[DOWN, vk(0x64, 0x4b), 1, 0], [UP, vk(0x64, 0x4b), 1, 40]])).toBe('tap Numpad4');
    expect(steps([[DOWN, vk(0x10, 0x36), 1, 0], [UP, vk(0x10, 0x36), 1, 40]])).toBe('tap ShiftRight');
    expect(steps([[DOWN, vk(0x11, 0x1d), 0x8001, 0], [UP, vk(0x11, 0x1d), 0x8001, 40]])).toBe('tap ControlRight');
    // German layout: the key labelled Z sits where US keyboards have Y.
    expect(steps([[DOWN, vk(0x5a, 0x15), 1, 0], [UP, vk(0x5a, 0x15), 1, 40]])).toBe('tap KeyY');
    expect(steps([[DOWN, vk(0x45, 0), 1, 0], [UP, vk(0x45, 0), 1, 40]])).toBe('tap KeyE');
  });
  test('a drag keeps its trail, a shaky click stays a click', () => {
    expect(steps([[LDOWN, 10, 10, 0], [MOVE, 50, 10, 20], [MOVE, 90, 10, 40], [LUP, 90, 10, 60]])).toBe('down left 10,10; wait 20; path 0:50:10 20:90:10; wait 20; up left 90,10');
    expect(steps([[RDOWN, 10, 10, 0], [MOVE, 11, 10, 20], [RUP, 12, 11, 60]])).toBe('click right 10,10');
  });
  test('a resting pointer splits a trail, and screens left of the main one work', () => {
    expect(steps([[MOVE, -500, -20, 0], [MOVE, -480, -20, 20], [MOVE, -400, 0, 2000], [MOVE, -390, 0, 2020], [MOVE, 5, 5, 9000]]))
      .toBe('path 0:-500:-20 20:-480:-20; wait 1980; path 0:-400:0 20:-390:0; wait 6980; move 5,5');
  });
  test('total time is kept', () => {
    const rows: Row[] = [];
    let t = 1000;
    for (let i = 0; i < 400; i++) rows.push([MOVE, i, i, (t += 3)]);
    for (let i = 0; i < 50; i++) rows.push([DOWN, E, 1, (t += 7)], [UP, E, 1, (t += 33)]);
    const total = read(rows).drafts[0]!.steps.reduce((n, s) => n + (s.type === 'wait' ? s.ms : s.type === 'key' ? s.holdMs : s.type === 'path' ? s.points.reduce((m, p) => m + p[0], 0) : 0), 0);
    expect(total).toBe(t - 1003);
  });
  test('keys held at the end are let go, stray releases at the start are dropped', () => {
    expect(steps([[UP, vk(0x11, 0x1d), 1, 0], [DOWN, E, 1, 100], [MOVE, 1, 1, 200]])).toBe('down KeyE; wait 100; move 1,1; up KeyE');
  });
  test('the Windows clock may wrap around', () => {
    expect(steps([[DOWN, E, 1, 0xffff_fff0], [UP, E, 1, 0x10], [DOWN, E, 1, 0x100], [UP, E, 1, 0x120]])).toBe('tap KeyE; wait 240; tap KeyE');
  });
  test('unsupported input is left out with a note', () => {
    const { drafts, notes } = read([[DOWN, vk(0xad, 0x20), 1, 0], [UP, vk(0xad, 0x20), 1, 9], [0x20b, 1, 1, 20], [0x20c, 1, 1, 30], [WHEEL, 5, 5, 40], [DOWN, E, 1, 50], [UP, E, 1, 60]]);
    expect(brief(drafts[0]!.steps)).toBe('tap KeyE');
    expect(notes).toEqual([expect.stringMatching(/Some keys/), expect.stringMatching(/side buttons/), expect.stringMatching(/Some scrolling/), expect.stringMatching(/Check the steps/)]);
  });
  test('everything else is refused', () => {
    const good: Row[] = [[DOWN, E, 1, 100], [UP, E, 1, 140]];
    const cases: Record<string, Uint8Array> = {
      'wrong length': rec(good).slice(0, 39),
      'unknown message': rec([...good, [0x999, 0, 0, 200]]),
      'time runs backwards': rec([[DOWN, E, 1, 500], [UP, E, 1, 100]]),
      'far off screen': rec([[MOVE, 5_000_000, 1, 100]]),
      text: new TextEncoder().encode('F1::Send hello world, this is a script!!'),
      zeros: new Uint8Array(200),
    };
    for (const [name, bytes] of Object.entries(cases)) {
      expect(importFile('a.rec', bytes), name).toEqual({ drafts: [], notes: ['This is not a TinyTask recording Frostkey can read.'] });
    }
    expect(importFile('a.rec', new Uint8Array()).notes).toEqual(['The file is empty.']);
  });
  test('an hour of movement stays within the limits', () => {
    const rows: Row[] = Array.from({ length: 400_000 }, (_, i) => [MOVE, i % 1900, (i * 7) % 1000, i * 9]);
    const started = performance.now();
    const { drafts } = read(rows);
    expect(performance.now() - started).toBeLessThan(4000);
    macroDraftSchema.parse(drafts[0]);
    expect(drafts[0]!.steps.reduce((n, s) => n + (s.type === 'path' ? s.points.length : 0), 0)).toBe(400_000);
  });
});
