import { GlassData } from './glass';
import { Renderer } from './renderer';
import { loadSky } from './sky';
import type { GlassRect, SceneTheme } from './types';

export { skyBackground, skyGradient } from './sky';
export { GLASS_DEFAULTS, MAX_GLASS } from './types';
export type { GlassRect, SceneTheme } from './types';

export interface Scene {
  /** False when WebGL2 is missing. Show `skyBackground(theme)` instead. */
  readonly supported: boolean;
  setTheme(theme: SceneTheme): void;
  setGlass(rects: GlassRect[]): void;
  setMotion(on: boolean): void;
  setPaused(paused: boolean): void;
  resize(): void;
  dispose(): void;
}

const FADE_MS = 700;
const SNOW_FRAME_MS = 1000 / 30;
const OTHER: Record<SceneTheme, SceneTheme> = { dusk: 'christmas', christmas: 'dusk' };

const UNSUPPORTED: Scene = {
  supported: false,
  setTheme() {},
  setGlass() {},
  setMotion() {},
  setPaused() {},
  resize() {},
  dispose() {},
};

export function createScene(canvas: HTMLCanvasElement): Scene {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'low-power',
  });
  return gl ? new WebGLScene(canvas, gl) : UNSUPPORTED;
}

/** Software renderers, used on machines without a working graphics driver, would spend whole CPU cores on snow. */
function isSoftware(gl: WebGL2RenderingContext): boolean {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return /swiftshader|llvmpipe|basic render/i.test(String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)));
}

class WebGLScene implements Scene {
  readonly supported = true;
  private readonly glass = new GlassData();
  private readonly loading = new Set<SceneTheme>();
  private readonly software: boolean;
  private renderer: Renderer | null;
  private theme: SceneTheme = 'dusk';
  private fade = 0;
  private motion = true;
  private paused = false;
  private disposed = false;
  /** Whether this context has shown a picture yet. Until then there is nothing to fade from. */
  private shown = false;
  private dirty = true;
  private resized = true;
  private frame = 0;
  private timer = 0;
  private last = 0;
  /** Whether the previous frame was part of an animation, so that idle time does not count as elapsed. */
  private animating = false;
  private snowTime = 40;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly gl: WebGL2RenderingContext) {
    this.renderer = new Renderer(gl);
    this.software = isSoftware(gl);
    // An opaque canvas is black until its first frame. Hidden, it lets the page background through.
    canvas.style.visibility = 'hidden';
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
    this.invalidate();
  }

  setTheme(theme: SceneTheme): void {
    if (theme === this.theme) return;
    this.theme = theme;
    this.invalidate();
  }

  setGlass(rects: GlassRect[]): void {
    if (this.glass.set(rects)) this.invalidate();
  }

  setMotion(on: boolean): void {
    if (on === this.motion) return;
    this.motion = on;
    this.invalidate();
  }

  setPaused(paused: boolean): void {
    if (paused === this.paused) return;
    this.paused = paused;
    this.schedule();
  }

  resize(): void {
    this.resized = true;
    this.invalidate();
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    this.renderer?.dispose();
    this.renderer = null;
  }

  private readonly onLost = (event: Event) => {
    event.preventDefault();
    this.cancel();
    this.renderer = null;
    this.shown = false;
    this.canvas.style.visibility = 'hidden';
  };

  private readonly onRestored = () => {
    this.renderer = new Renderer(this.gl);
    this.invalidate();
  };

  private invalidate(): void {
    this.dirty = true;
    this.schedule();
  }

  private get target(): number {
    return this.theme === 'christmas' ? 1 : 0;
  }

  private get snowing(): boolean {
    return this.motion && this.fade > 0 && !this.software;
  }

  private cancel(): void {
    cancelAnimationFrame(this.frame);
    clearTimeout(this.timer);
    this.frame = this.timer = 0;
  }

  /** Asks for the next frame, or for none at all when nothing is going to change. */
  private schedule(): void {
    if (this.disposed || !this.renderer) return;
    // The very first picture is drawn even without focus, otherwise the window would open empty.
    if (this.paused && this.shown) {
      this.cancel();
      return;
    }
    if (this.dirty) {
      clearTimeout(this.timer);
      this.timer = 0;
      this.frame ||= requestAnimationFrame(this.tick);
    } else if (this.snowing && !this.frame && !this.timer) {
      const wait = Math.max(0, SNOW_FRAME_MS - (performance.now() - this.last) - 6);
      this.timer = window.setTimeout(() => {
        this.timer = 0;
        this.frame = requestAnimationFrame(this.tick);
      }, wait);
    }
  }

  private readonly tick = (now: number) => {
    this.frame = 0;
    const { renderer } = this;
    if (!renderer) return;
    // Frame timestamps lag behind the clock the timer uses, so the snowfall cap is checked here as well.
    if (!this.dirty && now - this.last < SNOW_FRAME_MS - 4) {
      this.schedule();
      return;
    }
    const wanted = renderer.has(this.theme);
    if (!wanted) void this.load(this.theme);
    if (!renderer.ready()) {
      this.schedule();
      return;
    }
    // Without any sky yet, loading the image wakes this up again.
    if (!wanted && !this.shown) return;

    const elapsed = this.animating ? Math.min(now - this.last, 100) : 1000 / 60;
    this.last = now;
    if (wanted && this.fade !== this.target) this.advanceFade(renderer, elapsed);
    if (this.snowing) this.snowTime += elapsed / 1000;
    if (this.resized) this.applySize();
    renderer.draw({
      width: this.canvas.width,
      height: this.canvas.height,
      dpr: devicePixelRatio,
      fade: this.fade * this.fade * (3 - 2 * this.fade),
      snowTime: this.snowTime,
      glass: this.glass,
      changed: this.dirty,
    });
    if (!this.shown) {
      this.shown = true;
      this.canvas.style.visibility = '';
    }
    this.dirty = wanted && this.fade !== this.target;
    this.animating = this.dirty || this.snowing;
    this.schedule();
  };

  private advanceFade(renderer: Renderer, elapsed: number): void {
    const step = this.shown && this.motion ? elapsed / FADE_MS : 1;
    this.fade = this.target > this.fade ? Math.min(this.fade + step, 1) : Math.max(this.fade - step, 0);
    if (this.fade === this.target) renderer.release(OTHER[this.theme]);
  }

  private applySize(): void {
    this.resized = false;
    const width = Math.max(1, Math.round(this.canvas.clientWidth * devicePixelRatio));
    const height = Math.max(1, Math.round(this.canvas.clientHeight * devicePixelRatio));
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
  }

  private async load(theme: SceneTheme): Promise<void> {
    if (this.loading.has(theme)) return;
    this.loading.add(theme);
    try {
      const image = await loadSky(theme);
      // Skipped when the scene went away or the user already switched back.
      if (this.renderer && theme === this.theme) this.renderer.upload(theme, image);
      image.close();
    } finally {
      this.loading.delete(theme);
    }
    this.invalidate();
  }
}
