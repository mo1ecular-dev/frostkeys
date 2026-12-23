import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import { CHANNEL, type Method } from '../shared/ipc';
import type { FrostkeyApi } from '../shared/types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the FrostkeyApi type below is the real contract
const call = (method: Method, ...args: unknown[]): Promise<any> => ipcRenderer.invoke(CHANNEL.call, method, ...args);

function listen<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_e: IpcRendererEvent, value: T) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
}
const paths = (files: File[]) => files.map((f) => webUtils.getPathForFile(f)).filter(Boolean);

const api: FrostkeyApi = {
  getState: () => call('getState'),
  onPatch: (l) => listen(CHANNEL.patch, l),

  createMacro: (draft) => call('createMacro', draft),
  updateMacro: (id, patch) => call('updateMacro', id, patch),
  deleteMacro: (id) => call('deleteMacro', id),
  undo: (id) => call('undo', id),
  clearChanges: () => call('clearChanges'),
  confirmMacro: (id, updatedAt) => call('confirmMacro', id, updatedAt),
  duplicateMacro: (id) => call('duplicateMacro', id),
  importMacros: () => call('importMacros'),
  importDropped: (files) => call('importPaths', paths(files)),
  exportMacros: (ids) => call('exportMacros', ids),

  runMacro: (id) => call('runMacro', id),
  stop: () => call('stop'),
  startRecording: () => call('startRecording'),
  finishRecording: () => call('finishRecording'),
  cancelRecording: () => call('cancelRecording'),
  onRecorded: (l) => listen(CHANNEL.recorded, l),
  onImported: (l) => listen(CHANNEL.imported, l),
  onNotice: (l) => listen(CHANNEL.notice, l),
  pickPoint: () => call('pickPoint'),
  setCapturing: (on) => call('setCapturing', on),

  addAppFromFile: () => call('addAppFromFile'),
  addDroppedApps: (files) => call('addAppPaths', paths(files)),
  addAppLink: (name, url) => call('addAppLink', name, url),
  addInstalledApp: (target) => call('addInstalledApp', target),
  listInstalledApps: () => call('listInstalledApps'),
  updateApp: (id, patch) => call('updateApp', id, patch),
  removeApp: (id) => call('removeApp', id),
  reorderApps: (ids) => call('reorderApps', ids),
  launchApp: (id) => call('launchApp', id),

  updateSettings: (patch) => call('updateSettings', patch),

  sendChat: (text) => call('sendChat', text),
  stopChat: () => call('stopChat'),
  clearChat: () => call('clearChat'),
  answerApproval: (id, allow) => call('answerApproval', id, allow),
  getConnectInfo: () => call('getConnectInfo'),
  connectClaudeDesktop: () => call('connectClaudeDesktop'),
  connectClaudeCode: () => call('connectClaudeCode'),

  // Sent after the last edits, on the same channel, so those arrive first.
  onClosing: (save) => listen(CHANNEL.closing, () => void save().finally(() => ipcRenderer.send(CHANNEL.closed))),
  window: {
    minimize: () => void call('windowMinimize'),
    toggleMaximize: () => void call('windowToggleMaximize'),
    close: () => void call('windowClose'),
  },
  openExternal: (url) => call('openExternal', url),
};
contextBridge.exposeInMainWorld('frostkey', api);
