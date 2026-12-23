import { useEffect, useRef, type HTMLAttributes, type PointerEvent, type ReactNode, type Ref } from 'react';
import type { GlassRect, Scene } from '../scene';

type Look = Omit<GlassRect, 'x' | 'y' | 'w' | 'h' | 'r' | 'lift'>;
interface Entry { el: HTMLElement; look: Look; layer: number; lift: number; liftTarget: number }

/**
 * The large panels are drawn by the scene behind the page. This keeps the drawn shapes
 * lined up with their elements, including while those elements are moving.
 */
class GlassRegistry {
  private readonly entries = new Set<Entry>();
  private scene: Scene | null = null;
  private frame = 0;
  private trackUntil = 0;
  private readonly sizes = new ResizeObserver(() => this.refresh());

  attach(scene: Scene): () => void {
    this.scene = scene;
    const onMove = (e: Event) => { if (this.moves(e.target)) this.track(700); };
    const onResize = () => { scene.resize(); this.refresh(); };
    document.addEventListener('transitionrun', onMove);
    window.addEventListener('resize', onResize);
    this.refresh();
    return () => {
      document.removeEventListener('transitionrun', onMove);
      window.removeEventListener('resize', onResize);
      this.scene = null;
    };
  }
  add(entry: Entry): () => void {
    this.entries.add(entry);
    this.sizes.observe(entry.el);
    this.refresh();
    return () => {
      this.entries.delete(entry);
      this.sizes.unobserve(entry.el);
      this.refresh();
    };
  }
  /** Follows moving elements for a while. */
  track(ms: number): void {
    this.trackUntil = Math.max(this.trackUntil, performance.now() + ms);
    this.refresh();
  }
  refresh(): void {
    this.frame ||= requestAnimationFrame(this.draw);
  }
  private moves(target: EventTarget | null): boolean {
    return target instanceof Node && [...this.entries].some((e) => e.el === target || (target as Element).contains?.(e.el));
  }
  private readonly draw = (now: number) => {
    this.frame = 0;
    if (!this.scene) return;
    let settling = false;
    const rects = [...this.entries].sort((a, b) => a.layer - b.layer).map((e): GlassRect => {
      const box = e.el.getBoundingClientRect();
      const gap = e.liftTarget - e.lift;
      if (Math.abs(gap) > 0.01) {
        e.lift += gap * 0.25;
        settling = true;
      } else {
        e.lift = e.liftTarget;
      }
      const r = Math.min(parseFloat(getComputedStyle(e.el).borderTopLeftRadius) || 0, box.width / 2, box.height / 2);
      return { x: box.left, y: box.top, w: box.width, h: box.height, r, ...e.look, lift: e.lift };
    });
    this.scene.setGlass(rects.filter((r) => r.w > 0 && r.h > 0));
    if (settling || now < this.trackUntil) this.refresh();
  };
}
export const glass = new GlassRegistry();

interface GlassProps extends HTMLAttributes<HTMLElement> {
  as?: 'div' | 'button' | 'section' | 'form' | 'nav';
  look?: Look;
  /** Higher layers sit on top and bend the ones below. */
  layer?: number;
  interactive?: boolean;
  disabled?: boolean;
  type?: string;
  children?: ReactNode;
  ref?: Ref<HTMLElement>;
}

export function Glass({ as: Tag = 'div', look = {}, layer = 0, interactive, className = '', children, ref, ...rest }: GlassProps) {
  const el = useRef<HTMLElement>(null);
  const entry = useRef<Entry | null>(null);
  useEffect(() => {
    const e: Entry = { el: el.current!, look, layer, lift: 0, liftTarget: 0 };
    entry.current = e;
    return glass.add(e);
    // The look is kept current by the effect below without registering again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layer]);
  const key = JSON.stringify(look);
  useEffect(() => {
    entry.current!.look = JSON.parse(key) as Look;
    glass.refresh();
  }, [key]);

  const lift = (to: number) => () => {
    if (!entry.current || rest.disabled) return;
    entry.current.liftTarget = to;
    glass.refresh();
  };
  const hover = interactive
    ? { onPointerEnter: lift(0.5), onPointerLeave: lift(0), onPointerDown: (e: PointerEvent<HTMLElement>) => { lift(1)(); rest.onPointerDown?.(e); }, onPointerUp: lift(0.5) }
    : {};
  // The tag varies, so the element type cannot be narrowed further here.
  const Any = Tag as 'div';
  return (
    <Any
      {...(rest as HTMLAttributes<HTMLDivElement>)}
      {...hover}
      ref={(node: HTMLDivElement | null) => {
        el.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref) ref.current = node;
      }}
      className={`glass ${className}`}
    >
      {children}
    </Any>
  );
}
