import { createScene, type Scene, type SceneTheme } from '../../src/renderer/scene';
import { REFERENCE } from './layout';

declare global {
  interface Window {
    scene: Scene;
    frameCount: number;
    /** Time spent in the last draw call including the pixels, when the page is opened with ?time. */
    drawMs: number;
  }
}

const query = new URLSearchParams(location.search);
const theme = (query.get('theme') ?? 'dusk') as SceneTheme;
const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;

window.frameCount = 0;
const draw = WebGL2RenderingContext.prototype.drawArrays;
const pixel = new Uint8Array(4);
WebGL2RenderingContext.prototype.drawArrays = function (...args) {
  const start = performance.now();
  draw.apply(this, args);
  if (this.getParameter(this.FRAMEBUFFER_BINDING) !== null) return;
  window.frameCount++;
  if (query.has('time')) {
    this.readPixels(0, 0, 1, 1, this.RGBA, this.UNSIGNED_BYTE, pixel);
    window.drawMs = performance.now() - start;
  }
};

// The scene holds snow still on software renderers. This lets the headless browser show it moving.
if (query.has('gpu')) {
  const read = WebGL2RenderingContext.prototype.getParameter;
  WebGL2RenderingContext.prototype.getParameter = function (name) {
    return name === 0x9246 ? 'Pretend GPU' : read.call(this, name);
  };
}

const scene = createScene(canvas);
window.scene = scene;
scene.setTheme(theme);
scene.setMotion(query.get('motion') !== 'off');

/** Centres the reference layout and scales it down when the window is smaller than it. */
function place(): void {
  const k = Math.min(1, innerWidth / 900, innerHeight / 760);
  const dx = (innerWidth - 1737 * k) / 2;
  const dy = (innerHeight - 1006 * k) / 2;
  const exact = innerWidth === 1788 && innerHeight === 1005;
  scene.setGlass(query.has('bare') ? [] : REFERENCE.map((g) => (exact ? g : { ...g, x: g.x * k + dx, y: g.y * k + dy, w: g.w * k, h: g.h * k, r: g.r * k })));
}
place();
addEventListener('resize', () => {
  scene.resize();
  place();
});
