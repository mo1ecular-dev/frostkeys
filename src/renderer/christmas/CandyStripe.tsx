import type { CSSProperties } from 'react';
import { useWindowFocus } from './hooks';

interface CandyStripeProps {
  /** Lets the stripes drift, for work in progress. */
  moving?: boolean;
  className?: string;
  style?: CSSProperties;
}

/** Fills its positioned parent with candy cane stripes, for example inside a progress bar. */
export function CandyStripe({ moving = false, className = '', style }: CandyStripeProps) {
  const focused = useWindowFocus();
  return (
    <span
      className={`xmas-candy ${className}`}
      data-moving={moving || undefined}
      data-still={!focused || undefined}
      style={style}
      aria-hidden="true"
    />
  );
}
