import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import type { AppItem, InstalledApp } from '../../shared/types';
import { run, useApp } from '../lib/state';
import { toast } from '../lib/toast';
import { Dialog, Menu, Pill } from '../ui/controls';
import { Icon } from '../ui/Icon';

type Open = { kind: 'link' } | { kind: 'installed' } | { kind: 'edit'; app: AppItem } | null;
const DRAG = 'application/x-frostkey-app';

export function AppsView({ startAdding }: { startAdding: boolean }) {
  const apps = useApp((s) => s.apps);
  const [open, setOpen] = useState<Open>(null);
  const [over, setOver] = useState<string | null>(null);
  const items = [
    { label: 'Installed apps', icon: 'grid' as const, run: () => setOpen({ kind: 'installed' }) },
    { label: 'Choose a file', icon: 'file' as const, run: () => void run(window.frostkey.addAppFromFile()) },
    { label: 'Add a link', icon: 'link' as const, run: () => setOpen({ kind: 'link' }) },
  ];
  const drop = (e: DragEvent, before: string) => {
    const id = e.dataTransfer.getData(DRAG);
    setOver(null);
    if (!id || id === before) return;
    e.preventDefault();
    const ids = apps.map((a) => a.id);
    const forward = ids.indexOf(id) < ids.indexOf(before);
    const rest = ids.filter((x) => x !== id);
    rest.splice(rest.indexOf(before) + (forward ? 1 : 0), 0, id);
    void run(window.frostkey.reorderApps(rest));
  };
  const tiles = useRef<HTMLDivElement>(null);
  const move = async (app: AppItem, by: -1 | 1) => {
    const ids = apps.map((a) => a.id);
    const at = ids.indexOf(app.id);
    ids.splice(at, 1);
    ids.splice(at + by, 0, app.id);
    await run(window.frostkey.reorderApps(ids));
  };
  const remove = async (app: AppItem) => {
    const at = apps.indexOf(app);
    const undo = await run(window.frostkey.removeApp(app.id));
    if (!undo) return;
    toast(`Removed ${app.name}.`, { action: { label: 'Undo', run: () => void run(window.frostkey.undo(undo)) } });
    requestAnimationFrame(() => (tiles.current?.querySelectorAll<HTMLElement>('.tile-main, .tile-add')[at])?.focus());
  };
  return (
    <div className="page scroll">
      <header className="page-head"><h1>Apps</h1><p>Click to open. Drag files or shortcuts here to add more.</p></header>
      <div className="tiles" ref={tiles}>
        {apps.map((app, i) => (
          <div
            key={app.id} className={`tile card ${over === app.id ? 'is-over' : ''}`} draggable
            onDragStart={(e) => { e.dataTransfer.setData(DRAG, app.id); e.dataTransfer.effectAllowed = 'move'; }}
            onDragOver={(e) => { if (e.dataTransfer.types.includes(DRAG)) { e.preventDefault(); setOver(app.id); } }}
            onDragLeave={() => setOver(null)} onDrop={(e) => drop(e, app.id)}
          >
            <button type="button" className="tile-main" title={app.target} onClick={() => void run(window.frostkey.launchApp(app.id))}>
              <AppIcon app={app} /><span>{app.name}</span>
            </button>
            <Menu
              align="right"
              trigger={(p) => <button type="button" className="icon-button tile-more" aria-label={`More for ${app.name}`} {...p}><Icon name="more" size={18} /></button>}
              items={[
                { label: 'Edit', icon: 'settings', run: () => setOpen({ kind: 'edit', app }) },
                { label: 'Move left', icon: 'back', disabled: i === 0, run: () => void move(app, -1) },
                { label: 'Move right', icon: 'arrow', disabled: i === apps.length - 1, run: () => void move(app, 1) },
                { label: 'Remove', icon: 'trash', danger: true, run: () => void remove(app) },
              ]}
            />
          </div>
        ))}
        <Menu
          defaultOpen={startAdding}
          trigger={(p) => <button type="button" className="tile tile-add" {...p}><Icon name="plus" size={34} /><span>Add an app</span></button>}
          items={items}
        />
      </div>
      {open?.kind === 'link' && <LinkDialog onClose={() => setOpen(null)} />}
      {open?.kind === 'installed' && <InstalledDialog onClose={() => setOpen(null)} />}
      {open?.kind === 'edit' && <EditDialog app={open.app} onClose={() => setOpen(null)} />}
    </div>
  );
}

function AppIcon({ app }: { app: AppItem }) {
  if (app.icon) return <img src={app.icon} alt="" width={48} height={48} draggable={false} />;
  return <span className="letter">{[...app.name.trim()][0]?.toUpperCase() ?? '?'}</span>;
}

function LinkDialog({ onClose }: { onClose: () => void }) {
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const result = await window.frostkey.addAppLink(name, url);
    if (result.ok) onClose();
    else setError(result.error);
  };
  return (
    <Dialog title="Add a link" onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label className="field">Web address or app link<input className="input card" required value={url} placeholder="roblox.com or steam://run/730" onChange={(e) => setUrl(e.target.value)} /></label>
        <label className="field">Name<input className="input card" value={name} maxLength={80} placeholder="Optional" onChange={(e) => setName(e.target.value)} /></label>
        {error && <p className="field-error" role="alert">{error}</p>}
        <div className="dialog-actions"><Pill type="submit" className="is-primary">Add link</Pill></div>
      </form>
    </Dialog>
  );
}

function EditDialog({ app, onClose }: { app: AppItem; onClose: () => void }) {
  const [name, setName] = useState(app.name);
  const [args, setArgs] = useState(app.args);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const result = await window.frostkey.updateApp(app.id, { name, args });
    if (result.ok) onClose();
    else setError(result.error);
  };
  return (
    <Dialog title={`Edit ${app.name}`} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label className="field">Name<input className="input card" required value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></label>
        {app.kind === 'file' && <label className="field">Launch options<input className="input card" value={args} maxLength={2000} placeholder="Optional, such as --fullscreen" onChange={(e) => setArgs(e.target.value)} /></label>}
        <p className="hint">{app.target}</p>
        {error && <p className="field-error" role="alert">{error}</p>}
        <div className="dialog-actions"><Pill type="submit" className="is-primary">Save</Pill></div>
      </form>
    </Dialog>
  );
}

function InstalledDialog({ onClose }: { onClose: () => void }) {
  const [all, setAll] = useState<InstalledApp[] | null>(null);
  const [query, setQuery] = useState('');
  const added = useApp((s) => s.apps);
  useEffect(() => { void run(window.frostkey.listInstalledApps()).then((list) => setAll(list ?? [])); }, []);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (all ?? []).filter((a) => a.name.toLowerCase().includes(q));
  }, [all, query]);
  const add = async (app: InstalledApp) => {
    const made = await run(window.frostkey.addInstalledApp(app.target));
    if (made) toast(`Added ${made.name}.`);
  };
  return (
    <Dialog title="Installed apps" onClose={onClose}>
      <div className="stack">
        <input className="input card" value={query} aria-label="Search installed apps" placeholder="Search" onChange={(e) => setQuery(e.target.value)} />
        <div className="installed scroll">
          {!all ? <p className="hint">Looking for apps…</p> : !shown.length ? <p className="hint">{query ? `Nothing matches "${query}".` : 'No apps were found. Use "Choose a file" instead.'}</p>
            : shown.map((a) => {
              const has = added.some((x) => x.target === a.target);
              return (
                <button key={a.target} type="button" disabled={has} onClick={() => void add(a)}>
                  <span>{a.name}</span><Icon name={has ? 'check' : 'plus'} size={18} />
                </button>
              );
            })}
        </div>
      </div>
    </Dialog>
  );
}
