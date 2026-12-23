const PATHS = {
  play: 'M8 5.5v13l10.5-6.5z',
  stop: 'M7.5 7.5h9v9h-9z',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  close: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  arrow: 'M4 12h15M13 6l6 6-6 6',
  back: 'M20 12H5M11 6l-6 6 6 6',
  up: 'M12 19V6M6 12l6-6 6 6',
  trash: 'M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12',
  copy: 'M9 9h10v10H9zM15 9V5H5v10h4',
  export: 'M12 15V4M8 8l4-4 4 4M5 14v5h14v-5',
  import: 'M12 4v11M8 11l4 4 4-4M5 14v5h14v-5',
  undo: 'M9 6L5 10l4 4M5 10h9a5 5 0 010 10h-3',
  redo: 'M15 6l4 4-4 4M19 10h-9a5 5 0 000 10h3',
  key: 'M4 7h16v10H4zM7.5 10.5h.01M11 10.5h.01M14.5 10.5h.01M8 14h8',
  text: 'M6 6h12M12 6v12M9.5 18h5',
  click: 'M9 9l9.5 4-4 1.7L12.8 19zM9 4v1.6M4 9h1.6M5.5 5.5l1.1 1.1',
  move: 'M12 4v16M4 12h16M9.5 6.5L12 4l2.5 2.5M9.5 17.5L12 20l2.5-2.5M6.5 9.5L4 12l2.5 2.5M17.5 9.5L20 12l-2.5 2.5',
  path: 'M5 18c0-8 6 0 7-6s7-2 7-7',
  scroll: 'M12 4a4 4 0 014 4v8a4 4 0 01-8 0V8a4 4 0 014-4zM12 8v3',
  wait: 'M12 5a7.5 7.5 0 100 15 7.5 7.5 0 000-15zM12 9v4l2.5 1.5',
  repeat: 'M7 7h9a3 3 0 013 3v1M17 17H8a3 3 0 01-3-3v-1M9.5 4.5L7 7l2.5 2.5M14.5 14.5L17 17l-2.5 2.5',
  launch: 'M8 5H5v14h14v-3M12 5h7v7M19 5l-8.5 8.5',
  grip: 'M9 7h.01M9 12h.01M9 17h.01M15 7h.01M15 12h.01M15 17h.01',
  hide: 'M4 4l16 16M9.5 6.2A9.6 9.6 0 0112 6c5 0 8 6 8 6a14 14 0 01-2.4 3M6.3 8.3A14 14 0 004 12s3 6 8 6a8.6 8.6 0 003-.5',
  show: 'M4 12s3-6 8-6 8 6 8 6-3 6-8 6-8-6-8-6zM12 9.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z',
  snow: 'M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9M9.8 4.6L12 6.8l2.2-2.2M9.8 19.4l2.2-2.2 2.2 2.2',
  settings: 'M5 8h8M17 8h2M5 16h2M11 16h8M15 6v4M9 14v4',
  link: 'M10 14l4-4M9 11l-2.5 2.5a3 3 0 004.2 4.2L13 15.5M15 13l2.5-2.5a3 3 0 00-4.2-4.2L11 8.5',
  file: 'M7 4h7l4 4v12H7zM14 4v4h4',
  grid: 'M5 5h5v5H5zM14 5h5v5h-5zM5 14h5v5H5zM14 14h5v5h-5z',
  target: 'M12 6a6 6 0 100 12 6 6 0 000-12zM12 3v4M12 17v4M3 12h4M17 12h4',
  more: 'M6 12h.01M12 12h.01M18 12h.01',
  search: 'M11 5a6 6 0 100 12 6 6 0 000-12zM15.5 15.5L20 20',
  spark: 'M12 4l1.8 6.2L20 12l-6.2 1.8L12 20l-1.8-6.2L4 12l6.2-1.8z',
  minimize: 'M6 12.5h12',
  maximize: 'M7 7h10v10H7z',
} as const;
export type IconName = keyof typeof PATHS;
const FILLED = new Set<IconName>(['play', 'stop']);
const DOTS = new Set<IconName>(['grip', 'more']);

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"
      fill={FILLED.has(name) ? 'currentColor' : 'none'} stroke="currentColor"
      strokeWidth={DOTS.has(name) ? 2.4 : 1.7} strokeLinecap="round" strokeLinejoin="round"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
