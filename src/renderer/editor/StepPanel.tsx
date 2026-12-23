import { KEYS } from '../../shared/keys';
import { formatDuration } from '../../shared/macro';
import { describeStep, unwrapRepeat } from '../../shared/steps';
import type { Step } from '../../shared/types';
import { run, useApp } from '../lib/state';
import { Choice, IconButton, KeyCapture, NumberField, Pill } from '../ui/controls';

interface Props {
  step: Step;
  /** Just added, so the most useful field is ready for input. */
  fresh: boolean;
  onChange: (step: Step, field: string) => void;
  onUnwrap: (change: (steps: Step[]) => Step[]) => void;
  onClose: () => void;
}
const DAY = 86_400_000;

export function StepPanel(props: Props) {
  const { step, onClose } = props;
  const apps = useApp((s) => s.apps);
  return (
    <div className="stack">
      <div className="panel-title"><h2>{describeStep(step, apps).title}</h2><IconButton icon="close" size={17} label="Close step" onClick={onClose} /></div>
      <Fields {...props} />
    </div>
  );
}

function Fields({ step, fresh, onChange, onUnwrap }: Props) {
  const apps = useApp((s) => s.apps);
  switch (step.type) {
    case 'key':
      return (
        <>
          <KeyCapture autoStart={fresh} onKey={(code) => onChange({ ...step, code }, 'code')} />
          <label className="field">Or choose it
            <select className="input card" value={step.code} onChange={(e) => onChange({ ...step, code: e.target.value }, 'code')}>
              {KEYS.map((k) => <option key={k.code} value={k.code}>{k.label}</option>)}
            </select>
          </label>
          <div className="field"><span className="field-label">Action</span>
            <Choice label="Action" value={step.action} onChange={(action) => onChange({ ...step, action }, 'action')} options={[{ value: 'tap', label: 'Press' }, { value: 'down', label: 'Hold' }, { value: 'up', label: 'Let go' }]} />
          </div>
          {step.action === 'tap' && <NumberField label="Held for" suffix="ms" step={10} value={step.holdMs} min={0} max={DAY} onChange={(holdMs) => onChange({ ...step, holdMs }, 'holdMs')} />}
        </>
      );
    case 'text':
      return (
        <>
          <label className="field">Text<textarea className="input card" rows={5} autoFocus={fresh} maxLength={20_000} value={step.text} onChange={(e) => onChange({ ...step, text: e.target.value }, 'text')} /></label>
          <NumberField label="Pause per character" suffix="ms" step={5} value={step.delayMs} min={0} max={10_000} onChange={(delayMs) => onChange({ ...step, delayMs }, 'delayMs')} />
        </>
      );
    case 'click':
      return (
        <>
          <Choice label="Button" value={step.button} onChange={(button) => onChange({ ...step, button }, 'button')} options={[{ value: 'left', label: 'Left' }, { value: 'middle', label: 'Middle' }, { value: 'right', label: 'Right' }]} />
          <label className="field">Action
            <select className="input card" value={step.action} onChange={(e) => onChange({ ...step, action: e.target.value as typeof step.action }, 'action')}>
              <option value="click">Click</option><option value="double">Double-click</option><option value="down">Hold down</option><option value="up">Let go</option>
            </select>
          </label>
          <div className="field"><span className="field-label">Where</span>
            <Choice label="Where" value={step.at ? 'spot' : 'pointer'} onChange={(w) => onChange({ ...step, at: w === 'spot' ? step.at ?? { x: 0, y: 0 } : null }, 'where')} options={[{ value: 'pointer', label: 'At pointer' }, { value: 'spot', label: 'Fixed spot' }]} />
          </div>
          {step.at && <Position x={step.at.x} y={step.at.y} pick onChange={(x, y) => onChange({ ...step, at: { x, y } }, 'at')} />}
          {(step.action === 'click' || step.action === 'double') && <NumberField label="Held for" suffix="ms" step={10} value={step.holdMs} min={0} max={DAY} onChange={(holdMs) => onChange({ ...step, holdMs }, 'holdMs')} />}
        </>
      );
    case 'move':
      return (
        <>
          <Choice label="Kind of move" value={step.mode} onChange={(mode) => onChange({ ...step, mode }, 'mode')} options={[{ value: 'absolute', label: 'To a spot' }, { value: 'relative', label: 'By distance' }]} />
          <Position x={step.x} y={step.y} pick={step.mode === 'absolute'} onChange={(x, y) => onChange({ ...step, x, y }, 'at')} />
          <NumberField label="Takes" suffix="ms" step={50} value={step.durationMs} min={0} max={DAY} onChange={(durationMs) => onChange({ ...step, durationMs }, 'durationMs')} />
          {step.mode === 'relative' && <p className="hint">Use this to turn the camera in games.</p>}
        </>
      );
    case 'path': {
      const total = step.points.reduce((t, p) => t + p[0], 0);
      const [, x, y] = step.points.at(-1)!;
      return (
        <>
          <p className="hint">Follows the recorded path for {formatDuration(total)} and ends at {x}, {y}.</p>
          <Pill icon="move" onClick={() => onChange({ id: step.id, off: step.off, type: 'move', mode: 'absolute', x, y, durationMs: Math.round(total) }, 'straighten')}>Replace with a straight move</Pill>
        </>
      );
    }
    case 'scroll':
      return (
        <>
          <NumberField label="Down (use minus for up)" value={step.dy} min={-1000} max={1000} onChange={(dy) => onChange({ ...step, dy }, 'dy')} />
          <NumberField label="Right (use minus for left)" value={step.dx} min={-1000} max={1000} onChange={(dx) => onChange({ ...step, dx }, 'dx')} />
          <p className="hint">Measured in notches of the wheel.</p>
        </>
      );
    case 'wait':
      return <NumberField label="Wait" suffix="ms" step={50} value={step.ms} min={0} max={DAY} onChange={(ms) => onChange({ ...step, ms }, 'ms')} />;
    case 'repeat':
      return (
        <>
          <NumberField label="Number of times" value={step.times} min={1} max={100_000} onChange={(times) => onChange({ ...step, times }, 'times')} />
          <Pill icon="close" onClick={() => onUnwrap((steps) => unwrapRepeat(steps, step.id))}>Remove repeat, keep steps</Pill>
          <p className="hint">Drag steps onto this one to put them inside, or move them with Alt and the arrow keys.</p>
        </>
      );
    case 'launch':
      return apps.length ? (
        <label className="field">App
          <select className="input card" value={step.appId} onChange={(e) => onChange({ ...step, appId: e.target.value }, 'appId')}>
            {!apps.some((a) => a.id === step.appId) && <option value={step.appId}>Choose an app</option>}
            {apps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
      ) : <p className="hint">Add apps in the Apps tab first, then choose one here.</p>;
  }
}

function Position({ x, y, pick, onChange }: { x: number; y: number; pick: boolean; onChange: (x: number, y: number) => void }) {
  return (
    <>
      <div className="pair">
        <NumberField label="X" value={x} min={-100_000} max={100_000} onChange={(v) => onChange(v, y)} />
        <NumberField label="Y" value={y} min={-100_000} max={100_000} onChange={(v) => onChange(x, v)} />
      </div>
      {pick && <Pill icon="target" onClick={async () => { const p = await run(window.frostkey.pickPoint()); if (p) onChange(p.x, p.y); }}>Pick on screen</Pill>}
    </>
  );
}
