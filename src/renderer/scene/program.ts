import { VERTEX } from './shaders';

const COMPLETION_STATUS_KHR = 0x91b1;

/** A full-screen shader whose uniforms are looked up by name once it has compiled. */
export class Program<Name extends string> {
  uniforms!: Record<Name, WebGLUniformLocation | null>;
  private readonly program: WebGLProgram;
  private linked = false;

  constructor(private readonly gl: WebGL2RenderingContext, fragment: string, private readonly names: readonly Name[]) {
    this.program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(this.program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(this.program);
  }

  /** False while the driver is still compiling in the background, so the window can open without waiting for it. */
  ready(parallel: boolean): boolean {
    if (this.linked) return true;
    const { gl, program } = this;
    if (gl.isContextLost()) return false;
    if (parallel && !gl.getProgramParameter(program, COMPLETION_STATUS_KHR)) return false;
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const logs = (gl.getAttachedShaders(program) ?? []).map((s) => gl.getShaderInfoLog(s));
      throw new Error(`Scene shader failed: ${[gl.getProgramInfoLog(program), ...logs].join('\n')}`);
    }
    this.uniforms = Object.fromEntries(this.names.map((n) => [n, gl.getUniformLocation(program, n)])) as typeof this.uniforms;
    this.linked = true;
    return true;
  }

  use(): Record<Name, WebGLUniformLocation | null> {
    this.gl.useProgram(this.program);
    return this.uniforms;
  }

  dispose(): void {
    this.gl.deleteProgram(this.program);
  }
}
