/** About 120 positions per second, which looks smooth and is what fast mice report to games. */
const FRAME_MS = 1000 / 120;

/** Starts and ends gently, like a hand does. */
const ease = (t: number): number => t * t * (3 - 2 * t);

/** Number of positions to send for a move of this length. */
export const framesFor = (durationMs: number): number => Math.max(1, Math.round(durationMs / FRAME_MS));

/** Whole-pixel offsets from the start for each frame. The last one is always exactly the target. */
export function glide(dx: number, dy: number, frames: number): { x: number; y: number }[] {
  return Array.from({ length: frames }, (_, i) => {
    const t = ease((i + 1) / frames);
    return { x: Math.round(dx * t), y: Math.round(dy * t) };
  });
}
