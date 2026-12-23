import { useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { MODIFIER_CODES, keyByCode } from '../../shared/keys';
import { hotkeyLabel, hotkeyProblem } from '../../shared/macro';
import type { Hotkey } from '../../shared/types';
import { getApp } from '../lib/state';
import { Icon, type IconName } from './Icon';

export function IconButton({ icon, label, size = 20, className = '', ...rest }:
  { icon: IconName; label: string; size?: number } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'>) {
  return (
    <button type="button" className={`icon-button ${className}`} aria-label={label} title={label} {...rest}>
      <Icon name={icon} size={size} />
    </button>
  );
}

export function Pill({ icon, children, className = '', ...rest }: { icon?: IconName } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={`pill card ${className}`} {...rest}>
      {icon && <Icon name={icon} size={17} />}
      <span>{children}</span>
    </button>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className="switch" onClick={() => onChange(!checked)}>
      <span className="switch-knob" />
    </button>
  );
}

export function Choice<T extends string>({ value, options, onChange, label }:
  { value: T; options: readonly { value: T; label: string }[]; onChange: (value: T) => void; label: string }) {
  const at = Math.max(0, options.findIndex((o) => o.value === value));
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (at + step + options.length) % options.length;
    onChange(options[next]!.value);
    (e.currentTarget.children[next + 1] as HTMLElement).focus();
  };
  return (
    <div className="choice card" role="radiogroup" aria-label={label} onKeyDown={onKeyDown} style={{ '--n': options.length, '--at': at } as CSSProperties}>
      <span className="choice-knob card" />
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} tabIndex={o.value === value ? 0 : -1} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Times can be typed the way people say them: 2s, 500 ms, 1.5 min. */
const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, sec: 1000, m: 60_000, min: 60_000, h: 3_600_000 };
export function readNumber(text: string, unit?: string): number | null {
  const parts = /^([-+]?(?:\d+(?:[.,]\d*)?|[.,]\d+))\s*([a-z]*)$/i.exec(text.trim());
  if (!parts) return null;
  const n = Number(parts[1]!.replace(',', '.'));
  const typed = parts[2]!.toLowerCase();
  if (!typed || typed === unit) return n;
  const from = UNIT_MS[typed];
  const to = unit && UNIT_MS[unit];
  return from && to ? (n * from) / to : null;
}

export function NumberField({ label, value, onChange, min, max, step = 1, suffix, integer = true }:
  { label: string; value: number; onChange: (value: number) => void; min: number; max: number; step?: number; suffix?: string; integer?: boolean }) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (text: string) => {
    setDraft(null);
    const n = readNumber(text, suffix);
    if (n === null) return;
    const next = Math.min(max, Math.max(min, integer ? Math.round(n) : n));
    if (next !== value) onChange(next);
  };
  const nudge = (by: number) => commit(String(+(((draft === null ? null : readNumber(draft, suffix)) ?? value) + by).toFixed(3)));
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="number card">
        <input
          id={id} inputMode="decimal" value={draft ?? String(value)}
          // Nothing typed yet, so Ctrl+Z belongs to the editor.
          data-clean={draft === null || undefined}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit(e.currentTarget.value);
            else if (e.key === 'Escape' && draft !== null) { e.stopPropagation(); setDraft(null); }
            else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); nudge((e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1)); }
          }}
        />
        {suffix && <span className="suffix">{suffix}</span>}
        <button type="button" tabIndex={-1} aria-label={`Less ${label.toLowerCase()}`} onClick={() => nudge(-step)}><Icon name="minus" size={14} /></button>
        <button type="button" tabIndex={-1} aria-label={`More ${label.toLowerCase()}`} onClick={() => nudge(step)}><Icon name="plus" size={14} /></button>
      </div>
    </div>
  );
}

export function Slider({ label, value, min, max, step, format, onChange }:
  { label: string; value: number; min: number; max: number; step: number; format: (v: number) => string; onChange: (v: number) => void }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}<output>{format(value)}</output></label>
      <input id={id} type="range" min={min} max={max} step={step} value={value} style={{ '--fill': `${((value - min) / (max - min)) * 100}%` } as CSSProperties} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

/** Calls back with the next key press while active. Global hotkeys are paused so they can be captured too. */
function useKeyCapture(active: boolean, onKey: (e: globalThis.KeyboardEvent) => void): void {
  const handler = useRef(onKey);
  handler.current = onKey;
  useEffect(() => {
    if (!active) return;
    void window.frostkey.setCapturing(true);
    const down = (e: globalThis.KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) handler.current(e);
    };
    window.addEventListener('keydown', down, true);
    return () => {
      window.removeEventListener('keydown', down, true);
      void window.frostkey.setCapturing(false);
    };
  }, [active]);
}

/**
 * Windows finds a hotkey by the letter printed on the key, not by where the key sits, so on a
 * French keyboard the key marked Z has to be stored as Z.
 */
let printed: ReadonlyMap<string, string> | null = null;
void (navigator as { keyboard?: { getLayoutMap?: () => Promise<ReadonlyMap<string, string>> } }).keyboard?.getLayoutMap?.().then((map) => { printed = map; }, () => undefined);
function hotkeyCode(e: globalThis.KeyboardEvent): string {
  if (!/^(Key|Semicolon|Comma|Quote|Bracket|Minus|Equal|Slash|Period|Backslash)/.test(e.code)) return e.code;
  const letter = [printed?.get(e.code), e.key].find((k) => k && /^[a-z]$/i.test(k));
  return letter ? `Key${letter.toUpperCase()}` : e.code;
}

export function HotkeyField({ label, value, selfId, onChange, clearable }:
  { label: string; value: Hotkey | null; selfId: string; onChange: (hotkey: Hotkey | null) => void; clearable?: boolean }) {
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  useKeyCapture(listening, (e) => {
    if (e.code === 'Escape' && !e.ctrlKey && !e.altKey) return setListening(false);
    if (MODIFIER_CODES.has(e.code)) return;
    const code = hotkeyCode(e);
    const hotkey: Hotkey = { code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey };
    const { macros, settings } = getApp();
    const reason = keyByCode(code) ? hotkeyProblem(hotkey, macros, settings, selfId) : 'That key is not supported.';
    setProblem(reason);
    if (reason) return;
    setListening(false);
    onChange(hotkey);
  });
  return (
    <div className="field">
      <span className="field-label" id={`${selfId}-hotkey`}>{label}</span>
      <div className={`hotkey card ${listening ? 'is-listening' : ''}`}>
        <button
          ref={button} type="button" aria-labelledby={`${selfId}-hotkey ${selfId}-hotkey-value`}
          onClick={() => { setProblem(null); setListening((on) => !on); }}
          onBlur={() => setListening(false)}
        >
          <span id={`${selfId}-hotkey-value`}>{listening ? <>Press keys… <small>Esc cancels</small></> : value ? hotkeyLabel(value) : 'Click to set'}</span>
        </button>
        {clearable && value && !listening && <IconButton icon="close" size={15} label="Remove hotkey" onClick={() => { setProblem(null); onChange(null); button.current?.focus(); }} />}
      </div>
      {problem && <p className="field-error" role="alert">{problem}</p>}
    </div>
  );
}

export function KeyCapture({ onKey, autoStart }: { onKey: (code: string) => void; autoStart: boolean }) {
  const [listening, setListening] = useState(autoStart);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (autoStart) button.current?.focus(); }, [autoStart]);
  useKeyCapture(listening, (e) => {
    if (!keyByCode(e.code)) return;
    setListening(false);
    onKey(e.code);
  });
  return (
    <button
      ref={button} type="button" className={`capture card ${listening ? 'is-listening' : ''}`}
      onClick={() => setListening((on) => !on)} onBlur={() => setListening(false)}
    >
      <Icon name="key" size={18} />{listening ? <span>Press any key… <small>Click to cancel</small></span> : 'Change key'}
    </button>
  );
}

export interface MenuItem { label: string; icon?: IconName; danger?: boolean; disabled?: boolean; run: () => void }
export function Menu({ trigger, items, align = 'left', side = 'down', defaultOpen = false }:
  { trigger: (props: { onClick: () => void; 'aria-expanded': boolean; 'aria-haspopup': 'menu' }) => ReactNode; items: MenuItem[]; align?: 'left' | 'right'; side?: 'up' | 'down'; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const focusTrigger = () => root.current?.querySelector('button')?.focus();
  // Shown above everything else, so a list that scrolls or fades out cannot cut it off.
  useLayoutEffect(() => {
    const menu = list.current;
    if (!open || !menu) return;
    menu.showPopover();
    const at = root.current!.firstElementChild!.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = menu;
    const below = at.bottom + 8;
    const above = at.top - h - (side === 'up' ? 14 : 8);
    const top = side === 'up' ? (above >= 8 ? above : below) : below + h <= innerHeight - 8 ? below : above;
    menu.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, align === 'right' ? at.right - w : at.left))}px`;
    menu.style.top = `${Math.max(8, Math.min(innerHeight - h - 8, top))}px`;
    menu.querySelector<HTMLElement>('button:enabled')?.focus({ preventScroll: true });
    const close = () => setOpen(false);
    const away = (e: Event) => { if (!root.current?.contains(e.target as Node)) close(); };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [open, align, side]);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!open) return;
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      focusTrigger();
      return;
    }
    const all = [...list.current!.querySelectorAll<HTMLElement>('button:enabled')];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? at - 1 + (at < 0 ? 1 : 0) : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    all[(next + all.length) % all.length]?.focus();
  };
  return (
    <div className="menu-root" ref={root} onKeyDown={onKeyDown}>
      {trigger({ onClick: () => setOpen((o) => !o), 'aria-expanded': open, 'aria-haspopup': 'menu' })}
      {open && (
        <div className="menu popover" role="menu" ref={list} popover="manual">
          {items.map((i) => (
            <button
              key={i.label} type="button" role="menuitem" tabIndex={-1} disabled={i.disabled} className={i.danger ? 'is-danger' : ''}
              // Back to the button first, so that is where a dialog the item opens returns to.
              onClick={(e) => { e.stopPropagation(); setOpen(false); focusTrigger(); i.run(); }}
            >
              {i.icon && <Icon name={i.icon} size={17} />}{i.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Makes a dialog modal with the right thing focused, and gives focus back when it goes away. */
export function useModal(first: (dialog: HTMLDialogElement) => HTMLElement | null) {
  const ref = useRef<HTMLDialogElement>(null);
  const pick = useRef(first);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const before = document.activeElement as HTMLElement | null;
    dialog.showModal();
    pick.current(dialog)?.focus();
    return () => {
      dialog.close();
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  return ref;
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useModal((d) => d.querySelector('input'));
  return (
    <dialog ref={ref} className="dialog popover" aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }} onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dialog-body">
        <header><h2>{title}</h2><IconButton icon="close" label="Close" onClick={onClose} /></header>
        {children}
      </div>
    </dialog>
  );
}

/** The progress ring from the calendar card. */
export function Ring({ value, label, recording }: { value: number; label: string; recording?: boolean }) {
  const r = 43;
  const length = 2 * Math.PI * r;
  const shown = Math.min(1, Math.max(0, value));
  return (
    <div className={`ring ${recording ? 'is-recording' : ''}`}>
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <defs><linearGradient id="ring" x1="1" y1="0" x2="0" y2="1"><stop offset="0.1" stopColor="var(--accent)" /><stop offset="1" stopColor="var(--accent-2)" /></linearGradient></defs>
        <circle cx="50" cy="50" r={r} className="ring-track" />
        {shown > 0 && <circle cx="50" cy="50" r={r} className="ring-value" strokeDasharray={`${shown * length} ${length}`} />}
      </svg>
      <span>{label}</span>
    </div>
  );
}
