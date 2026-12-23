import { describe, expect, it } from 'vitest';
import { addEvent, createStamper, type MoveEvent, type RawEvent } from '../../src/main/engine/events';
import { toSteps, type ConvertOptions } from '../../src/main/engine/to-steps';
import { durationOf } from '../../src/shared/macro';
import type { Hotkey, Step } from '../../src/shared/types';

const NONE = { ctrl: false, alt: false, shift: false, meta: false };
const F7: Hotkey = { code: 'F7', ...NONE };
const F8: Hotkey = { code: 'F8', ...NONE };
const CTRL_ALT_R: Hotkey = { code: 'KeyR', ...NONE, ctrl: true, alt: true };

/** Writes events the way a person would describe them: "+KeyA", "-KeyA", "+left 5,5", "10,10", "wheel 0,1". */
function events(...script: [t: number, what: string][]): RawEvent[] {
  const down = new Set<string>();
  const xy = (s: string) => { const [x, y] = s.split(',').map(Number); return { x: x!, y: y! }; };
  return script.map(([t, what]): RawEvent => {
    const press = what[0] === '+';
    const [name = '', where = ''] = what.replace(/^[+-]/, '').split(' ');
    if (['left', 'right', 'middle'].includes(name)) return { t, kind: 'button', button: name as 'left', down: press, ...xy(where) };
    if (name === 'wheel') { const { x, y } = xy(where); return { t, kind: 'wheel', dx: x, dy: y }; }
    if (/^-?\d+,/.test(what)) return { t, kind: 'move', ...xy(what) };
    if (press) down.add(name); else down.delete(name);
    const has = (m: string) => down.has(`${m}Left`) || down.has(`${m}Right`);
    return { t, kind: 'key', code: name, name, down: press, mods: { ctrl: has('Control'), alt: has('Alt'), shift: has('Shift'), meta: has('Meta') } };
  });
}
const convert = (list: RawEvent[], options: Partial<ConvertOptions> = {}): Step[] =>
  toSteps(list, { endedAt: list.at(-1)?.t ?? 0, ignore: [F7, F8], heldBefore: [], ...options });
/** Short form for comparing. */
const brief = (steps: Step[]): string[] => steps.map((s) => {
  switch (s.type) {
    case 'key': return `${s.code} ${s.action}${s.action === 'tap' ? ` ${s.holdMs}` : ''}`;
    case 'click': return `${s.button} ${s.action} ${s.at?.x},${s.at?.y}${s.action === 'click' ? ` ${s.holdMs}` : ''}`;
    case 'wait': return `wait ${s.ms}`;
    case 'scroll': return `scroll ${s.dx},${s.dy}`;
    case 'path': return `path ${s.points.map((p) => p.join('/')).join(' ')}`;
    default: return s.type;
  }
});

describe('keys', () => {
  it('turns a press and release into one tap and gaps into waits', () => {
    expect(brief(convert(events([500, '+KeyA'], [540, '-KeyA'], [740, '+KeyB'], [800, '-KeyB'])))).toEqual(['KeyA tap 40', 'wait 200', 'KeyB tap 60']);
  });
  it('keeps overlapping keys as separate presses and releases', () => {
    expect(brief(convert(events([0, '+ShiftLeft'], [50, '+KeyE'], [90, '-KeyE'], [120, '-ShiftLeft'])))).toEqual([
      'ShiftLeft down', 'wait 50', 'KeyE tap 40', 'wait 30', 'ShiftLeft up',
    ]);
    expect(brief(convert(events([0, '+KeyA'], [30, '+KeyB'], [60, '-KeyA'], [90, '-KeyB'])))).toEqual([
      'KeyA down', 'wait 30', 'KeyB down', 'wait 30', 'KeyA up', 'wait 30', 'KeyB up',
    ]);
  });
  it('drops auto-repeat', () => {
    expect(brief(convert(events([0, '+KeyW'], [500, '+KeyW'], [530, '+KeyW'], [560, '+KeyW'], [600, '-KeyW'])))).toEqual(['KeyW tap 600']);
  });
  it('drops tiny gaps without losing their time', () => {
    const list = events(...Array.from({ length: 200 }, (_, i): [number, string][] => [[i * 13.4, '+KeyA'], [i * 13.4 + 10, '-KeyA']]).flat());
    const steps = convert(list);
    expect(steps.every((s) => s.type !== 'wait' || s.ms >= 5)).toBe(true);
    expect(Math.abs(durationOf(steps) - list.at(-1)!.t)).toBeLessThanOrEqual(5);
  });
  it('releases what is still held at the end, last pressed first', () => {
    expect(brief(convert(events([0, '+KeyW']), { endedAt: 2000 }))).toEqual(['KeyW tap 2000']);
    expect(brief(convert(events([0, '+KeyW'], [100, '+KeyD'], [200, '+left 5,5']), { endedAt: 1000 }))).toEqual([
      'KeyW down', 'wait 100', 'KeyD down', 'wait 100', 'left click 5,5 800', 'KeyD up', 'KeyW up',
    ]);
  });
  it('ignores a release whose press came before the recording', () => {
    expect(brief(convert(events([0, '-Enter'], [5, '-left 3,3'], [100, '+KeyA'], [140, '-KeyA'])))).toEqual(['KeyA tap 40']);
  });
});

describe('control hotkeys', () => {
  it('leaves out the release of the key that started and the press that ends the recording', () => {
    expect(brief(convert(events([10, '-F7'], [300, '+KeyA'], [340, '-KeyA'], [900, '+F7'])))).toEqual(['KeyA tap 40']);
    expect(brief(convert(events([300, '+KeyA'], [340, '-KeyA'], [900, '+F8'], [950, '-F8'])))).toEqual(['KeyA tap 40']);
  });
  it('leaves out a hotkey that is still held and repeating when the recording starts', () => {
    const list = events([10, '+KeyR'], [40, '+KeyR'], [60, '-ControlLeft'], [70, '+KeyR'], [80, '-KeyR'], [90, '-AltLeft'], [300, '+KeyR'], [340, '-KeyR']);
    expect(brief(convert(list, { ignore: [CTRL_ALT_R], heldBefore: ['ControlLeft', 'AltLeft', 'KeyR'] }))).toEqual(['KeyR tap 40']);
  });
  it('leaves out the modifiers that were held only for the hotkey', () => {
    const list = events([0, '+KeyA'], [40, '-KeyA'], [500, '+ControlLeft'], [550, '+AltLeft'], [600, '+KeyR']);
    expect(brief(convert(list, { ignore: [CTRL_ALT_R] }))).toEqual(['KeyA tap 40']);
  });
  it('leaves out those modifiers even when the hotkey itself did not arrive in time', () => {
    const list = events([0, '+KeyA'], [40, '-KeyA'], [500, '+ControlLeft'], [550, '+AltRight']);
    expect(brief(convert(list, { ignore: [CTRL_ALT_R] }))).toEqual(['KeyA tap 40']);
  });
  it('keeps modifiers that were used for something else', () => {
    const list = events([0, '+ControlLeft'], [50, '+KeyC'], [90, '-KeyC'], [300, '+AltLeft'], [350, '+KeyR'], [400, '-KeyR']);
    expect(brief(convert(list, { ignore: [CTRL_ALT_R], endedAt: 400 }))).toEqual([
      'ControlLeft down', 'wait 50', 'KeyC tap 40', 'wait 310', 'ControlLeft up',
    ]);
    const click = events([0, '+ControlLeft'], [50, '+left 5,5'], [90, '-left 5,5'], [300, '+ShiftLeft']);
    expect(brief(convert(click, { endedAt: 400 }))).toEqual([
      'ControlLeft down', 'wait 50', 'left click 5,5 40', 'wait 210', 'ShiftLeft tap 100', 'ControlLeft up',
    ]);
  });
  it('records the same key with other modifiers, because that is not the hotkey', () => {
    expect(brief(convert(events([0, '+ShiftLeft'], [30, '+F7'], [60, '-F7'], [90, '-ShiftLeft'])))).toEqual([
      'ShiftLeft down', 'wait 30', 'F7 tap 30', 'wait 30', 'ShiftLeft up',
    ]);
  });
  it('matches hotkeys by name and records by position', () => {
    // On a French keyboard the key at KeyQ is labelled A.
    const key = (t: number, code: string, name: string, down: boolean, ctrl: boolean): RawEvent => ({ t, kind: 'key', code, name, down, mods: { ...NONE, ctrl } });
    const list = [key(0, 'KeyQ', 'KeyA', true, false), key(40, 'KeyQ', 'KeyA', false, false), key(90, 'ControlLeft', 'ControlLeft', true, true), key(140, 'KeyQ', 'KeyA', true, true)];
    expect(brief(convert(list, { ignore: [{ ...NONE, code: 'KeyA', ctrl: true }] }))).toEqual(['KeyQ tap 40']);
  });
});

describe('mouse', () => {
  it('turns press and release at nearly the same spot into a click', () => {
    expect(brief(convert(events([0, '+left 10,20'], [30, '11,21'], [80, '-left 12,20'])))).toEqual(['left click 10,20 80']);
  });
  it('leaves two quick clicks as they are', () => {
    expect(brief(convert(events([0, '+left 10,20'], [50, '-left 10,20'], [140, '+left 10,20'], [200, '-left 10,20'])))).toEqual([
      'left click 10,20 50', 'wait 90', 'left click 10,20 60',
    ]);
  });
  it('keeps drags as down, path, up', () => {
    expect(brief(convert(events([0, '+left 10,10'], [20, '30,10'], [40, '60,10'], [100, '-left 60,10'])))).toEqual([
      'left down 10,10', 'wait 20', 'path 0/30/10 20/60/10', 'wait 60', 'left up 60,10',
    ]);
    const there_and_back = events([0, '+left 10,10'], [20, '90,10'], [40, '10,10'], [100, '-left 10,10']);
    expect(brief(convert(there_and_back))).toEqual(['left down 10,10', 'wait 20', 'path 0/90/10 20/10/10', 'wait 60', 'left up 10,10']);
  });
  it('keeps positions of drags without a trail', () => {
    expect(brief(convert(events([0, '+left 10,10'], [100, '-left 60,10'])))).toEqual(['left down 10,10', 'wait 100', 'left up 60,10']);
  });
  it('does not count the time inside a trail twice', () => {
    const list = events([0, '+KeyA'], [40, '-KeyA'], [100, '0,0'], [110, '10,0'], [121, '20,0'], [150, '+left 20,0'], [180, '-left 20,0'], [280, '+KeyB'], [300, '-KeyB']);
    const steps = convert(list);
    expect(brief(steps)).toEqual(['KeyA tap 40', 'wait 60', 'path 0/0/0 10/10/0 11/20/0', 'wait 29', 'left click 20,0 30', 'wait 100', 'KeyB tap 20']);
    expect(durationOf(steps)).toBe(300);
  });
  it('splits a trail at a longer pause', () => {
    expect(brief(convert(events([0, '0,0'], [10, '10,0'], [900, '30,0'], [910, '40,0'])))).toEqual(['path 0/0/0 10/10/0', 'wait 890', 'path 0/30/0 10/40/0']);
  });
  it('does not let a shaking mouse split taps and scrolls', () => {
    const list = events([0, '50,50'], [50, '+KeyA'], [60, '51,50'], [90, '-KeyA'], [200, 'wheel 0,1'], [210, '50,50'], [230, 'wheel 0,1']);
    expect(brief(convert(list))).toEqual(['path 0/50/50', 'wait 50', 'KeyA tap 40', 'wait 110', 'scroll 0,2']);
  });
  it('merges wheel notches in one direction', () => {
    const list = events([0, 'wheel 0,1'], [30, 'wheel 0,1'], [60, 'wheel 0,1'], [90, 'wheel 0,-1'], [120, 'wheel 1,0'], [900, 'wheel 1,0'], [1000, '+KeyA'], [1010, '-KeyA']);
    const steps = convert(list);
    expect(brief(steps)).toEqual(['scroll 0,3', 'wait 90', 'scroll 0,-1', 'wait 30', 'scroll 1,0', 'wait 780', 'scroll 1,0', 'wait 100', 'KeyA tap 10']);
    expect(durationOf(steps)).toBe(1010);
  });
});

describe('ending on our own button', () => {
  const ignoreRegion = { x: 500, y: 0, width: 100, height: 40 };
  it('drops the click and the way there', () => {
    const list = events([0, '+KeyA'], [40, '-KeyA'], [100, '100,100'], [200, '300,50'], [300, '540,20'], [400, '+left 540,20'], [460, '-left 540,20'], [470, '541,20']);
    expect(brief(convert(list, { ignoreRegion }))).toEqual(['KeyA tap 40']);
  });
  it('keeps earlier clicks inside the region and everything when the end was elsewhere', () => {
    const list = events([0, '+left 540,20'], [40, '-left 540,20'], [100, '+left 10,10'], [140, '-left 10,10']);
    expect(brief(convert(list, { ignoreRegion }))).toEqual(['left click 540,20 40', 'wait 60', 'left click 10,10 40']);
    const again = events([0, '+left 540,20'], [40, '-left 540,20'], [100, '+left 540,20'], [140, '-left 540,20']);
    expect(brief(convert(again, { ignoreRegion }))).toEqual(['left click 540,20 40']);
  });
  it('drops the key that pressed the button', () => {
    const list = events([0, '+KeyA'], [40, '-KeyA'], [100, '+KeyW'], [200, '+Enter'], [230, '-KeyW'], [260, '-Enter']);
    expect(brief(convert(list, { ignoreRegion }))).toEqual(['KeyA tap 40', 'wait 60', 'KeyW tap 130']);
    expect(brief(convert(events([0, '+Enter'], [40, '-Enter']), {}))).toEqual(['Enter tap 40']);
  });
  it('still releases keys that were held meanwhile', () => {
    const list = events([0, '+KeyW'], [500, '300,50'], [600, '540,20'], [700, '+left 540,20'], [750, '-left 540,20']);
    expect(brief(convert(list, { ignoreRegion, endedAt: 800 }))).toEqual(['KeyW tap 500']);
    const released = events([0, '+KeyW'], [500, '300,50'], [600, '540,20'], [700, '+left 540,20'], [720, '-KeyW'], [750, '-left 540,20']);
    expect(brief(convert(released, { ignoreRegion, endedAt: 800 }))).toEqual(['KeyW tap 720']);
  });
  it('keeps the movement before the last pause when only movement was recorded', () => {
    const list = events([0, '0,0'], [100, '50,50'], [1000, '200,50'], [1100, '540,20'], [1200, '+left 540,20'], [1250, '-left 540,20']);
    expect(brief(convert(list, { ignoreRegion }))).toEqual(['path 0/0/0 100/50/50']);
  });
});

describe('addEvent', () => {
  const record = (list: RawEvent[]) => list.reduce<RawEvent[]>((all, e) => { addEvent(all, e); return all; }, []);
  it('thins out fast mice and keeps the last point before a click', () => {
    const moves = Array.from({ length: 1000 }, (_, i): RawEvent => ({ t: i, kind: 'move', x: i * 2, y: 0 }));
    const kept = record([...moves, { t: 1001, kind: 'button', button: 'left', down: true, x: 1998, y: 0 }]);
    expect(kept.length).toBeGreaterThan(100);
    expect(kept.length).toBeLessThan(130);
    expect(kept.at(-2)).toEqual(moves.at(-1));
    const gaps = kept.slice(1, -2).map((e, i) => e.t - kept[i]!.t);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(8);
  });
  it('keeps the place where the mouse rested', () => {
    const kept = record([[0, 0], [2, 40], [4, 80], [2000, 90], [2002, 95]].map(([t, x]): RawEvent => ({ t: t!, kind: 'move', x: x!, y: 0 }))) as MoveEvent[];
    expect(kept.map((e) => [e.t, e.x])).toEqual([[0, 0], [4, 80], [2000, 90], [2002, 95]]);
  });
});

describe('createStamper', () => {
  it('corrects late arrivals with a coarse system clock', () => {
    const timeOf = createStamper(16);
    const errors: number[] = [];
    for (let real = 0; real < 5000; real += 7) {
      const busy = real % 700 < 14 ? 60 : 0.3;
      errors.push(Math.abs(timeOf(real + busy, Math.floor((real + 123_456) / 15.625) * 15.625) - real));
    }
    expect(Math.max(...errors.slice(20))).toBeLessThanOrEqual(17);
    expect(errors.filter((e) => e > 1).length).toBeLessThan(errors.length * 0.05);
  });
  it('recovers when the system clock wraps around or an app sends a wrong stamp', () => {
    const timeOf = createStamper(1);
    expect(timeOf(1000, 4_294_967_290)).toBe(1000);
    expect(timeOf(1010, 4)).toBe(1010);
    expect(timeOf(1020, 14)).toBe(1020);
    expect(timeOf(1030, 9_000_000)).toBe(1030);
    expect(timeOf(1040, 34)).toBe(1040);
    expect(timeOf(1100, 44)).toBeLessThan(1055);
  });
  it('never goes back in time', () => {
    const timeOf = createStamper(1);
    let last = -Infinity;
    for (let i = 0; i < 1000; i++) {
      const t = timeOf(i * 3 + (i % 50 === 0 ? 40 : 0), i * 3);
      expect(t).toBeGreaterThanOrEqual(last);
      last = t;
    }
  });
});
