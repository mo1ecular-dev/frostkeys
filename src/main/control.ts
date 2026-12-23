import type { AppItem, AppState, Macro, MacroDraft, MacroPatch } from '../shared/types';

/**
 * Everything the MCP server may do to the app. Implemented by the app controller.
 * Methods throw an Error with a plain, user-readable message on failure.
 */
export interface Control {
  state(): AppState;
  /** Pass 'claude' when Claude asked for it. The macro's hotkey then stays off until the person agrees. */
  createMacro(draft: MacroDraft, by?: 'claude'): Macro;
  updateMacro(id: string, patch: MacroPatch, by?: 'claude'): Macro;
  deleteMacro(id: string, by?: 'claude'): void;
  /**
   * Starts a macro on behalf of an MCP client and returns once it has started, not when it ends.
   * When settings.claudeRuns is "ask" this waits for the person to answer first, and throws if
   * they say no, do not answer within 45 seconds, or the signal is aborted meanwhile.
   */
  runMacroFor(client: string, id: string, signal: AbortSignal): Promise<void>;
  stopRun(): void;
  /** Same approval rule as runMacroFor. */
  launchAppFor(client: string, id: string, signal: AbortSignal): Promise<AppItem>;
}
