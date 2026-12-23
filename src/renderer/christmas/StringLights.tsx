import { useId, type ReactNode } from 'react';
import { useWidth, useWindowFocus } from './hooks';
import { noise } from './noise';

interface StringLightsProps {
  /** How far the lowest bulb hangs down, in pixels. */
  height?: number;
  /** Space kept free at the left and right end of the window, in pixels. */
  inset?: number | [left: number, right: number];
}

const COLORS = [
  { glass: '#c8323a', lit: '#ff5a52', core: '#ffd9cf' },
  { glass: '#c98a2b', lit: '#ffbe4d', core: '#fff3d2' },
  { glass: '#2c8a5b', lit: '#4fe39a', core: '#dcffe9' },
  { glass: '#4a78b8', lit: '#86bcff', core: '#eef6ff' },
];
const SWAG = 176;
const PER_SWAG = 5;
const BULB = 12;

export function StringLights({ height = 20, inset = 0 }: StringLightsProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const focused = useWindowFocus();
  const id = useId();
  const [left, right] = typeof inset === 'number' ? [inset, inset] : inset;

  const swags = Math.max(1, Math.round(width / SWAG));
  const sag = (swag: number) => (height - BULB - 2) * (0.78 + 0.22 * noise(swag * 1.7, 4));
  const bulbs = Array.from({ length: swags * PER_SWAG }, (_, i) => {
    const swag = Math.floor(i / PER_SWAG);
    const t = ((i % PER_SWAG) + 0.5) / PER_SWAG;
    return {
      key: i,
      x: `${((swag + t) / swags) * 100}%`,
      y: 1 + 4 * t * (1 - t) * sag(swag),
      turn: (0.5 - t) * 16 + (noise(i * 3.1, 9) - 0.5) * 14,
      color: i % COLORS.length,
    };
  });
  const wire = Array.from({ length: swags }, (_, i) => `Q${i * 100 + 50} ${1 + sag(i) * 2} ${i * 100 + 100} 1`).join('');
  const place = (color: number | null, draw: (color: number) => ReactNode) =>
    bulbs.filter((b) => color === null || b.color === color).map((b) => (
      <svg key={b.key} x={b.x} y={b.y} overflow="visible">
        <g transform={`rotate(${b.turn})`}>{draw(b.color)}</g>
      </svg>
    ));

  return (
    <div ref={ref} className="xmas-lights" data-still={!focused || undefined} style={{ left, right, height: height + 22 }} aria-hidden="true">
      <svg>
        <svg viewBox={`0 0 ${swags * 100} ${height}`} width="100%" height={height} preserveAspectRatio="none">
          <path d={`M0 1${wire}`} className="xmas-wire" />
        </svg>
        {place(null, (c) => (
          <>
            <path d="M-2.1 2.6C-4.3 5 -3.5 9.6 0 12 3.5 9.6 4.3 5 2.1 2.6Z" fill={COLORS[c]!.glass} />
            <rect x="-2.1" y="-.6" width="4.2" height="3.8" rx="1" className="xmas-socket" />
          </>
        ))}
      </svg>
      {COLORS.map((color, c) => (
        <svg key={color.lit} className="xmas-glow" style={{ animationDuration: `${3.4 + c * 0.9}s`, animationDelay: `${-c * 1.7}s` }}>
          <defs>
            <radialGradient id={`${id}halo${c}`}>
              <stop offset="0" stopColor={color.lit} stopOpacity=".62" />
              <stop offset=".35" stopColor={color.lit} stopOpacity=".2" />
              <stop offset="1" stopColor={color.lit} stopOpacity="0" />
            </radialGradient>
            <radialGradient id={`${id}lit${c}`} cx=".5" cy=".42" r=".6">
              <stop offset="0" stopColor={color.core} />
              <stop offset=".75" stopColor={color.lit} />
            </radialGradient>
          </defs>
          {place(c, () => (
            <>
              <circle cy="7" r="19" fill={`url(#${id}halo${c})`} />
              <path d="M-1.9 3.2C-3.9 5.2 -3.2 9.4 0 11.6 3.2 9.4 3.9 5.2 1.9 3.2Z" fill={`url(#${id}lit${c})`} />
            </>
          ))}
        </svg>
      ))}
    </div>
  );
}
