import { useEffect, useReducer } from 'react';
import { createRoot } from 'react-dom/client';
import { hotkeyLabel } from '../shared/macro';
import { connect, useApp } from '../renderer/lib/state';
import { Icon } from '../renderer/ui/Icon';
import '../renderer/styles/theme.css';
import '../renderer/christmas/tokens.css';
import './overlay.css';

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function Overlay() {
  const run = useApp((s) => s.run);
  const record = useApp((s) => s.record);
  const settings = useApp((s) => s.settings);
  const picking = useApp((s) => s.picking);
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const active = run.status !== 'idle' || record.status !== 'idle';
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(tick, 100);
    return () => clearInterval(timer);
  }, [active]);
  useEffect(() => { document.documentElement.dataset.theme = settings.christmas ? 'christmas' : 'dusk'; }, [settings.christmas]);
  if (picking) {
    return (
      <div className="hud">
        <span className="dot is-picking"><Icon name="target" size={26} /></span>
        <span className="hud-text"><b>Click the spot you want</b><small>Esc to cancel</small></span>
      </div>
    );
  }
  if (!active) return null;

  const recording = record.status !== 'idle';
  const startsAt = recording ? record.startsAt : run.startsAt;
  const counting = run.status === 'countdown' || record.status === 'countdown';
  const left = counting && startsAt ? Math.max(1, Math.ceil((startsAt - Date.now()) / 1000)) : null;
  const title = recording ? (counting ? 'Recording starts soon' : 'Recording') : run.macroName ?? 'Macro';
  const detail = counting ? (recording ? 'Get your window ready' : 'Click the window to use')
    : recording ? `${clock(Date.now() - (record.startedAt ?? Date.now()))}, ${hotkeyLabel(settings.recordHotkey)} to finish`
    : `${run.rounds === 1 ? '' : run.rounds ? `Round ${run.round} of ${run.rounds}, ` : `Round ${run.round}, `}${hotkeyLabel(settings.stopHotkey)} to stop`;
  const finish = recording && !counting;
  return (
    <div className="hud">
      <span className={`dot ${recording && !counting ? 'is-recording' : ''}`}>{left ?? (recording ? '' : Math.round(run.progress * 100))}</span>
      <span className="hud-text"><b>{title}</b><small>{detail}</small></span>
      <button type="button" aria-label={finish ? 'Finish recording' : 'Stop'} title={finish ? 'Finish recording' : 'Stop'} onClick={() => void (finish ? window.frostkey.finishRecording() : window.frostkey.stop())}>
        <Icon name={finish ? 'check' : 'stop'} size={20} />
      </button>
    </div>
  );
}

await connect();
createRoot(document.getElementById('root')!).render(<Overlay />);
