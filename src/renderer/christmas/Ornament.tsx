import { useId } from 'react';

const GLASS = {
  red: ['#ff9a8c', '#e23a44', '#a3142a', '#5e0719'],
  gold: ['#fff0bd', '#f0b64a', '#b9761b', '#6b3d08'],
  green: ['#a9f0c4', '#2f9d68', '#14633f', '#073321'],
} as const;

interface OrnamentProps {
  /** Width and height in pixels. */
  size?: number;
  color?: keyof typeof GLASS;
}

export function Ornament({ size = 48, color = 'red' }: OrnamentProps) {
  const id = useId();
  const [light, main, dark, deep] = GLASS[color];
  return (
    <svg className="xmas-static" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <radialGradient id={`${id}ball`} cx=".36" cy=".30" r=".78">
          <stop offset="0" stopColor={light} />
          <stop offset=".28" stopColor={main} />
          <stop offset=".72" stopColor={dark} />
          <stop offset="1" stopColor={deep} />
        </radialGradient>
        <linearGradient id={`${id}gold`} x1="0" x2="1">
          <stop offset="0" stopColor="#8f5a14" />
          <stop offset=".3" stopColor="#ffe9ad" />
          <stop offset=".6" stopColor="#dda040" />
          <stop offset="1" stopColor="#8a5512" />
        </linearGradient>
        <radialGradient id={`${id}shine`}>
          <stop offset="0" stopColor="#fff" stopOpacity=".9" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}bounce`} cx=".5" cy=".5" r=".5">
          <stop offset=".84" stopColor="#ffd9a0" stopOpacity="0" />
          <stop offset="1" stopColor="#ffd9a0" stopOpacity=".55" />
        </radialGradient>
        <clipPath id={`${id}clip`}><circle cx="32" cy="35" r="27.5" /></clipPath>
        <linearGradient id={`${id}low`} x1="0" y1="0" x2="1" y2="1">
          <stop offset=".55" stopColor="#000" />
          <stop offset="1" stopColor="#fff" />
        </linearGradient>
        <mask id={`${id}mask`}><rect width="64" height="64" fill={`url(#${id}low)`} /></mask>
      </defs>
      <circle cx="32" cy="35" r="27.5" fill={`url(#${id}ball)`} />
      <g clipPath={`url(#${id}clip)`} fill="none" stroke={`url(#${id}gold)`}>
        <path d="M2 26Q32 37 62 26" strokeWidth="1.5" opacity=".85" />
        <path d="M2 47.500Q32 60 62 47.5" strokeWidth="1.5" opacity=".85" />
      </g>
      <g transform="translate(32 42.5)" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" fill="none" opacity=".92">
        {[0, 60, 120, 180, 240, 300].map((a) => (
          <path key={a} transform={`rotate(${a})`} d="M0 0V-8.600M-2.3 -7.300L0 -5.2 2.3 -7.3" />
        ))}
      </g>
      <circle cx="32" cy="35" r="27.5" fill={`url(#${id}bounce)`} mask={`url(#${id}mask)`} />
      <ellipse cx="21.5" cy="22" rx="10.5" ry="7" transform="rotate(-38 21.5 22)" fill={`url(#${id}shine)`} />
      <path d="M13.5 27.500C14.9 22.6 18 18.7 22.3 16.7" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" opacity=".85" />
      <path d="M26.5 3.600h11l1 5.400c-3.9 1.2-9.1 1.2-13 0Z" fill={`url(#${id}gold)`} />
      <path d="M28.6 3.800a3.4 3.4 0 0 1 6.8 0" fill="none" stroke={`url(#${id}gold)`} strokeWidth="1.5" />
    </svg>
  );
}
