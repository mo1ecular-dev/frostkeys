/** Shared contract between main, preload, renderer, overlay and the MCP server. */

export type MouseButton = 'left' | 'right' | 'middle';

interface StepBase {
  id: string;
  /** Skipped during playback when true. */
  off?: boolean;
}

export interface KeyStep extends StepBase {
  type: 'key';
  /** KeyboardEvent.code, see keys.ts. */
  code: string;
  action: 'tap' | 'down' | 'up';
  /** How long a tap stays pressed. Ignored for down and up. */
  holdMs: number;
}
export interface TextStep extends StepBase {
  type: 'text';
  text: string;
  /** Pause after each character. */
  delayMs: number;
}
export interface ClickStep extends StepBase {
  type: 'click';
  button: MouseButton;
  action: 'click' | 'double' | 'down' | 'up';
  /** Screen position in physical pixels. null clicks wherever the pointer is. */
  at: { x: number; y: number } | null;
  /** How long a click stays pressed. Ignored for down and up. */
  holdMs: number;
}
export interface MoveStep extends StepBase {
  type: 'move';
  /** relative sends raw mouse motion, which is what 3D games read for the camera. */
  mode: 'absolute' | 'relative';
  x: number;
  y: number;
  /** 0 jumps straight there. */
  durationMs: number;
}
/** A recorded mouse trail kept as one editable step. */
export interface PathStep extends StepBase {
  type: 'path';
  /** [milliseconds since the previous point, x, y] in physical pixels. */
  points: [number, number, number][];
}
export interface ScrollStep extends StepBase {
  type: 'scroll';
  /** Wheel notches. Positive dy scrolls down, positive dx scrolls right. */
  dx: number;
  dy: number;
}
export interface WaitStep extends StepBase {
  type: 'wait';
  ms: number;
}
export interface RepeatStep extends StepBase {
  type: 'repeat';
  times: number;
  steps: Step[];
}
export interface LaunchStep extends StepBase {
  type: 'launch';
  appId: string;
}

export type Step =
  | KeyStep | TextStep | ClickStep | MoveStep | PathStep | ScrollStep | WaitStep | RepeatStep | LaunchStep;
export type StepType = Step['type'];

export interface Hotkey {
  code: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

export interface Playback {
  mode: 'once' | 'times' | 'until-stopped';
  /** Used when mode is "times". */
  times: number;
  /** 0.25 to 4. Scales every delay. */
  speed: number;
  /** Pause between rounds. */
  gapMs: number;
}

export interface Macro {
  id: string;
  name: string;
  hotkey: Hotkey | null;
  playback: Playback;
  steps: Step[];
  createdAt: number;
  updatedAt: number;
  lastRunAt: number | null;
  runCount: number;
  /**
   * Who put something in this macro that the person has not agreed to yet. See needsLook() for when
   * that keeps its hotkey off and makes Play ask first.
   */
  unconfirmed?: 'claude' | 'import';
}
/** What a caller may set on a macro. */
export type MacroDraft = Pick<Macro, 'name' | 'steps'> & Partial<Pick<Macro, 'hotkey' | 'playback'>>;
export type MacroPatch = Partial<Pick<Macro, 'name' | 'steps' | 'hotkey' | 'playback'>>;

export interface AppItem {
  id: string;
  name: string;
  kind: 'file' | 'url';
  /** Absolute path for files, or a URL such as https:, steam: or roblox-player:. */
  target: string;
  /** Command line arguments. Files only. */
  args: string;
  /** PNG data URL, or null to show a letter tile. */
  icon: string | null;
  addedAt: number;
  launchCount: number;
  lastLaunchedAt: number | null;
}
export interface InstalledApp {
  name: string;
  target: string;
}

export interface Settings {
  /** Master switch for macro hotkeys. */
  hotkeysOn: boolean;
  recordHotkey: Hotkey;
  stopHotkey: Hotkey;
  recordMouseMoves: boolean;
  /** Seconds before recording starts. */
  recordCountdown: number;
  /** Seconds before a macro started from inside the app begins, so the target window can take focus. */
  playCountdown: number;
  /** Small always-on-top status pill while recording or running. */
  overlay: boolean;
  christmas: boolean;
  reduceMotion: boolean;
  launchAtLogin: boolean;
  closeToTray: boolean;
  mcpOn: boolean;
  /** Whether Claude must ask before running a macro or opening an app. */
  claudeRuns: 'ask' | 'allow';
}

export type RunStatus = 'idle' | 'countdown' | 'running';
export interface RunState {
  status: RunStatus;
  macroId: string | null;
  macroName: string | null;
  /** 1-based round, 0 before the first one. */
  round: number;
  /** null when repeating until stopped. */
  rounds: number | null;
  /** Id of the step being played. */
  stepId: string | null;
  /** 0 to 1 through the current round. */
  progress: number;
  /** Epoch ms when the countdown ends, while status is countdown. */
  startsAt: number | null;
}
export interface RecordState {
  status: 'idle' | 'countdown' | 'recording';
  startsAt: number | null;
  startedAt: number | null;
  /** Number of events captured so far. */
  events: number;
}

export interface McpState {
  status: 'off' | 'starting' | 'on' | 'error';
  error: string | null;
  /** MCP clients seen in the last few minutes, most recent first. */
  clients: { name: string; lastSeen: number }[];
}
export interface ClaudeActivity {
  id: string;
  at: number;
  /** MCP client name, e.g. "claude-ai" or "claude-code". */
  client: string;
  /** Plain sentence, e.g. 'Created "Auto fisher"'. */
  text: string;
  ok: boolean;
}
export interface ApprovalRequest {
  id: string;
  at: number;
  client: string;
  kind: 'run' | 'launch';
  /** Name of the macro or app. */
  name: string;
  /** One line describing what will happen. */
  detail: string;
  /** What the macro does, one line for each step. Empty for apps. */
  steps: string[];
  /** When Claude last changed this macro, if the person has not looked at it since. */
  changedAt: number | null;
}
/** Something Claude did to a macro that can be taken back. */
export interface ClaudeChange {
  id: string;
  at: number;
  /** 'undone' is a change that was taken back and can be put in place again. */
  kind: 'changed' | 'deleted' | 'undone';
  /** Name of the macro in the version that would come back. */
  name: string;
}
export interface ChatMessage {
  id: string;
  /** A notice is something Frostkey says that is not a problem, such as "Stopped." */
  role: 'user' | 'assistant' | 'error' | 'notice';
  text: string;
  /** Plain sentences for the tools used while writing this message. */
  actions: string[];
  streaming: boolean;
}
export interface AssistantState {
  /** Whether the Claude Code command was found on this computer. */
  claudeCode: 'checking' | 'found' | 'missing';
  busy: boolean;
  messages: ChatMessage[];
}

export interface AppState {
  version: string;
  platform: 'win32' | 'linux' | 'darwin';
  macros: Macro[];
  apps: AppItem[];
  settings: Settings;
  run: RunState;
  record: RecordState;
  mcp: McpState;
  activity: ClaudeActivity[];
  approvals: ApprovalRequest[];
  /** What Claude changed or deleted and can be taken back, newest first. */
  changes: ClaudeChange[];
  assistant: AssistantState;
  /** Waiting for the person to click a spot on the screen. */
  picking: boolean;
  /** Hotkeys the system refused to register, usually because another app owns them. */
  hotkeyConflicts: string[];
}

export interface ImportReport {
  /** The new macro ids, empty when nothing could be read. */
  added: string[];
  /** Files that failed, or lines that were skipped. Plain sentences. */
  notes: string[];
  /** Added macros whose hotkeys are off until the person agrees. */
  waiting: string[];
}

export type Result<T = void> = { ok: true; value: T } | { ok: false; error: string };

export interface ConnectInfo {
  /** One line to paste in a terminal. */
  claudeCodeCommand: string;
  /** JSON for any other MCP client. */
  configJson: string;
}

/** window.frostkey in the renderer. Every call resolves, failures come back as { ok: false }. */
export interface FrostkeyApi {
  getState(): Promise<AppState>;
  /** Only the parts that changed, so long macros are not copied on every progress tick. */
  onPatch(listener: (patch: Partial<AppState>) => void): () => void;

  createMacro(draft: MacroDraft): Promise<Result<Macro>>;
  updateMacro(id: string, patch: MacroPatch): Promise<Result<Macro>>;
  /** Resolves to an id for undo(). */
  deleteMacro(id: string): Promise<Result<string>>;
  /** Takes back a deletion, or something Claude changed. A change can be put in place again with the same id. */
  undo(changeId: string): Promise<Result>;
  /** Forgets the earlier versions of what Claude changed and deleted. */
  clearChanges(): Promise<Result>;
  /**
   * The person agrees to what Claude or an imported file put in a macro, which turns its hotkey on.
   * updatedAt says which version they saw.
   */
  confirmMacro(id: string, updatedAt: number): Promise<Result>;
  duplicateMacro(id: string): Promise<Result<Macro>>;
  /** Opens a file picker. */
  importMacros(): Promise<Result<ImportReport>>;
  /** Files dropped onto the window. */
  importDropped(files: File[]): Promise<Result<ImportReport>>;
  /** Opens a save dialog. Resolves to false when cancelled. */
  exportMacros(ids: string[]): Promise<Result<boolean>>;

  runMacro(id: string): Promise<Result>;
  stop(): Promise<Result>;
  startRecording(): Promise<Result>;
  /** Stops and saves the recording as a new macro. null when nothing was captured. */
  finishRecording(): Promise<Result<Macro | null>>;
  cancelRecording(): Promise<Result>;
  /** Fires when a recording was saved, including through the hotkey. */
  onRecorded(listener: (macroId: string) => void): () => void;
  /** Fires when macros were added by opening a file in Windows. */
  onImported(listener: (report: ImportReport) => void): () => void;
  /** Something the person should know that no button press was waiting for. */
  onNotice(listener: (text: string) => void): () => void;
  /** Waits for the next click anywhere on screen and returns its position. null on Escape. */
  pickPoint(): Promise<Result<{ x: number; y: number } | null>>;
  /** Pauses global hotkeys while a hotkey field is listening. */
  setCapturing(on: boolean): Promise<Result>;

  /** Opens a file picker. */
  addAppFromFile(): Promise<Result<AppItem[]>>;
  addDroppedApps(files: File[]): Promise<Result<AppItem[]>>;
  addAppLink(name: string, url: string): Promise<Result<AppItem>>;
  addInstalledApp(target: string): Promise<Result<AppItem>>;
  listInstalledApps(): Promise<Result<InstalledApp[]>>;
  updateApp(id: string, patch: Partial<Pick<AppItem, 'name' | 'args'>>): Promise<Result<AppItem>>;
  /** Resolves to an id for undo(). */
  removeApp(id: string): Promise<Result<string>>;
  reorderApps(ids: string[]): Promise<Result>;
  launchApp(id: string): Promise<Result>;

  updateSettings(patch: Partial<Settings>): Promise<Result<Settings>>;

  sendChat(text: string): Promise<Result>;
  stopChat(): Promise<Result>;
  clearChat(): Promise<Result>;
  answerApproval(id: string, allow: boolean): Promise<Result>;
  getConnectInfo(): Promise<Result<ConnectInfo>>;
  /** Builds the Claude Desktop extension and opens it, which shows Claude's own install prompt. */
  connectClaudeDesktop(): Promise<Result>;
  connectClaudeCode(): Promise<Result>;

  /** The window is about to close. It waits a moment for `save`. */
  onClosing(save: () => Promise<void>): () => void;
  window: { minimize(): void; toggleMaximize(): void; close(): void };
  openExternal(url: string): Promise<Result>;
}
