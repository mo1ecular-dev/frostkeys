import { useCallback, useEffect, useRef, useState } from 'react';
import { needsLook } from '../shared/macro';
import type { ImportReport, Macro, MacroDraft } from '../shared/types';
import { SantaHat, SnowCap, StringLights } from './christmas';
import { Dock } from './Dock';
import { Editor } from './editor/Editor';
import { takeBack } from './lib/changes';
import { listenForClosing } from './lib/closing';
import { Glass, glass } from './lib/glass';
import { getApp, run, useApp } from './lib/state';
import { dismiss, toast, useToasts } from './lib/toast';
import { createScene, skyBackground, type Scene } from './scene';
import { TitleBar } from './TitleBar';
import { Approvals } from './views/Approvals';
import { AppsView } from './views/Apps';
import { AssistantView } from './views/Assistant';
import { MacrosView } from './views/Macros';
import { Review } from './views/Review';
import { SettingsView } from './views/Settings';

export type Tab = 'macros' | 'apps' | 'assistant' | 'settings';

export function App() {
  const settings = useApp((s) => s.settings);
  const macros = useApp((s) => s.macros);
  const changes = useApp((s) => s.changes);
  const [tab, setTab] = useState<Tab>('macros');
  const [editing, setEditing] = useState<string | null>(null);
  const [review, setReview] = useState<{ ids: string[]; thenPlay: boolean } | null>(null);
  /** Counts up each time "Add an app" is chosen outside the Apps tab. */
  const [adding, setAdding] = useState(0);
  const created = useRef<string | null>(null);
  const lastEdited = useRef<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<Scene | null>(null);
  const motion = !settings.reduceMotion && !matchMedia('(prefers-reduced-motion: reduce)').matches;

  useEffect(() => {
    const s = createScene(canvas.current!);
    scene.current = s;
    document.documentElement.classList.toggle('no-scene', !s.supported);
    const detach = glass.attach(s);
    const pause = () => s.setPaused(document.hidden);
    document.addEventListener('visibilitychange', pause);
    return () => {
      document.removeEventListener('visibilitychange', pause);
      detach();
      s.dispose();
    };
  }, []);
  useEffect(() => {
    document.documentElement.dataset.motion = motion ? 'on' : 'off';
    // Snow holds still while another window is in use, so it never takes power from a game.
    const apply = () => scene.current?.setMotion(motion && document.hasFocus());
    apply();
    window.addEventListener('focus', apply);
    window.addEventListener('blur', apply);
    return () => {
      window.removeEventListener('focus', apply);
      window.removeEventListener('blur', apply);
    };
  }, [motion]);
  useEffect(() => {
    const theme = settings.christmas ? 'christmas' : 'dusk';
    document.documentElement.dataset.theme = theme;
    scene.current?.setTheme(theme);
    if (!scene.current?.supported) document.body.style.background = skyBackground(theme);
  }, [settings.christmas]);

  const open = useCallback((id: string) => { setTab('macros'); setEditing(id); lastEdited.current = id; }, []);
  useEffect(() => window.frostkey.onRecorded(open), [open]);
  useEffect(() => window.frostkey.onNotice((text) => toast(text)), []);
  useEffect(listenForClosing, []);
  // Someone else, such as Claude, may delete the macro that is open.
  const current = macros.find((m) => m.id === editing);
  useEffect(() => { if (editing && !current) setEditing(null); }, [editing, current]);
  // Only the first time a new macro opens is its name ready to be typed over.
  useEffect(() => { created.current = null; }, [editing]);

  // Whatever Claude changes or deletes can be taken back right where it is noticed.
  const onAssistant = useRef(false);
  onAssistant.current = tab === 'assistant';
  const seen = useRef(new Set(changes.map((c) => c.id)));
  useEffect(() => {
    for (const c of changes) {
      if (seen.current.has(c.id)) continue;
      seen.current.add(c.id);
      // The Assistant page lists them itself.
      if (!onAssistant.current) toast(`Claude ${c.kind} "${c.name}".`, { action: { label: 'Undo', run: () => void takeBack(c) } });
    }
  }, [changes]);

  const go = (next: Tab) => { lastEdited.current = null; setAdding(0); setTab(next); setEditing(null); };
  const create = async (draft: MacroDraft) => {
    const made = await run(window.frostkey.createMacro(draft));
    if (!made) return;
    created.current = made.id;
    open(made.id);
  };
  const play = (macro: Macro) => {
    if (macro.unconfirmed === 'claude' && needsLook(macro, settings)) setReview({ ids: [macro.id], thenPlay: true });
    else void run(window.frostkey.runMacro(macro.id));
  };
  const reviewed = macros.find((m) => m.id === review?.ids[0]);
  const nextReview = () => setReview((r) => (r && r.ids.length > 1 ? { ...r, ids: r.ids.slice(1) } : null));
  // Gone, or in order by now.
  const settled = review !== null && !(reviewed && needsLook(reviewed, settings));
  useEffect(() => { if (settled) nextReview(); }, [settled, review]);

  const showReport = ({ added, notes, waiting }: ImportReport) => {
    const find = (id: string) => getApp().macros.find((m) => m.id === id);
    const text = added.length === 1 ? `Added "${find(added[0]!)?.name}".` : `Added ${added.length} macros.`;
    // A single one opens in the editor, which shows its steps and asks there.
    if (waiting.length && added.length > 1) toast(`${text} ${waiting.length === 1 ? 'One hotkey is' : `${waiting.length} hotkeys are`} off until you have looked at the steps.`, { action: { label: 'Look', run: () => setReview({ ids: waiting, thenPlay: false }) } });
    else if (added.length) toast(text);
    if (notes.length) toast(notes.length === 1 ? notes[0]! : `${notes[0]} (${notes.length - 1} more)`, { kind: added.length ? 'info' : 'error', ...(notes.length > 1 && { action: { label: 'Copy all notes', run: () => void navigator.clipboard.writeText(notes.join('\n')) } }) });
    if (added.length === 1) open(added[0]!);
    else if (added.length) go('macros');
  };
  const report = async (request: ReturnType<typeof window.frostkey.importMacros>) => {
    const result = await run(request);
    if (result) showReport(result);
  };
  const onImported = useRef(showReport);
  onImported.current = showReport;
  useEffect(() => window.frostkey.onImported((r) => onImported.current(r)), []);
  const importMacros = () => report(window.frostkey.importMacros());
  const onDrop = async (files: File[]) => {
    if (!files.length) return;
    if (tab === 'apps') {
      const added = await run(window.frostkey.addDroppedApps(files));
      if (added?.length) toast(added.length === 1 ? `Added ${added[0]!.name}.` : `Added ${added.length} apps.`);
    } else {
      await report(window.frostkey.importDropped(files));
    }
  };

  return (
    <div
      className="app"
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true); } }}
      onDragLeave={(e) => { if (!e.relatedTarget) setDropping(false); }}
      onDrop={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(false); void onDrop([...e.dataTransfer.files]); } }}
    >
      <canvas ref={canvas} className="scene" aria-hidden="true" />
      {settings.christmas && <StringLights inset={[140, 292]} />}
      <TitleBar logo={settings.christmas ? <SantaHat size={18} /> : null} />
      <Glass as="section" className="panel" look={{ bend: 0.8, frost: 0.55, shade: 0.55, rim: 0.85 }}>
        {settings.christmas && <SnowCap radius={56} seed={3} />}
        <div className="view" key={editing ?? `${tab}${adding}`}>
          {current ? <Editor macro={current} isNew={created.current === current.id} onBack={() => setEditing(null)} onPlay={play} />
            : tab === 'macros' ? <MacrosView focusId={lastEdited.current} onOpen={open} onCreate={create} onImport={importMacros} onAsk={() => go('assistant')} onPlay={play} onReview={(id) => setReview({ ids: [id], thenPlay: false })} />
            : tab === 'apps' ? <AppsView startAdding={adding > 0} />
            : tab === 'assistant' ? <AssistantView onOpenMacro={open} />
            : <SettingsView />}
        </div>
        {dropping && <div className="drop-hint popover">{tab === 'apps' ? 'Drop apps or shortcuts to add them' : 'Drop macro files to import them'}</div>}
      </Glass>
      <Dock tab={tab} onTab={go} onCreate={create} onImport={importMacros} onAddApp={() => { go('apps'); setAdding(adding + 1); }} />
      {review && reviewed && !settled && <Review key={reviewed.id} macro={reviewed} thenPlay={review.thenPlay} more={review.ids.length - 1} onNext={nextReview} onClose={() => setReview(null)} />}
      <Approvals />
      <Toasts />
    </div>
  );
}

function Toasts() {
  const toasts = useToasts();
  const box = useRef<HTMLDivElement>(null);
  // Shown above everything, including a dialog that opened in the meantime.
  useEffect(() => {
    const el = box.current!;
    if (el.matches(':popover-open') && (!toasts.length || document.querySelector('dialog[open]'))) el.hidePopover();
    if (toasts.length && !el.matches(':popover-open')) el.showPopover();
  }, [toasts]);
  return (
    <div className="toasts" role="status" aria-live="polite" ref={box} popover="manual">
      {toasts.map((t) => (
        <div key={t.id} className={`toast popover ${t.kind === 'error' ? 'is-error' : ''}`}>
          <span>{t.text}</span>
          {t.action && <button type="button" onClick={() => { t.action!.run(); dismiss(t.id); }}>{t.action.label}</button>}
          <button type="button" className="toast-close" aria-label="Dismiss" onClick={() => dismiss(t.id)}>×</button>
        </div>
      ))}
    </div>
  );
}
