import { describe, expect, it } from 'vitest';
import type { Backend } from '../../src/main/engine/backend';
import { anyHeld, HELD_SLOTS, Input, recentKeys } from '../../src/main/engine/input';
import { keyByCode } from '../../src/shared/keys';

const CLOCK_RANGE = 0x7fffffff;

function setup(start = 5000) {
  let now = start;
  let blocked = false;
  const send = () => { if (blocked) throw new Error('blocked'); };
  const held = new Int32Array(new SharedArrayBuffer(HELD_SLOTS * 4));
  const input = new Input({ key: send, button: send } as unknown as Backend, held, () => now);
  return {
    held, input,
    press: (code: string, down: boolean) => input.key(keyByCode(code)!, down),
    recent: () => recentKeys(held, now).map((k) => k.code),
    pass: (ms: number) => { now = (now + ms) % CLOCK_RANGE; },
    block: (on: boolean) => { blocked = on; },
  };
}

describe('keys a macro is pressing', () => {
  it('counts a key while it is down, however long, and 150 ms more', () => {
    const { press, recent, pass } = setup();
    expect(recent()).toEqual([]);
    press('KeyE', true);
    pass(60_000);
    expect(recent()).toEqual(['KeyE']);
    press('KeyE', false);
    pass(150);
    expect(recent()).toEqual(['KeyE']);
    pass(1);
    expect(recent()).toEqual([]);
  });
  it('sees a tap of 0 ms, and only the keys of the macro', () => {
    const { press, recent, pass } = setup();
    for (let i = 0; i < 50; i++) {
      press('KeyE', true);
      press('KeyE', false);
      pass(20);
      expect(recent()).toEqual(['KeyE']);
    }
  });
  it('counts keys that are let go at the end of a run', () => {
    const { held, input, press, recent, pass } = setup();
    press('ShiftLeft', true);
    press('F6', true);
    input.button('left', true);
    pass(1000);
    input.releaseAll();
    expect(anyHeld(held)).toBe(false);
    expect(recent().sort()).toEqual(['F6', 'ShiftLeft']);
    pass(151);
    expect(recent()).toEqual([]);
  });
  it('keeps a key that the system refused to release', () => {
    const { held, input, press, recent, pass, block } = setup();
    press('KeyW', true);
    block(true);
    input.releaseAll();
    pass(1000);
    expect(anyHeld(held)).toBe(true);
    expect(recent()).toEqual(['KeyW']);
    block(false);
    input.releaseAll();
    expect(anyHeld(held)).toBe(false);
  });
  it('works at the start of the clock and when it starts over', () => {
    for (const start of [0, CLOCK_RANGE - 1, CLOCK_RANGE - 100]) {
      const { press, recent, pass } = setup(start);
      press('KeyE', true);
      press('KeyE', false);
      expect(recent()).toEqual(['KeyE']);
      pass(150);
      expect(recent()).toEqual(['KeyE']);
      pass(1);
      expect(recent()).toEqual([]);
    }
  });
});
