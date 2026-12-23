import { useSyncExternalStore } from 'react';
import type { AppState, FrostkeyApi, Result } from '../../shared/types';
import { toast } from './toast';

declare global {
  interface Window { frostkey: FrostkeyApi }
}

let state: AppState;
const listeners = new Set<() => void>();

export async function connect(): Promise<void> {
  // Listen first, so nothing that changes while the first state is on its way gets lost.
  const early: Partial<AppState>[] = [];
  let ready = false;
  window.frostkey.onPatch((patch) => {
    if (!ready) return void early.push(patch);
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  });
  state = Object.assign({}, await window.frostkey.getState(), ...early);
  ready = true;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
/** Reads part of the app state. The selector must return a stored value, not a new object. */
export const useApp = <T,>(select: (s: AppState) => T): T => useSyncExternalStore(subscribe, () => select(state));
export const getApp = (): AppState => state;

/** Runs a request, shows the reason when it fails, and returns its value or undefined. */
export async function run<T>(request: Promise<Result<T>>): Promise<T | undefined> {
  const result = await request;
  if (result.ok) return result.value;
  toast(result.error, { kind: 'error' });
  return undefined;
}
