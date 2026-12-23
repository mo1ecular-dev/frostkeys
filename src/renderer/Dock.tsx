import { useRef, useState, type CSSProperties } from 'react';
import { hotkeyLabel } from '../shared/macro';
import type { MacroDraft } from '../shared/types';
import type { Tab } from './App';
import { Ornament } from './christmas';
import { Glass } from './lib/glass';
import { run, useApp } from './lib/state';
import { Menu } from './ui/controls';
import { Icon } from './ui/Icon';

const TABS: { value: Tab; label: string }[] = [
  { value: 'macros', label: 'Macros' },
  { value: 'apps', label: 'Apps' },
  { value: 'assistant', label: 'Assistant' },
  { value: 'settings', label: 'Settings' },
];

interface Actions { onTab: (t: Tab) => void; onCreate: (d: MacroDraft) => void; onImport: () => void; onAddApp: () => void }

export function Dock({ tab, ...actions }: { tab: Tab } & Actions) {
  const { onTab } = actions;
  const settings = useApp((s) => s.settings);
  const running = useApp((s) => s.run.status !== 'idle');
  const recording = useApp((s) => s.record.status);
  const active = running || recording !== 'idle';
  const at = TABS.findIndex((t) => t.value === tab);

  return (
    <footer className="dock">
      <div className="dock-row">
        <Glass
          as="button" type="button" role="switch" interactive aria-checked={settings.hotkeysOn} className="arm"
          look={{ bend: 1, frost: 0.4, shade: 0.45, rim: 1, caustic: settings.hotkeysOn ? 1 : 0.25, focus: settings.hotkeysOn ? 1 : 0 }}
          title="Turns every macro hotkey on or off"
          onClick={() => void run(window.frostkey.updateSettings({ hotkeysOn: !settings.hotkeysOn }))}
        >
          <span className="arm-knob">{settings.christmas ? <Ornament size={48} /> : <Icon name="key" size={22} />}</span>
          <span className="arm-label">Hotkeys<b>{settings.hotkeysOn ? 'On' : 'Off'}</b></span>
        </Glass>
        <Prompt {...actions} />
        <Glass
          as="button" type="button" interactive disabled={!active} className="stop" aria-label={`Stop (${hotkeyLabel(settings.stopHotkey)})`}
          title={active ? `Stop (${hotkeyLabel(settings.stopHotkey)})` : 'Nothing is running'}
          look={{ bend: 1, frost: 0.4, shade: 0.45, rim: 0.9 }}
          onClick={() => void run(window.frostkey.stop())}
        >
          <Icon name="stop" size={24} />
        </Glass>
      </div>
      <div className="dock-row">
        <Glass as="nav" className="tabs" aria-label="Sections" look={{ bend: 0.4, frost: 0.8, shade: 0.5, rim: 0.35 }} style={{ '--n': TABS.length, '--at': at } as CSSProperties}>
          <Glass className="tabs-knob" layer={1} look={{ bend: 0.9, frost: 0.35, shade: 0.3, rim: 1 }} />
          {TABS.map((t) => (
            <button key={t.value} type="button" aria-current={t.value === tab ? 'page' : undefined} onClick={() => onTab(t.value)}>{t.label}</button>
          ))}
        </Glass>
        <Glass
          as="button" type="button" interactive disabled={running} className="cta"
          look={{ bend: 1, frost: 0.4, shade: 0.3, rim: 1 }}
          onClick={() => (recording === 'idle' ? void run(window.frostkey.startRecording()) : void run(window.frostkey.finishRecording()))}
        >
          {recording === 'idle' ? 'Record' : 'Finish'}<Icon name={recording === 'idle' ? 'arrow' : 'check'} size={26} />
        </Glass>
      </div>
    </footer>
  );
}

function Prompt({ onTab, onCreate, onImport, onAddApp }: Actions) {
  const [text, setText] = useState('');
  const busy = useApp((s) => s.assistant.busy);
  const input = useRef<HTMLInputElement>(null);
  const send = async () => {
    const message = text.trim();
    if (!message || busy) return;
    onTab('assistant');
    setText('');
    const result = await window.frostkey.sendChat(message);
    if (!result.ok) {
      setText(message);
      void run(Promise.resolve(result));
    }
    input.current?.focus();
  };
  return (
    <Glass as="form" className="prompt" look={{ bend: 0.4, frost: 0.8, shade: 0.6, rim: 0.9 }} onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <Menu
        side="up"
        trigger={(p) => <button type="button" className="icon-button" aria-label="Add" title="Add" {...p}><Icon name="plus" size={26} /></button>}
        items={[
          { label: 'New macro', icon: 'plus', run: () => onCreate({ name: 'New macro', steps: [] }) },
          { label: 'Import macros', icon: 'import', run: onImport },
          { label: 'Add an app', icon: 'grid', run: onAddApp },
        ]}
      />
      <input ref={input} value={text} maxLength={8000} aria-label="Ask Claude" placeholder="How can I help?" title="Ask Claude to make, change or run a macro" onChange={(e) => setText(e.target.value)} />
      {busy ? (
        <button type="button" className="wave is-busy" aria-label="Stop Claude" title="Stop Claude" onClick={() => void run(window.frostkey.stopChat())}><Wave /></button>
      ) : text.trim() ? (
        <button type="submit" className="icon-button" aria-label="Send" title="Send"><Icon name="up" size={24} /></button>
      ) : (
        <span className="wave" aria-hidden="true"><Wave /></span>
      )}
    </Glass>
  );
}
const Wave = () => <>{[10, 22, 34, 20, 12, 6].map((h, i) => <i key={i} style={{ height: h, animationDelay: `${i * -0.13}s` }} />)}</>;
