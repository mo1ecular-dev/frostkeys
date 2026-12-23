import { GLASS_DEFAULTS, MAX_GLASS, type GlassRect } from './types';

/** The arrays the glass shader reads, kept between frames so unchanged panels cost no redraw. */
export class GlassData {
  readonly rect = new Float32Array(MAX_GLASS * 4);
  readonly form = new Float32Array(MAX_GLASS * 4);
  readonly look = new Float32Array(MAX_GLASS * 4);
  readonly focus = new Float32Array(MAX_GLASS);
  count = 0;

  /** Returns whether anything differs from what was there before. */
  set(rects: GlassRect[]): boolean {
    let changed = false;
    const put = (to: Float32Array, at: number, ...values: number[]) => {
      values.forEach((v, i) => {
        const f = Math.fround(v);
        if (to[at + i] === f) return;
        to[at + i] = f;
        changed = true;
      });
    };
    const shown = rects.slice(0, MAX_GLASS);
    shown.forEach((given, i) => {
      const look = { ...GLASS_DEFAULTS, ...given };
      const hw = given.w / 2;
      const hh = given.h / 2;
      const half = Math.min(hw, hh);
      const r = Math.min(given.r, half);
      const zone = Math.max(Math.min(46, half * 0.8), 1);
      put(this.rect, i * 4, given.x + hw, given.y + hh, hw, hh);
      put(this.form, i * 4, r, zone, look.bend * zone * 3.8, look.frost * 10);
      put(this.look, i * 4, 1 - look.shade * 0.4, look.rim, look.caustic, look.lift);
      put(this.focus, i, (look.focus * 2 - 1) * (hw - r));
    });
    if (shown.length !== this.count) changed = true;
    this.count = shown.length;
    return changed;
  }
}
