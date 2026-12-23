import type { ReactNode } from 'react';
import { run, useApp } from './lib/state';
import { IconButton } from './ui/controls';
import { Icon } from './ui/Icon';
import { Logo } from './ui/Logo';

export function TitleBar({ logo }: { logo: ReactNode }) {
  const christmas = useApp((s) => s.settings.christmas);
  const { window: win } = window.frostkey;
  return (
    <header className="titlebar">
      <div className="brand"><span className="brand-mark"><Logo size={24} />{logo && <span className="brand-hat">{logo}</span>}</span>Frostkey</div>
      <div className="titlebar-actions">
        <button
          type="button" role="switch" aria-checked={christmas} className="christmas-switch"
          onClick={() => void run(window.frostkey.updateSettings({ christmas: !christmas }))}
        >
          <Icon name="snow" size={16} />Christmas<span className="switch" aria-hidden="true"><span className="switch-knob" /></span>
        </button>
        <IconButton icon="minimize" label="Minimize" onClick={win.minimize} />
        <IconButton icon="maximize" label="Maximize or restore" onClick={win.toggleMaximize} />
        <IconButton icon="close" label="Close" className="is-close" onClick={win.close} />
      </div>
    </header>
  );
}
