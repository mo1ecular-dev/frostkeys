import { useSyncExternalStore } from 'react';

export interface Toast { id: number; text: string; kind: 'info' | 'error'; action?: { label: string; run: () => void } }
let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const set = (next: Toast[]) => {
  toasts = next;
  listeners.forEach((l) => l());
};

export function dismiss(id: number): void {
  set(toasts.filter((t) => t.id !== id));
}
export function toast(text: string, options: Partial<Pick<Toast, 'kind' | 'action'>> = {}): void {
  const id = nextId++;
  set([...toasts.filter((t) => t.text !== text).slice(-2), { id, text, kind: 'info', ...options }]);
  setTimeout(() => dismiss(id), options.action || options.kind === 'error' ? 8000 : 4000);
}
export const useToasts = (): Toast[] =>
  useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => toasts);
