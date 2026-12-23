import { describe, expect, it } from 'vitest';
import { UiohookKey } from 'uiohook-napi';
import { LAYOUT_KEYS_BY_HOOK, triggers, virtualKey } from '../../src/main/engine/virtual-keys';
import { toAbsolute } from '../../src/main/engine/win32';
import { KEYS, keyByCode, keyByHook } from '../../src/shared/keys';

describe('key table', () => {
  it('agrees with the keycodes of the recording library', () => {
    const alias: Record<string, string> = { CtrlRight: 'ControlRight', Ctrl: 'ControlLeft', Alt: 'AltLeft', Shift: 'ShiftLeft', Meta: 'MetaLeft' };
    let compared = 0;
    for (const [name, hook] of Object.entries(UiohookKey)) {
      const code = alias[name] ?? (/^[A-Z]$/.test(name) ? `Key${name}` : /^\d$/.test(name) ? `Digit${name}` : name);
      const key = KEYS.find((k) => k.code === code);
      if (!key) continue;
      compared++;
      expect([code, key.hook]).toEqual([code, hook]);
    }
    expect(compared).toBeGreaterThan(95);
  });
  it('knows numpad keys with Num Lock off', () => {
    const navigation = { NumpadHome: 'Numpad7', NumpadArrowUp: 'Numpad8', NumpadPageUp: 'Numpad9', NumpadArrowLeft: 'Numpad4', NumpadArrowRight: 'Numpad6', NumpadEnd: 'Numpad1', NumpadArrowDown: 'Numpad2', NumpadPageDown: 'Numpad3', NumpadInsert: 'Numpad0', NumpadDelete: 'NumpadDecimal' } as const;
    for (const [name, code] of Object.entries(navigation)) expect(keyByHook(UiohookKey[name as keyof typeof navigation])?.code).toBe(code);
  });
  it('has a virtual key for every key and no duplicate codes', () => {
    expect(KEYS.filter((k) => virtualKey(k.code) === undefined)).toEqual([]);
    for (const field of ['code', 'hook', 'evdev'] as const) expect(new Set(KEYS.map((k) => k[field])).size).toBe(KEYS.length);
    expect(LAYOUT_KEYS_BY_HOOK.size).toBe(49);
  });
});

describe('which key sets off which hotkey', () => {
  /** Virtual keys by scan code: letters of the layout, and the numpad as Windows lists it. */
  const layout = (letters: Record<string, string>) => (scan: number) => {
    const key = KEYS.find((k) => k.scan === scan && !k.ext)!;
    const navigation: Record<string, string> = { Numpad8: 'ArrowUp', NumpadDecimal: 'Delete' };
    return virtualKey(letters[key.code] ?? navigation[key.code] ?? key.code)!;
  };
  const us = layout({});
  const azerty = layout({ KeyQ: 'KeyA', KeyA: 'KeyQ', KeyW: 'KeyZ', KeyZ: 'KeyW', Semicolon: 'KeyM', KeyM: 'Comma' });
  const qwertz = layout({ KeyY: 'KeyZ', KeyZ: 'KeyY' });
  const setOffBy = (hotkey: string, at: (scan: number) => number) =>
    KEYS.filter((k) => triggers(k, keyByCode(hotkey)!, at)).map((k) => k.code);

  it('is the key itself on a US keyboard', () => {
    for (const code of ['KeyW', 'KeyZ', 'Digit1', 'Slash', 'F6', 'Space', 'NumpadDivide', 'ArrowLeft']) expect(setOffBy(code, us)).toEqual([code]);
  });
  it('follows the printed letter on AZERTY and QWERTZ', () => {
    expect(setOffBy('KeyZ', azerty)).toEqual(['KeyW']);
    expect(setOffBy('KeyW', azerty)).toEqual(['KeyZ']);
    expect(setOffBy('KeyM', azerty)).toEqual(['Semicolon']);
    expect(setOffBy('KeyE', azerty)).toEqual(['KeyE']);
    expect(setOffBy('KeyZ', qwertz)).toEqual(['KeyY']);
    expect(setOffBy('F6', azerty)).toEqual(['F6']);
  });
  it('knows keys that count as another one', () => {
    expect(setOffBy('Enter', us).sort()).toEqual(['Enter', 'NumpadEnter']);
    expect(setOffBy('ArrowUp', us).sort()).toEqual(['ArrowUp', 'Numpad8']);
    expect(setOffBy('Numpad8', us)).toEqual(['Numpad8']);
    expect(setOffBy('Delete', us).sort()).toEqual(['Delete', 'NumpadDecimal']);
  });
});

describe('toAbsolute', () => {
  it('lands on the exact pixel for every position, however Windows rounds', () => {
    for (const [origin, size] of [[0, 1920], [0, 1080], [-1920, 3840], [-2560, 6400], [0, 7680], [-1440, 11520], [0, 1], [0, 800]] as const) {
      for (let pixel = origin; pixel < origin + size; pixel++) {
        const sent = toAbsolute(pixel, origin, size);
        expect(sent).toBeLessThanOrEqual(65535);
        if (Math.floor((sent * size) / 65536) + origin !== pixel || Math.round((sent * (size - 1)) / 65535) + origin !== pixel) {
          throw new Error(`${pixel} of ${size} from ${origin} missed`);
        }
      }
    }
  });
  it('stays on the screen', () => {
    expect(toAbsolute(-50, 0, 1920)).toBe(toAbsolute(0, 0, 1920));
    expect(toAbsolute(5000, 0, 1920)).toBe(toAbsolute(1919, 0, 1920));
  });
});
