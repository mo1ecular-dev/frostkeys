const MIN_GAP_MS = 50;

/** Tells listeners about changes: at once when it matters, otherwise at most 20 times a second. */
export function createNotifier() {
  const listeners = new Set<() => void>();
  let timer: NodeJS.Timeout | null = null;
  let last = 0;

  function now(): void {
    if (timer) clearTimeout(timer);
    timer = null;
    last = performance.now();
    for (const listener of [...listeners]) listener();
  }
  return {
    now,
    soon(): void {
      timer ??= setTimeout(now, Math.max(0, last + MIN_GAP_MS - performance.now()));
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    dispose(): void {
      if (timer) clearTimeout(timer);
      listeners.clear();
    },
  };
}
