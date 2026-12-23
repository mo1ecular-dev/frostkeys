import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserWindow, screen, type Rectangle } from 'electron';

const pages = {
  main: join(__dirname, '../renderer/renderer/index.html'),
  overlay: join(__dirname, '../renderer/overlay/index.html'),
};
const preload = join(__dirname, '../preload/index.cjs');

/** Pages that may talk to the main process. */
export const isOwnPage = (url: string): boolean =>
  Object.values(pages).some((file) => url.split(/[?#]/)[0] === pathToFileURL(file).href);

const webPreferences = { preload, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false } as const;

function lockDown(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // The copy buttons need this one. Nothing else is allowed.
  const allowed = (permission: string) => permission === 'clipboard-sanitized-write';
  win.webContents.session.setPermissionRequestHandler((_wc, permission, answer) => answer(allowed(permission)));
  win.webContents.session.setPermissionCheckHandler((_wc, permission) => allowed(permission));
}

export function createMainWindow(icon: string, bounds: Partial<Rectangle> | null): BrowserWindow {
  const visible = bounds?.x !== undefined && screen.getAllDisplays().some(({ workArea: a }) =>
    bounds.x! < a.x + a.width - 100 && bounds.x! + (bounds.width ?? 0) > a.x + 100 && bounds.y! >= a.y - 10 && bounds.y! < a.y + a.height - 60);
  // A small or strongly scaled screen has less room than the usual size takes.
  const { workArea } = visible ? screen.getDisplayMatching(bounds as Rectangle) : screen.getPrimaryDisplay();
  const win = new BrowserWindow({
    width: Math.min(bounds?.width ?? 1180, workArea.width),
    height: Math.min(bounds?.height ?? 780, workArea.height),
    ...(visible ? { x: bounds!.x, y: bounds!.y } : {}),
    minWidth: Math.min(980, workArea.width),
    minHeight: Math.min(560, workArea.height),
    frame: false,
    show: false,
    title: 'Frostkey',
    icon,
    backgroundColor: '#2b3040',
    webPreferences,
  });
  lockDown(win);
  win.once('ready-to-show', () => win.show());
  void win.loadFile(pages.main);
  return win;
}

const OVERLAY = { width: 340, height: 84 };

/** Status pill that floats above other windows and never takes focus from them. */
export function createOverlay(): BrowserWindow {
  const win = new BrowserWindow({
    ...OVERLAY,
    frame: false,
    transparent: true,
    resizable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    title: 'Frostkey status',
    webPreferences,
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  lockDown(win);
  void win.loadFile(pages.overlay);
  return win;
}

export function placeOverlay(win: BrowserWindow): void {
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  win.setBounds({ ...OVERLAY, x: Math.round(workArea.x + (workArea.width - OVERLAY.width) / 2), y: workArea.y + 12 });
}
