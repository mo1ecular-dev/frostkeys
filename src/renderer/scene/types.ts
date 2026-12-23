export type SceneTheme = 'dusk' | 'christmas';

export interface GlassRect {
  /** CSS pixels, r = corner radius. */
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
  /** 0..1, how strongly the edge bends what is behind it. */
  bend?: number;
  /** 0..1, blur of the backdrop. */
  frost?: number;
  /** 0..1, body darkening. */
  shade?: number;
  /** 0..1, rim brightness. Below about 0.3 the rim turns into an even hairline. */
  rim?: number;
  /** 0..1, rainbow caustic at the edge. */
  caustic?: number;
  /** 0..1, hover or press highlight. */
  lift?: number;
  /** 0..1, where along the width the caustic gathers: 0 the left end, 1 the right end. Follow the toggle knob with it. */
  focus?: number;
}

/** What a rect gets for every look value it leaves out. Tuned to match the reference design. */
export const GLASS_DEFAULTS = {
  bend: 0.6,
  frost: 0.45,
  shade: 0.25,
  rim: 0.6,
  caustic: 0,
  lift: 0,
  focus: 0,
} as const satisfies Required<Omit<GlassRect, 'x' | 'y' | 'w' | 'h' | 'r'>>;

export const MAX_GLASS = 24;
