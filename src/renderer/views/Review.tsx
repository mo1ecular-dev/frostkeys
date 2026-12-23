import { useEffect, useState } from 'react';
import { hotkeyLabel } from '../../shared/macro';
import { outline } from '../../shared/steps';
import type { Macro } from '../../shared/types';
import { run, useApp } from '../lib/state';
import { Pill, useModal } from '../ui/controls';

/** More than this does not fit without scrolling. */
const LINES_IN_VIEW = 9;

export function Outline({ lines }: { lines: string[] }) {
  return (
    <>
      {lines.length > LINES_IN_VIEW && <p className="outline-count">{lines.length.toLocaleString()} lines. Scroll to see them all.</p>}
      <ol className="outline scroll" tabIndex={0} aria-label="What it does">{lines.map((line, i) => <li key={i}>{line}</li>)}</ol>
    </>
  );
}

/**
 * A button that agrees to something. It wakes up a moment after its question appears, so a click
 * or key press that was already on its way cannot answer, and it sleeps while a macro is playing.
 */
export function AgreeButton({ children, onClick }: { children: string; onClick: () => void }) {
  const [ready, setReady] = useState(false);
  const busy = useApp((s) => s.run.status !== 'idle');
  useEffect(() => {
    setReady(false);
    if (busy) return;
    const timer = setTimeout(() => setReady(true), 700);
    return () => clearTimeout(timer);
  }, [busy]);
  return <Pill className="is-primary" disabled={!ready} title={busy ? 'Wait until the macro has finished' : undefined} onClick={onClick}>{children}</Pill>;
}

/** Shows what Claude or a file put in a macro before its hotkey, or Play, starts working. */
export function Review({ macro, thenPlay, more, onNext, onClose }: { macro: Macro; thenPlay: boolean; /** How many are waiting after this one. */ more: number; onNext: () => void; onClose: () => void }) {
  const apps = useApp((s) => s.apps);
  const dialog = useModal((d) => d.querySelector<HTMLElement>('.ask-actions button'));
  const claude = macro.unconfirmed === 'claude';
  const agree = async () => {
    // Says which version was on screen, in case Claude changes it at this very moment.
    const result = await window.frostkey.confirmMacro(macro.id, macro.updatedAt);
    if (!result.ok) return void run(Promise.resolve(result));
    // The question closes by itself, now that this macro no longer waits.
    if (thenPlay) void run(window.frostkey.runMacro(macro.id));
  };
  return (
    <dialog ref={dialog} className="dialog ask popover" aria-labelledby="review-title" onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <p className="ask-lead" id="review-title">{thenPlay ? 'Play this macro?' : macro.hotkey ? 'Turn on this hotkey?' : 'Are these steps right?'}{more > 0 && ` ${more} more after this.`}</p>
      <h2>{macro.name}</h2>
      <p>
        {claude ? 'Claude wrote these steps, so have a look first.' : 'This came from a file, so have a look first.'}
        {macro.hotkey && ` Pressing ${hotkeyLabel(macro.hotkey)} will play it from now on.`}
      </p>
      <Outline lines={outline(macro.steps, apps)} />
      <div className="ask-actions">
        <Pill onClick={onNext}>Not now</Pill>
        <AgreeButton key={macro.updatedAt} onClick={() => void agree()}>{thenPlay ? 'Allow and play' : macro.hotkey ? 'Turn on' : 'Looks good'}</AgreeButton>
      </div>
    </dialog>
  );
}
