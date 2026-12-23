import { useId, useMemo } from 'react';
import { useWidth } from './hooks';
import { snowOutline } from './snowOutline';

interface SnowCapProps {
  /** Corner radius of the panel the snow lies on. */
  radius?: number;
  /** Changes the shape. The same seed always gives the same snow. */
  seed?: number;
  /** Height of the deepest snow, in pixels. */
  thickness?: number;
}

export function SnowCap({ radius = 40, seed = 1, thickness = 14 }: SnowCapProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const id = useId();
  const snow = useMemo(() => (width ? snowOutline(width, radius, seed, thickness) : null), [width, radius, seed, thickness]);
  return (
    <div ref={ref} className="xmas-snowcap" aria-hidden="true">
      {snow && (
        <svg width={width} height={radius} overflow="visible">
          <defs>
            <linearGradient id={`${id}body`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={-thickness} y2="7">
              <stop offset="0" stopColor="#fff" />
              <stop offset=".45" stopColor="#eef4fd" />
              <stop offset="1" stopColor="#b3c6e4" />
            </linearGradient>
            <filter id={`${id}soft`} x="-2%" width="104%" y="-100%" height="300%"><feGaussianBlur stdDeviation="2.4" /></filter>
            <clipPath id={`${id}clip`}><path d={snow.body} /></clipPath>
          </defs>
          <path d={snow.body} fill="#0b1830" opacity=".42" transform="translate(0 3)" filter={`url(#${id}soft)`} />
          <path d={snow.body} fill={`url(#${id}body)`} />
          {/* A blurred copy of the crest, pushed down, shades the snow body away from the moonlight. */}
          <g clipPath={`url(#${id}clip)`}>
            <path d={snow.crest} fill="none" stroke="#8fa8d0" strokeWidth="5" opacity=".34" transform="translate(-2 9)" filter={`url(#${id}soft)`} />
            <path d={snow.crest} fill="none" stroke="#fff" strokeWidth="2.4" opacity=".9" />
          </g>
        </svg>
      )}
    </div>
  );
}
