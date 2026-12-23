import type { ReactNode } from 'react';
import type { Settings } from '../../shared/types';
import { run, useApp } from '../lib/state';
import { toast } from '../lib/toast';
import { Choice, HotkeyField, NumberField, Pill, Switch } from '../ui/controls';

type Flag = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

export function SettingsView() {
  const settings = useApp((s) => s.settings);
  const macros = useApp((s) => s.macros);
  const version = useApp((s) => s.version);
  const set = (patch: Partial<Settings>) => void run(window.frostkey.updateSettings(patch));
  const flag = (key: Flag, title: string, detail?: string) => (
    <Row title={title} detail={detail}><Switch label={title} checked={settings[key]} onChange={(on) => set({ [key]: on })} /></Row>
  );
  return (
    <div className="page scroll">
      <header className="page-head"><h1>Settings</h1></header>
      <div className="settings">
        <Group title="Look">
          {flag('christmas', 'Christmas theme', 'Snow, lights and a winter sky')}
          {flag('reduceMotion', 'Less motion', 'Stops snowfall and animations')}
        </Group>
        <Group title="Claude">
          {flag('mcpOn', 'Let Claude connect', 'It can then read your macros, including text you typed while recording')}
          <Row title="When Claude wants to run something">
            <Choice label="When Claude wants to run something" value={settings.claudeRuns} onChange={(claudeRuns) => set({ claudeRuns })} options={[{ value: 'ask', label: 'Ask me' }, { value: 'allow', label: 'Allow' }]} />
          </Row>
        </Group>
        <Group title="Recording">
          <HotkeyField label="Start and finish recording" selfId="record" value={settings.recordHotkey} onChange={(h) => h && set({ recordHotkey: h })} />
          <NumberField label="Countdown after pressing Record" suffix="s" value={settings.recordCountdown} min={0} max={10} onChange={(recordCountdown) => set({ recordCountdown })} />
          {flag('recordMouseMoves', 'Record mouse movement', 'Clicks are always recorded')}
        </Group>
        <Group title="Playing">
          <HotkeyField label="Stop everything" selfId="stop" value={settings.stopHotkey} onChange={(h) => h && set({ stopHotkey: h })} />
          <NumberField label="Countdown after pressing Play" suffix="s" value={settings.playCountdown} min={0} max={10} onChange={(playCountdown) => set({ playCountdown })} />
          {flag('overlay', 'Show status on screen', 'A small pill while recording or playing')}
        </Group>
        <Group title="Frostkey">
          {flag('closeToTray', 'Keep running when closed', 'Hotkeys keep working from the tray')}
          {flag('launchAtLogin', 'Start with Windows')}
        </Group>
        <Group title="Your macros">
          <p className="hint">{macros.length ? 'Save a copy, or move your macros to another computer.' : 'You have no macros to export yet.'}</p>
          <Pill icon="export" disabled={!macros.length} onClick={() => void run(window.frostkey.exportMacros(macros.map((m) => m.id))).then((saved) => saved && toast('Exported your macros.'))}>Export all</Pill>
          <p className="hint">Frostkey {version}</p>
        </Group>
      </div>
    </div>
  );
}

const Group = ({ title, children }: { title: string; children: ReactNode }) => <section className="group card"><h2>{title}</h2>{children}</section>;
const Row = ({ title, detail, children }: { title: string; detail?: string; children: ReactNode }) => (
  <div className="setting"><span className="row-text"><b>{title}</b>{detail && <small>{detail}</small>}</span>{children}</div>
);
