import type { GlassData } from './glass';
import { Program } from './program';
import { GLASS_FRAGMENT, SNOW_FRAGMENT, SNOW_LAYERS } from './shaders';
import type { SceneTheme } from './types';

const VIEW_UNIFORMS = ['uSize', 'uDpr', 'uDither'] as const;
const GLASS_UNIFORMS = [...VIEW_UNIFORMS, 'uSky', 'uNoel', 'uCount', 'uRect', 'uForm', 'uLook', 'uFocus'] as const;
const SNOW_UNIFORMS = [...VIEW_UNIFORMS, 'uAmount', 'uPicture', 'uView', 'uDrift', 'uSway'] as const;

const SKY_UNIT: Record<SceneTheme, number> = { dusk: 0, christmas: 1 };
const PICTURE_UNIT = 2;
const VIEW_UNIT = 3;

/** Snow repeats every 64 cells, so offsets wrap there and stay precise however long the app runs. */
const SNOW_WRAP = 64;

interface Store {
  frame: WebGLFramebuffer;
  textures: WebGLTexture[];
  width: number;
  height: number;
}

export interface Frame {
  width: number;
  height: number;
  dpr: number;
  /** 0 dusk, 1 christmas. */
  fade: number;
  /** Seconds of snowfall so far. */
  snowTime: number;
  glass: GlassData;
  /** False when only the snow has moved since the last frame. */
  changed: boolean;
}

/**
 * Everything that lives inside one WebGL context. Thrown away and rebuilt when the context is lost.
 * Without snow, sky and glass are drawn straight to the canvas. With snow they are stored in textures,
 * together with where each pixel looks through the glass, and falling snow only repeats a cheap second pass.
 */
export class Renderer {
  private readonly parallel: boolean;
  private readonly glass: Program<(typeof GLASS_UNIFORMS)[number]>;
  private readonly snow: Program<(typeof SNOW_UNIFORMS)[number]>;
  private readonly skies = new Map<SceneTheme, WebGLTexture>();
  private readonly drift = new Float32Array(SNOW_LAYERS * 2);
  private store: Store | null = null;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.parallel = gl.getExtension('KHR_parallel_shader_compile') !== null;
    this.glass = new Program(gl, GLASS_FRAGMENT, GLASS_UNIFORMS);
    this.snow = new Program(gl, SNOW_FRAGMENT, SNOW_UNIFORMS);
    gl.bindVertexArray(gl.createVertexArray());
  }

  ready(): boolean {
    return this.glass.ready(this.parallel) && this.snow.ready(this.parallel);
  }

  has(theme: SceneTheme): boolean {
    return this.skies.has(theme);
  }

  upload(theme: SceneTheme, image: ImageBitmap): void {
    const { gl } = this;
    this.release(theme);
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + SKY_UNIT[theme]);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(Math.max(image.width, image.height))) + 1, gl.RGBA8, image.width, image.height);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
    this.skies.set(theme, texture);
  }

  release(theme: SceneTheme): void {
    const texture = this.skies.get(theme);
    if (!texture) return;
    this.gl.deleteTexture(texture);
    this.skies.delete(theme);
  }

  draw(frame: Frame): void {
    const { gl } = this;
    gl.viewport(0, 0, frame.width, frame.height);
    if (frame.fade === 0) {
      this.freeStore();
      this.drawGlass(frame, 'dusk', 1);
      return;
    }
    const stale = this.store?.width !== frame.width || this.store.height !== frame.height;
    if (stale) this.createStore(frame.width, frame.height);
    if (stale || frame.changed) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.store!.frame);
      if (frame.fade < 1) this.drawGlass(frame, 'dusk', 0);
      {
        gl.enable(gl.BLEND);
        gl.blendColor(0, 0, 0, frame.fade);
        gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
        this.drawGlass(frame, 'christmas', 0);
        gl.disable(gl.BLEND);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    this.drawSnow(frame);
  }

  dispose(): void {
    this.freeStore();
    for (const theme of [...this.skies.keys()]) this.release(theme);
    this.glass.dispose();
    this.snow.dispose();
  }

  private setView(u: Record<(typeof VIEW_UNIFORMS)[number], WebGLUniformLocation | null>, frame: Frame, dither: number): void {
    const { gl } = this;
    gl.uniform2f(u.uSize, frame.width / frame.dpr, frame.height / frame.dpr);
    gl.uniform1f(u.uDpr, frame.dpr);
    gl.uniform1f(u.uDither, dither);
  }

  private drawGlass(frame: Frame, theme: SceneTheme, dither: number): void {
    const { gl } = this;
    const { glass } = frame;
    const u = this.glass.use();
    this.setView(u, frame, dither);
    gl.uniform1i(u.uSky, SKY_UNIT[theme]);
    gl.uniform1f(u.uNoel, theme === 'christmas' ? 1 : 0);
    gl.uniform1i(u.uCount, glass.count);
    gl.uniform4fv(u.uRect, glass.rect);
    gl.uniform4fv(u.uForm, glass.form);
    gl.uniform4fv(u.uLook, glass.look);
    gl.uniform1fv(u.uFocus, glass.focus);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private drawSnow(frame: Frame): void {
    const { gl, drift } = this;
    for (let i = 0; i < SNOW_LAYERS; i++) {
      const wrap = SNOW_WRAP * (44 + 25 * i);
      drift[i * 2] = (frame.snowTime * (3 + 2.4 * i)) % wrap;
      drift[i * 2 + 1] = (frame.snowTime * (15 + 11 * i)) % wrap;
    }
    const u = this.snow.use();
    this.setView(u, frame, 1);
    gl.uniform1f(u.uAmount, frame.fade);
    gl.uniform1i(u.uPicture, PICTURE_UNIT);
    gl.uniform1i(u.uView, VIEW_UNIT);
    gl.uniform2fv(u.uDrift, drift);
    gl.uniform1f(u.uSway, (frame.snowTime * 0.55) % (Math.PI * 2));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private createStore(width: number, height: number): void {
    const { gl } = this;
    this.freeStore();
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    // Both formats can be drawn to in plain WebGL2, unlike float textures, which need an extension.
    const textures = ([[PICTURE_UNIT, gl.RGB10_A2], [VIEW_UNIT, gl.RGBA16I]] as const).map(([unit, format], i) => {
      const texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, texture, 0);
      return texture;
    });
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.store = { frame, textures, width, height };
  }

  private freeStore(): void {
    if (!this.store) return;
    this.store.textures.forEach((t) => this.gl.deleteTexture(t));
    this.gl.deleteFramebuffer(this.store.frame);
    this.store = null;
  }
}
