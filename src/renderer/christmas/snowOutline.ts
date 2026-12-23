import { noise } from './noise';

type Point = [x: number, y: number];

const STEP = 7;
/** Snow slides off where the corner gets steeper than this. */
const STEEPEST = (42 * Math.PI) / 180;

/** Catmull-Rom spline through the points as cubic curves. */
function curve(points: Point[]): string {
  return points.slice(1).map(([x, y], i) => {
    const [ax, ay] = points[i]!;
    const [px, py] = points[i - 1] ?? points[i]!;
    const [nx, ny] = points[i + 2] ?? [x, y];
    return `C${[ax + (x - px) / 6, ay + (y - py) / 6, x - (nx - ax) / 6, y - (ny - ay) / 6, x, y].map((v) => v.toFixed(1)).join(' ')}`;
  }).join('');
}

/** SVG paths for snow lying on the top edge of a panel. The panel's top left corner is the origin. */
export function snowOutline(width: number, radius: number, seed: number, thickness: number) {
  const r = Math.min(radius, width / 2);
  const start = r * (1 - Math.sin(STEEPEST));
  const count = Math.max(8, Math.round((width - 2 * start) / STEP));
  const top: Point[] = [];
  const bottom: Point[] = [];
  for (let i = 0; i <= count; i++) {
    const x = start + ((width - 2 * start) * i) / count;
    const side = Math.min(x, width - x);
    const edge = side < r ? r - Math.sqrt(r * r - (r - side) ** 2) : 0;
    const reach = Math.min(Math.max(side - start, 0) / Math.max(r * 0.55, 20), 1);
    // Rises steeply at first so the ends are round lips of snow, not wedges.
    const taper = Math.sqrt(reach * (2 - reach));
    const drift = 0.5 * noise(x / 118, seed) + 0.32 * noise(x / 43, seed + 7) + 0.18 * noise(x / 17, seed + 13);
    const droop = Math.max(0, noise(x / 34, seed + 21) - 0.45) * 11 + noise(x / 12, seed + 34) * 1.4;
    top.push([x, edge - thickness * (0.22 + 1.05 * drift) * taper]);
    bottom.push([x, edge + 0.6 + (1.2 + droop) * taper]);
  }
  const upper = `M${top[0]!.map((v) => v.toFixed(1)).join(' ')}${curve(top)}`;
  const under = bottom.reverse();
  return { crest: upper, body: `${upper}L${under[0]!.map((v) => v.toFixed(1)).join(' ')}${curve(under)}Z` };
}
