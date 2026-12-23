import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { app, BrowserWindow, ipcMain, Menu, nativeImage, Notification, screen, session, shell, Tray, type Rectangle } from 'electron';
import { CHANNEL } from '../shared/ipc';
import type { AppState, Settings } from '../shared/types';
import { createApps } from './apps';
import { createAssistant } from './assistant';
import { Controller, message } from './controller';
import { createEngine, type Region } from './engine';
import { createHotkeys } from './hotkeys';
import { registerIpc } from './ipc';
import { buildDesktopExtension, connectClaudeCode, connectInfo } from './mcp/connect';
import { createMcpService } from './mcp/server';
import { openStore } from './store';
import { createMainWindow, createOverlay, placeOverlay } from './windows';

const asset = (name: string) => join(__dirname, '../assets', name);

// Windows looks for programs in the current folder first, and that can be a folder full of downloads.
const startFolder = process.cwd();
if (app.isPackaged) process.chdir(dirname(process.execPath));

if (!app.requestSingleInstanceLock()) app.quit();
else void app.whenReady().then(start);

function start(): void {
  app.setAppUserModelId('app.frostkey.desktop');
  Menu.setApplicationMenu(null);
  const dataDir = app.getPath('userData');
  mkdirSync(dataDir, { recursive: true });

  const store = openStore(dataDir);
  let win: BrowserWindow;
  let overlay: BrowserWindow;
  let tray: Tray | null = null;
  let quitting: 'no' | 'saving' | 'now' = 'no';

  const engine = createEngine({
    workerFile: unpacked(join(__dirname, 'player-worker.cjs')),
    launchApp: (id) => controller.launchApp(id),
  });
  const apps = createApps({
    platform: process.platform,
    env: process.env,
    iconFor: async (path) => {
      const icon = await app.getFileIcon(path, { size: 'large' });
      return icon.isEmpty() ? null : icon.toDataURL();
    },
    readShortcut: (path) => {
      if (process.platform !== 'win32') return null;
      const { target, args, icon, cwd } = shell.readShortcutLink(path);
      return { target, args: args ?? '', icon, cwd };
    },
    openPath: (path) => shell.openPath(path),
    openExternal: (url) => shell.openExternal(url),
  });

  const reveal = () => {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };
  function notify(title: string, body: string): void {
    if (win.isFocused()) win.webContents.send(CHANNEL.notice, `${title}. ${body}`);
    else notifySystem(title, body);
  }
  function notifySystem(title: string, body: string): void {
    if (!Notification.isSupported()) return;
    const note = new Notification({ title, body, icon: asset('icon.png') });
    note.on('click', reveal);
    note.show();
  }
  const controller = new Controller({ version: app.getVersion(), platform: process.platform as AppState['platform'] }, store, engine, apps, {
    hideForMacro: () => win.minimize(),
    reveal,
    notify,
    requestAttention: (title, body) => {
      if (win.isFocused()) return;
      win.flashFrame(true);
      notifySystem(title, body);
    },
    regionOf: (which) => {
      const w = which === 'main' ? win : overlay;
      return w.isVisible() ? physical(w.getBounds()) : undefined;
    },
    settingsChanged: (next, before) => applySettings(next, before),
  });

  const mcp = createMcpService({ control: controller, version: app.getVersion(), dataDir });
  const assistant = createAssistant({ lend: () => mcp.lend(), dataDir });
  controller.attach(mcp, assistant);

  const report = (e: unknown): void => notify('Frostkey', message(e));
  const hotkeys = createHotkeys({
    macro: (id) => void controller.toggleByHotkey(id).catch(report),
    record: () => void controller.toggleRecordingByHotkey().catch(report),
    stop: () => controller.stopEverything(),
    conflicts: (labels) => controller.setConflicts(labels),
    isDown: (code) => engine.isDown(code),
    isPressing: (code) => engine.isPressing(code),
  });

  function applySettings(next: Settings, before: Settings | null): void {
    if (next.mcpOn !== before?.mcpOn) void (next.mcpOn ? mcp.start() : mcp.stop());
    if (next.launchAtLogin !== before?.launchAtLogin && app.isPackaged && process.platform === 'win32') {
      app.setLoginItemSettings({ openAtLogin: next.launchAtLogin });
    }
    if (next.closeToTray && !tray) {
      tray = new Tray(nativeImage.createFromPath(asset('tray.png')));
      tray.setToolTip('Frostkey');
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Open Frostkey', click: reveal },
        { label: 'Stop', click: () => controller.stopEverything() },
        { type: 'separator' },
        { label: 'Quit', click: () => app.quit() },
      ]));
      tray.on('click', reveal);
    } else if (!next.closeToTray && tray) {
      tray.destroy();
      tray = null;
    }
    showOverlayIfNeeded();
  }

  function showOverlayIfNeeded(): void {
    const active = engine.run.status !== 'idle' || engine.record.status !== 'idle';
    // Without it nobody would know what to do while picking a spot.
    const wanted = (active && store.data.settings.overlay) || controller.state().picking;
    if (wanted && !overlay.isVisible()) {
      placeOverlay(overlay);
      overlay.showInactive();
    } else if (!wanted && overlay.isVisible()) {
      overlay.hide();
    }
  }

  // It would download dictionaries, even while it is turned off.
  session.defaultSession.setSpellCheckerLanguages([]);
  session.defaultSession.setSpellCheckerEnabled(false);
  // Everything the pages load is local. Only their own files may be requested.
  session.defaultSession.webRequest.onBeforeRequest((details, done) => done({ cancel: !/^(file|data|blob|devtools):/.test(details.url) }));

  const boundsFile = join(dataDir, 'window.json');
  win = createMainWindow(asset('icon.png'), readBounds(boundsFile));
  overlay = createOverlay();
  win.on('close', (e) => {
    if (!win.isMinimized() && !win.isMaximized()) writeFileSync(boundsFile, JSON.stringify(win.getBounds()));
    if (quitting === 'now') return;
    e.preventDefault();
    if (store.data.settings.closeToTray && quitting === 'no') win.hide();
    else app.quit();
  });
  win.on('focus', () => win.flashFrame(false));
  app.on('second-instance', (_e, argv, folder) => {
    reveal();
    void openFiles(argv, folder);
  });

  /** How Claude Code and other programs start the bridge: this very app, running as plain Node. */
  const bridgeFile = unpacked(join(__dirname, '../bridge/mcp-bridge.cjs'));
  const bridge = { command: process.execPath, args: [bridgeFile], env: { ELECTRON_RUN_AS_NODE: '1' } };

  registerIpc({
    controller,
    assistant,
    mainWindow: () => win,
    setCapturing: (on) => hotkeys.setCapturing(on),
    connectInfo: () => connectInfo(bridge),
    connectClaudeDesktop: async () => {
      const file = await buildDesktopExtension({ bridgeFile, outDir: dataDir, version: app.getVersion(), iconFile: asset('icon.png') });
      const problem = await shell.openPath(file);
      if (problem) throw new Error('Claude Desktop did not open. Install it from claude.ai/download, then try again.');
    },
    connectClaudeCode: () => connectClaudeCode({ claude: assistant.command(), bridge }),
  });
  /** Double-clicking a .frostkey file adds its macros. It never plays them. */
  async function openFiles(argv: string[], folder: string): Promise<void> {
    const files = argv.slice(1).filter((a) => /\.frostkey$/i.test(a)).map((a) => resolve(folder, a));
    if (files.length) win.webContents.send(CHANNEL.imported, await controller.importPaths(files));
  }

  controller.onPatch((patch) => {
    if (patch.run || patch.record || patch.picking !== undefined) showOverlayIfNeeded();
    if (patch.macros || patch.settings || patch.run) hotkeys.sync({ ...store.data, run: engine.run });
    for (const w of [win, overlay]) if (!w.isDestroyed()) w.webContents.send(CHANNEL.patch, w === win ? patch : slim(patch));
  });
  controller.onRecorded((id) => win.webContents.send(CHANNEL.recorded, id));
  hotkeys.sync({ ...store.data, run: engine.run });
  applySettings(store.data.settings, null);
  if (store.recoveredFrom) report(`Some of the saved data was damaged and could not be loaded. The original file was kept: ${store.recoveredFrom}`);
  void assistant.detect();
  // The page has to be there to say what was added.
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', () => void openFiles(process.argv, startFolder));
  else void openFiles(process.argv, startFolder);

  app.on('before-quit', (e) => {
    if (quitting === 'now') return;
    e.preventDefault();
    if (quitting === 'saving') return;
    quitting = 'saving';
    hotkeys.dispose();
    assistant.dispose();
    // Releases held keys and closes connections. Never let that block quitting.
    const tidy = Promise.allSettled([lastEdits(win), engine.dispose(), mcp.stop()]);
    void Promise.race([tidy, new Promise((r) => setTimeout(r, 2000))]).finally(() => {
      quitting = 'now';
      store.flushSync();
      app.quit();
    });
  });
  app.on('window-all-closed', () => app.quit());
}

/** The editor waits a moment before it saves, so what was typed last has to be handed over before the window goes. */
function lastEdits(win: BrowserWindow): Promise<void> {
  if (win.isDestroyed() || win.webContents.isCrashed() || win.webContents.isLoading()) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 1000);
    ipcMain.once(CHANNEL.closed, () => { clearTimeout(timer); resolve(); });
    win.webContents.send(CHANNEL.closing);
  });
}

/** The overlay only shows status, so it does not need macros or chat. */
const slim = ({ run, record, settings, picking }: Partial<AppState>): Partial<AppState> => ({
  ...(picking !== undefined && { picking }), ...(run && { run }), ...(record && { record }), ...(settings && { settings }),
});

/** Worker threads and other programs cannot start files that are inside the asar archive. */
const unpacked = (file: string): string => file.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');

/** Screen coordinates in the same physical pixels the recorder reports. */
function physical(r: Rectangle): Region {
  if (process.platform !== 'win32') return r;
  return screen.dipToScreenRect(null, r);
}

function readBounds(file: string): Partial<Rectangle> | null {
  try {
    const b = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    return ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(b[k])) ? (b as unknown as Rectangle) : null;
  } catch {
    return null;
  }
}
