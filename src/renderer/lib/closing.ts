type Save = () => Promise<unknown>;
const saves = new Set<Save>();

/** Called before the window closes, for edits that are still waiting to be saved. */
export function beforeClosing(save: Save): () => void {
  saves.add(save);
  return () => void saves.delete(save);
}

export const listenForClosing = (): (() => void) => window.frostkey.onClosing(async () => {
  // Fields hand over what was typed when they lose focus.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  await Promise.allSettled([...saves].map((save) => save()));
});
