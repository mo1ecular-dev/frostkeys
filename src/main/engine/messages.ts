import type { Macro } from '../../shared/types';

export interface RunOutcome { reason: 'finished' | 'stopped' | 'error'; error?: string }

export type ToWorker =
  | { type: 'play'; run: number; macro: Macro; waitForRelease: string[] }
  | { type: 'launched'; run: number; error: string | null };

export type FromWorker =
  | { type: 'launch'; run: number; appId: string }
  | { type: 'ended'; run: number; outcome: RunOutcome };

export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
