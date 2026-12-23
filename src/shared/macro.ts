import { KEYS, MODIFIER_CODES, keyByCode, keyLabel } from './keys';
import type { Hotkey, Macro, Playback, Settings, Step } from './types';

export const DEFAULT_PLAYBACK: Playback = { mode: 'once', times: 5, speed: 1, gapMs: 0 };

export const DEFAULT_SETTINGS: Settings = {
  hotkeysOn: true,
  recordHotkey: { code: 'F7', ctrl: false, alt: false, shift: false, meta: false },
  stopHotkey: { code: 'F8', ctrl: false, alt: false, shift: false, meta: false },
  recordMouseMoves: true,
  recordCountdown: 3,
  playCountdown: 2,
  overlay: true,
  christmas: false,
  reduceMotion: false,
  launchAtLogin: false,
  closeToTray: false,
  mcpOn: true,
  claudeRuns: 'ask',
};

/**
 * Whether the person still has to look at what is in a macro before its hotkey works. What Claude
 * writes is always marked, but only waits while Claude has to ask.
 */
export const needsLook = (m: Pick<Macro, 'unconfirmed'>, s: Pick<Settings, 'claudeRuns'>): boolean =>
  m.unconfirmed === 'import' || (m.unconfirmed === 'claude' && s.claudeRuns === 'ask');

export const newId = (): string => globalThis.crypto.randomUUID();

/** Length of one round at 1x speed, in milliseconds. Launch steps count as instant. */
export function durationOf(steps: readonly Step[]): number {
  let total = 0;
  for (const s of steps) {
    if (s.off) continue;
    switch (s.type) {
      case 'key': total += s.action === 'tap' ? s.holdMs : 0; break;
      case 'text': total += [...s.text].length * s.delayMs; break;
      case 'click':
        // A double click is press, release, short pause, press, release.
        total += s.action === 'click' ? s.holdMs : s.action === 'double' ? s.holdMs * 2 + DOUBLE_CLICK_GAP_MS : 0;
        break;
      case 'move': total += s.durationMs; break;
      case 'path': for (const p of s.points) total += p[0]; break;
      case 'wait': total += s.ms; break;
      case 'repeat': total += s.times * durationOf(s.steps); break;
      case 'scroll': case 'launch': break;
    }
  }
  return total;
}
export const DOUBLE_CLICK_GAP_MS = 60;

export function countSteps(steps: readonly Step[]): number {
  return steps.reduce((n, s) => n + 1 + (s.type === 'repeat' ? countSteps(s.steps) : 0), 0);
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${+(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const both = (big: string, small: number, unit: string) => (small ? `${big} ${small} ${unit}` : big);
  return m < 60 ? both(`${m} min`, s, 's') : both(`${Math.floor(m / 60)} h`, m % 60, 'min');
}

export function hotkeyLabel(h: Hotkey): string {
  const parts: string[] = [];
  if (h.ctrl) parts.push('Ctrl');
  if (h.alt) parts.push('Alt');
  if (h.shift) parts.push('Shift');
  if (h.meta) parts.push('Win');
  parts.push(keyLabel(h.code));
  return parts.join(' + ');
}

export const sameHotkey = (a: Hotkey | null, b: Hotkey | null): boolean =>
  !!a && !!b && a.code === b.code && a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift && a.meta === b.meta;

/** Electron accelerator, or null when the key cannot be a global hotkey. */
export function toAccelerator(h: Hotkey): string | null {
  const key = keyByCode(h.code)?.accel;
  if (!key) return null;
  const parts: string[] = [];
  if (h.ctrl) parts.push('Control');
  if (h.alt) parts.push('Alt');
  if (h.shift) parts.push('Shift');
  if (h.meta) parts.push('Super');
  parts.push(key);
  return parts.join('+');
}

/** Keys that do nothing while typing, so they are safe as a hotkey on their own. */
const SAFE_ALONE = new Set([
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'Insert', 'ScrollLock',
]);

/** Together with Ctrl. A macro on one of these would take it away from every other app. */
const EVERYDAY_WITH_CTRL = new Set([...'ACFNOPSTVWXYZ'].map((c) => `Key${c}`));
const EVERYDAY_WITH_ALT = new Set(['Tab', 'F4', 'Escape', 'Space']);

/** Why a hotkey cannot be used, or null when it is fine. */
export function hotkeyProblem(h: Hotkey, macros: readonly Macro[], settings: Settings, selfId?: string): string | null {
  if (MODIFIER_CODES.has(h.code)) return 'Add a key to go with that modifier.';
  if (!toAccelerator(h)) return `${keyLabel(h.code)} can't be used as a hotkey.`;
  if (!h.ctrl && !h.alt && !h.meta && !SAFE_ALONE.has(h.code)) {
    return `${keyLabel(h.code)} on its own would block normal typing. Add Ctrl or Alt.`;
  }
  if (h.meta) return 'Windows keeps Win shortcuts for itself. Use Ctrl or Alt.';
  if ((h.ctrl && !h.alt && !h.shift && EVERYDAY_WITH_CTRL.has(h.code)) || (h.alt && !h.ctrl && !h.shift && EVERYDAY_WITH_ALT.has(h.code))) {
    return `${hotkeyLabel(h)} is a shortcut every app uses. Pick another one.`;
  }
  if (sameHotkey(h, settings.recordHotkey) && selfId !== 'record') return 'Already used to start and stop recording.';
  if (sameHotkey(h, settings.stopHotkey) && selfId !== 'stop') return 'Already used as the stop key.';
  const other = macros.find((m) => m.id !== selfId && sameHotkey(m.hotkey, h));
  return other ? `Already used by "${other.name}".` : null;
}

export const isKnownKey = (code: string): boolean => KEYS.some((k) => k.code === code);
