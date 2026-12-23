import { describe, expect, it } from 'vitest';
import { framesFor, glide } from '../../src/main/engine/motion';
import { stepIds } from '../../src/main/engine/runner';
import { Stopped } from '../../src/main/engine/timeline';
import { durationOf } from '../../src/shared/macro';
import { macro, simulate, step } from './fakes';

const tap = (code: string, holdMs = 30) => step({ type: 'key', code, action: 'tap', holdMs });
const wait = (ms: number) => step({ type: 'wait', ms });

describe('glide', () => {
  it('ends exactly on the target and never goes back', () => {
    for (const [dx, dy] of [[317, -45], [1, 0], [0, 0], [-1919, 1079], [3, 900]] as const) {
      const points = glide(dx, dy, 60);
      expect(points).toHaveLength(60);
      expect(points.at(-1)).toEqual({ x: dx, y: dy });
      for (let i = 1; i < points.length; i++) {
        expect((points[i]!.x - points[i - 1]!.x) * Math.sign(dx)).toBeGreaterThanOrEqual(0);
        expect((points[i]!.y - points[i - 1]!.y) * Math.sign(dy)).toBeGreaterThanOrEqual(0);
      }
    }
  });
  it('runs at about 120 frames per second', () => {
    expect(framesFor(1000)).toBe(120);
    expect(framesFor(0)).toBe(1);
  });
  it('starts and ends gently', () => {
    const xs = glide(1000, 0, 100).map((p) => p.x);
    const first = xs[9]!;
    const middle = xs[54]! - xs[44]!;
    expect(first).toBeLessThan(middle / 2);
    expect(1000 - xs[89]!).toBeLessThan(middle / 2);
  });
});

describe('Runner', () => {
  it('keeps to the recorded times', () => {
    const { actions, elapsed } = simulate(macro([tap('KeyA', 40), wait(100), tap('KeyB', 20), wait(50)]));
    expect(actions).toEqual([
      { t: 0, what: 'KeyA down' }, { t: 40, what: 'KeyA up' }, { t: 140, what: 'KeyB down' }, { t: 160, what: 'KeyB up' },
    ]);
    expect(elapsed).toBe(210);
  });

  it('does not add up small delays over a long macro', () => {
    let n = 0;
    const steps = Array.from({ length: 500 }, () => [tap('KeyA', 10), wait(10)]).flat();
    const { actions, elapsed } = simulate(macro(steps), { late: () => (n++ % 3) * 0.9 });
    expect(Math.abs(elapsed - 10_000)).toBeLessThan(3);
    actions.forEach((a, i) => expect(Math.abs(a.t - i * 10)).toBeLessThan(3));
  });

  it('shifts the rest after a long hiccup instead of rushing', () => {
    let n = 0;
    const { actions } = simulate(macro([wait(100), tap('KeyW', 200), wait(100), tap('KeyE', 30)]), { late: () => (++n === 2 ? 80 : 0) });
    const [down, up] = actions;
    expect(down!.t).toBe(180);
    expect(up!.t - down!.t).toBeGreaterThanOrEqual(190);
  });

  it('never cuts a short hold by more than half', () => {
    const { actions } = simulate(macro([wait(20), tap('KeyA', 8)]), { late: () => 7 });
    expect(actions[1]!.t - actions[0]!.t).toBeGreaterThanOrEqual(4);
  });

  it('scales every delay with the speed', () => {
    const steps = [
      tap('KeyA', 40), wait(100), step({ type: 'text', text: 'hi', delayMs: 20 }),
      step({ type: 'path', points: [[0, 1, 1], [80, 2, 2]] }), step({ type: 'move', mode: 'absolute', x: 200, y: 200, durationMs: 400 }),
      step({ type: 'click', button: 'left', action: 'double', at: null, holdMs: 20 }),
    ];
    const total = durationOf(steps);
    for (const speed of [0.25, 1, 2, 4]) {
      const { elapsed } = simulate(macro(steps, { mode: 'times', times: 3, gapMs: 200, speed }));
      expect(Math.abs(elapsed - (3 * total + 400) / speed)).toBeLessThan(15);
    }
  });

  it('plays clicks at their position', () => {
    const { actions } = simulate(macro([
      step({ type: 'click', button: 'left', action: 'double', at: { x: 5, y: 6 }, holdMs: 20 }),
      step({ type: 'click', button: 'right', action: 'down', at: null, holdMs: 0 }),
      step({ type: 'click', button: 'right', action: 'up', at: { x: 9, y: 9 }, holdMs: 0 }),
    ]));
    expect(actions.map((a) => a.what)).toEqual([
      'to 5,6', 'left down', 'left up', 'left down', 'left up', 'right down', 'to 9,9', 'right up',
    ]);
    expect(actions[3]!.t - actions[2]!.t).toBeCloseTo(60, 0);
  });

  it('moves smoothly and exactly, both ways', () => {
    const abs = simulate(macro([step({ type: 'move', mode: 'absolute', x: 700, y: 40, durationMs: 500 })]));
    expect(abs.actions.at(-1)!.what).toBe('to 700,40');
    expect(abs.actions.length).toBeGreaterThan(50);
    expect(abs.actions.length).toBeLessThanOrEqual(60);
    const rel = simulate(macro([step({ type: 'move', mode: 'relative', x: -333, y: 77, durationMs: 500 })]));
    const sum = rel.actions.map((a) => a.what.slice(3).split(',').map(Number)).reduce((s, d) => [s[0]! + d[0]!, s[1]! + d[1]!], [0, 0]);
    expect(sum).toEqual([-333, 77]);
  });

  it('scrolls one notch at a time', () => {
    const { actions } = simulate(macro([step({ type: 'scroll', dx: 1, dy: -3 })]));
    expect(actions.map((a) => a.what)).toEqual(['wheel 0,-1', 'wheel 0,-1', 'wheel 0,-1', 'wheel 1,0']);
  });

  it('types line breaks and tabs as keys and keeps emoji whole', () => {
    const { actions } = simulate(macro([step({ type: 'text', text: 'a\r\nb\t👍', delayMs: 0 })]));
    expect(actions.map((a) => a.what)).toEqual(['type a', 'Enter down', 'Enter up', 'type b', 'Tab down', 'Tab up', 'type 👍']);
  });

  it('skips steps that are turned off, also inside repeats', () => {
    const { actions, steps } = simulate(macro([
      { ...tap('KeyA'), off: true },
      step({ type: 'repeat', times: 2, steps: [{ ...tap('KeyB'), off: true }, tap('KeyC')] }),
      step({ type: 'repeat', times: 1_000_000_000, steps: [{ ...tap('KeyD'), off: true }] }),
    ]));
    expect(actions.map((a) => a.what)).toEqual(['KeyC down', 'KeyC up', 'KeyC down', 'KeyC up']);
    expect(steps).toEqual([1, 3, 3, 4]);
  });

  it('reports steps by their place in stepIds', () => {
    const inner = tap('KeyB');
    const steps = [tap('KeyA'), step({ type: 'repeat', times: 1, steps: [inner] }), tap('KeyC')];
    const run = simulate(macro(steps));
    expect(run.steps.map((i) => stepIds(steps)[i])).toEqual([steps[0]!.id, steps[1]!.id, inner.id, steps[2]!.id]);
  });

  it('reports rounds and steady progress', () => {
    const { rounds, progress } = simulate(macro([tap('KeyA', 200), wait(800)], { mode: 'times', times: 2 }));
    expect(rounds).toEqual([1, 2]);
    const firstRound = progress.slice(0, progress.indexOf(1) + 1);
    expect(firstRound[0]).toBe(0);
    expect(firstRound.length).toBeGreaterThan(15);
    expect(firstRound).toEqual([...firstRound].sort((a, b) => a - b));
  });

  it('counts steps for progress when the macro takes no time', () => {
    const down = (code: string) => step({ type: 'key', code, action: 'up', holdMs: 0 });
    const { progress } = simulate(macro([down('KeyA'), step({ type: 'repeat', times: 2, steps: [down('KeyB')] }), down('KeyC')]));
    expect(progress).toEqual([0, 0.25, 0.5, 0.75, 1, 1]);
  });

  it('keeps an endless loop without waits to about one action per millisecond and stops it', () => {
    for (const steps of [
      [tap('KeyA', 0)], [wait(0)], [step({ type: 'text', text: '', delayMs: 0 })],
      [step({ type: 'move', mode: 'relative', x: 0, y: 0, durationMs: 0 })], [step({ type: 'scroll', dx: 0, dy: 0 })],
    ]) {
      const { actions, rounds, error } = simulate(macro(steps, { mode: 'until-stopped' }), { stopAt: 500 });
      expect(error).toBeInstanceOf(Stopped);
      expect(rounds.length).toBeLessThanOrEqual(502);
      expect(actions.length).toBeLessThanOrEqual(502);
    }
  });

  it('ends at once when there is nothing to do', () => {
    const { elapsed, error } = simulate(macro([{ ...tap('KeyA'), off: true }], { mode: 'until-stopped' }), { stopAt: 5000 });
    expect(error).toBeNull();
    expect(elapsed).toBe(0);
  });

  it('lets go of everything in reverse order when stopped', () => {
    const hold = (code: string) => step({ type: 'key', code, action: 'down', holdMs: 0 });
    const { released, held, error } = simulate(macro([
      hold('ControlLeft'), hold('KeyC'), step({ type: 'click', button: 'middle', action: 'down', at: null, holdMs: 0 }), tap('KeyW', 5000),
    ]), { stopAt: 300 });
    expect(error).toBeInstanceOf(Stopped);
    expect(released).toEqual(['KeyW up', 'middle up', 'KeyC up', 'ControlLeft up']);
    expect(held.every((h) => h <= 0)).toBe(true);
  });

  it('keeps note of a key the system refused to release', () => {
    let blocked = true;
    const run = simulate(macro([step({ type: 'key', code: 'KeyW', action: 'down', holdMs: 0 }), tap('KeyE')]), {
      fail: (what) => { if (blocked && what !== 'KeyW down') throw new Error('blocked'); },
    });
    expect((run.error as Error).message).toBe('blocked');
    expect(run.held.filter((h) => h > 0)).toHaveLength(2);
    blocked = false;
    run.input.releaseAll();
    expect(run.held.some((h) => h > 0)).toBe(false);
    expect(run.actions.map((a) => a.what)).toEqual(['KeyW down', 'KeyE up', 'KeyW up']);
  });

  it('ends with the message of a failed launch', () => {
    const { error, actions } = simulate(macro([step({ type: 'launch', appId: 'x' }), tap('KeyA')]), { launch: () => { throw new Error('That app is gone.'); } });
    expect((error as Error).message).toBe('That app is gone.');
    expect(actions.map((a) => a.what)).toEqual(['launch x']);
  });
});
