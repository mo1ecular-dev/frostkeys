/** A glass keycap with a frost star. The app icon in assets/icon.svg uses the same drawing. */
export function Logo({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <defs>
        <linearGradient id="logo-body" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#fff" stopOpacity=".34" /><stop offset="1" stopColor="#fff" stopOpacity=".1" /></linearGradient>
        <linearGradient id="logo-rim" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#fff" /><stop offset=".5" stopColor="#fff" stopOpacity=".25" /><stop offset="1" stopColor="#fff" stopOpacity=".9" /></linearGradient>
      </defs>
      <rect x="4" y="4" width="40" height="40" rx="13" fill="url(#logo-body)" stroke="url(#logo-rim)" strokeWidth="2" />
      <path d="M24 12.5v23M14 18.2l20 11.6M34 18.2L14 29.8M20.6 14.6l3.4 3.2 3.4-3.2M20.6 33.4l3.4-3.2 3.4 3.2" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </svg>
  );
}
