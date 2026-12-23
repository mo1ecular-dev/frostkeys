import { writeFile } from 'node:fs/promises';
import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { CHANNEL, METHODS, type Method } from '../shared/ipc';
import type { AppState, ConnectInfo, Macro, MacroDraft, MacroPatch, Result, Settings } from '../shared/types';
import type { Assistant } from './assistant';
import { message, type Controller, type OwnWindow } from './controller';
import { IMPORT_EXTENSIONS } from './importers';
import { isOwnPage } from './windows';

interface Services {
  controller: Controller;
  assistant: Assistant;
  mainWindow(): BrowserWindow;
  setCapturing(on: boolean): void;
  connectInfo(): ConnectInfo;
  connectClaudeDesktop(): Promise<void>;
  connectClaudeCode(): Promise<void>;
}
type Sender = { from: OwnWindow };

export function registerIpc(s: Services): void {
  const { controller: c, assistant } = s;
  let picking: AbortController | null = null;

  const handlers: Record<Method, (args: unknown[], sender: Sender) => unknown> = {
    getState: () => c.state(),

    createMacro: ([draft]) => c.createMacro(draft as MacroDraft),
    updateMacro: ([id, patch]) => c.updateMacro(str(id), patch as MacroPatch),
    deleteMacro: ([id]) => c.deleteMacro(str(id)),
    undo: ([id]) => c.undo(str(id)),
    clearChanges: () => c.clearChanges(),
    confirmMacro: ([id, updatedAt]) => c.confirmMacro(str(id), Number(updatedAt)),
    duplicateMacro: ([id]) => c.duplicateMacro(str(id)),
    importMacros: async () => {
      const { filePaths } = await dialog.showOpenDialog(s.mainWindow(), {
        title: 'Import macros',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Macros', extensions: IMPORT_EXTENSIONS.map((e) => e.replace(/^\./, '')) }, { name: 'All files', extensions: ['*'] }],
      });
      return c.importPaths(filePaths);
    },
    importPaths: ([paths]) => c.importPaths(strings(paths)),
    exportMacros: async ([list]) => {
      const ids = strings(list);
      const text = c.exportText(ids);
      const only = ids.length === 1 ? c.state().macros.find((m: Macro) => m.id === ids[0])?.name : undefined;
      const { filePath } = await dialog.showSaveDialog(s.mainWindow(), {
        title: 'Export macros',
        defaultPath: `${(only ?? 'My macros').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').trim() || 'Macro'}.frostkey`,
        filters: [{ name: 'Frostkey macros', extensions: ['frostkey'] }],
      });
      if (!filePath) return false;
      await writeFile(filePath, text, 'utf8');
      return true;
    },

    runMacro: ([id]) => c.runMacro(str(id)),
    stop: (_a, sender) => c.stopEverything(sender.from),
    startRecording: () => c.startRecording(false),
    finishRecording: (_a, sender) => c.finishRecording(sender.from),
    cancelRecording: () => c.cancelRecording(),
    pickPoint: async () => {
      picking?.abort();
      const mine = (picking = new AbortController());
      const timer = setTimeout(() => mine.abort(), 60_000);
      try {
        return await c.pickPoint(mine.signal);
      } finally {
        clearTimeout(timer);
        if (picking === mine) picking = null;
      }
    },
    setCapturing: ([on]) => s.setCapturing(on === true),

    addAppFromFile: async () => {
      const { filePaths } = await dialog.showOpenDialog(s.mainWindow(), {
        title: 'Add apps',
        properties: ['openFile', 'multiSelections', 'dontAddToRecent'],
        filters: process.platform === 'win32'
          ? [{ name: 'Apps and shortcuts', extensions: ['exe', 'lnk', 'url', 'bat', 'cmd'] }, { name: 'All files', extensions: ['*'] }]
          : [],
      });
      return filePaths.length ? c.addAppFiles(filePaths) : [];
    },
    addAppPaths: ([paths]) => c.addAppFiles(strings(paths).slice(0, 50)),
    addAppLink: ([name, url]) => c.addAppLink(str(name), str(url)),
    addInstalledApp: ([target]) => c.addInstalledApp(str(target)),
    listInstalledApps: () => c.listInstalledApps(),
    updateApp: ([id, patch]) => c.updateApp(str(id), record(patch)),
    removeApp: ([id]) => c.removeApp(str(id)),
    reorderApps: ([ids]) => c.reorderApps(strings(ids)),
    launchApp: ([id]) => c.launchApp(str(id)),

    updateSettings: ([patch]) => c.updateSettings(record(patch) as Partial<Settings>),

    sendChat: ([text]) => assistant.send(str(text)),
    stopChat: () => { c.cancelClaudeCountdown(); return assistant.stop(); },
    clearChat: () => { c.cancelClaudeCountdown(); return assistant.clear(); },
    answerApproval: ([id, allow]) => c.answerApproval(str(id), allow === true),
    getConnectInfo: () => s.connectInfo(),
    connectClaudeDesktop: () => { c.onlyThePerson(); return s.connectClaudeDesktop(); },
    connectClaudeCode: () => { c.onlyThePerson(); return s.connectClaudeCode(); },

    windowMinimize: () => s.mainWindow().minimize(),
    windowToggleMaximize: () => {
      const win = s.mainWindow();
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    },
    windowClose: () => s.mainWindow().close(),
    openExternal: async ([url]) => {
      if (!/^https:\/\//i.test(str(url))) throw new Error('Only web links can be opened.');
      await shell.openExternal(str(url));
    },
  };

  ipcMain.handle(CHANNEL.call, async (event, method: unknown, ...args: unknown[]) => {
    const frame = event.senderFrame;
    if (!frame || frame.parent || !isOwnPage(frame.url) || !METHODS.includes(method as Method)) {
      return { ok: false, error: 'Not allowed.' } satisfies Result;
    }
    const sender = { from: BrowserWindow.fromWebContents(event.sender) === s.mainWindow() ? 'main' : 'overlay' } as const;
    try {
      const value = await handlers[method as Method](args, sender);
      // getState is the only call without a Result wrapper, see FrostkeyApi.
      return method === 'getState' ? (value as AppState) : { ok: true, value };
    } catch (e) {
      return { ok: false, error: message(e) } satisfies Result;
    }
  });
}

function str(v: unknown): string {
  if (typeof v !== 'string') throw new Error('Unexpected request.');
  return v;
}
function strings(v: unknown): string[] {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw new Error('Unexpected request.');
  return v as string[];
}
function record(v: unknown): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('Unexpected request.');
  return v as Record<string, unknown>;
}
