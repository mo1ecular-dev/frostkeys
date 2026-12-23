/** Names of the request channels, shared so that preload and main cannot drift apart. */
export const METHODS = [
  'getState',
  'createMacro', 'updateMacro', 'deleteMacro', 'undo', 'clearChanges', 'confirmMacro', 'duplicateMacro', 'importMacros', 'importPaths', 'exportMacros',
  'runMacro', 'stop', 'startRecording', 'finishRecording', 'cancelRecording', 'pickPoint', 'setCapturing',
  'addAppFromFile', 'addAppPaths', 'addAppLink', 'addInstalledApp', 'listInstalledApps', 'updateApp', 'removeApp', 'reorderApps', 'launchApp',
  'updateSettings',
  'sendChat', 'stopChat', 'clearChat', 'answerApproval', 'getConnectInfo', 'connectClaudeDesktop', 'connectClaudeCode',
  'windowMinimize', 'windowToggleMaximize', 'windowClose', 'openExternal',
] as const;
export type Method = (typeof METHODS)[number];

export const CHANNEL = { call: 'frostkey:call', patch: 'frostkey:patch', recorded: 'frostkey:recorded', imported: 'frostkey:imported', notice: 'frostkey:notice', closing: 'frostkey:closing', closed: 'frostkey:closed' } as const;
