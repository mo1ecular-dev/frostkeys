import type { GlassRect } from '../../src/renderer/scene';

/** The panels of the reference picture, in its 1788x1005 frame. */
export const REFERENCE: GlassRect[] = [
  { x: 441, y: 151, w: 855, h: 404, r: 70 },
  { x: 745, y: 171, w: 529, h: 113, r: 40 },
  { x: 745, y: 297, w: 529, h: 112, r: 40 },
  { x: 745, y: 422, w: 529, h: 113, r: 40 },
  { x: 441, y: 589, w: 185, h: 114, r: 57, caustic: 1 },
  { x: 635, y: 589, w: 570, h: 114, r: 57 },
  { x: 1220, y: 608, w: 76, h: 76, r: 38 },
  { x: 441, y: 741, w: 539, h: 114, r: 57, rim: 0.12, shade: 0.12, bend: 0.25 },
  { x: 624, y: 754, w: 173, h: 88, r: 44 },
  { x: 1011, y: 741, w: 285, h: 114, r: 57 },
];
