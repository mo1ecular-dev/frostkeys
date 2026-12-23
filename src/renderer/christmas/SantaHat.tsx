import { useId } from 'react';

export function SantaHat({ size = 20 }: { size?: number }) {
  const id = useId();
  return (
    <svg className="xmas-static" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id={`${id}felt`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ff6a5e" />
          <stop offset=".5" stopColor="#e02f3a" />
          <stop offset="1" stopColor="#9c1226" />
        </linearGradient>
        <linearGradient id={`${id}fur`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" />
          <stop offset="1" stopColor="#cfdcf0" />
        </linearGradient>
      </defs>
      <path d="M4 23C5 12.5 10 4.6 16.6 4.2c5.6-.3 10.4 4.6 11.6 11.4-2.6-3-5-4.3-7.2-4.1 2.6 3 4 6.9 4.3 11.500Z" fill={`url(#${id}felt)`} />
      <path d="M21 11.500c-2.3.2-4.6 1.3-6.6 3.3 1.6-3 3.7-4.6 6.6-3.300Z" fill="#7d0c1e" opacity=".55" />
      <path d="M8.5 18.500c.9-5.3 3-9.3 6.3-11.6" fill="none" stroke="#ffa79c" strokeWidth="1.5" strokeLinecap="round" opacity=".75" />
      <path d="M3.6 20.900c1.7-1.5 3.3-.3 4.3-.8 1.6-.9 2.9-.6 4.2-.1 1.5-.8 3.2-.8 4.6 0 1.5-.7 3-.6 4.3.1 1.5-.5 3.6-.4 4.7 1 1.9 1.5 1.7 5.2-.2 6.3-1.5 1.2-3.3.4-4.5.9-1.5.7-2.9.5-4.2 0-1.5.6-3 .6-4.4 0-1.6.6-3 .5-4.3-.1-1.7.3-3.5.2-4.6-1-1.7-1.4-1.7-5 .1-6.300Z" fill={`url(#${id}fur)`} />
      <circle cx="28" cy="17" r="3.7" fill={`url(#${id}fur)`} />
    </svg>
  );
}
