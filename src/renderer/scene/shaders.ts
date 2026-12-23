import { MAX_GLASS } from './types';

export const SNOW_LAYERS = 6;

const TAPS = Array.from({ length: 12 }, (_, i): [number, number] => {
  const radius = Math.sqrt(-2 * Math.log(1 - ((i + 0.5) / 12) * 0.92));
  const angle = i * 2.3999632;
  return [radius * Math.cos(angle), radius * Math.sin(angle)];
});

const FLAKES = Array.from({ length: SNOW_LAYERS }, (_, i): [number, number] => [0.7 * 1.45 ** i, 0.35 + 0.09 * i * i]);

const HEAD = `#version 300 es
precision highp float;
precision highp int;

vec3 hash3(vec3 p) {
  uvec3 v = uvec3(ivec3(p)) * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3(v >> 8u) / 16777216.0;
}

/** Triangular noise of one 8 bit step. It hides the steps of the gradients and reads as faint film grain. */
float dither(vec2 p) {
  vec2 r = hash3(vec3(p, 1.0)).xy;
  return (r.x + r.y - 1.0) * 1.1 / 255.0;
}
`;

export const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

/**
 * Walks from the topmost panel down to the sky. Each panel bends the sample position, widens the blur
 * and contributes a colour transform of the form c * mul + add, so nested glass refracts the glass
 * beneath it without intermediate render targets. Every texture read uses textureLod because implicit
 * derivatives are not allowed inside the loop on Direct3D.
 */
export const GLASS_FRAGMENT = `${HEAD}
uniform vec2 uSize;        // CSS pixels
uniform float uDpr;
uniform float uDither;     // 0 when drawing into the stored picture
uniform sampler2D uSky;
uniform float uNoel;       // 1 for the christmas caustic colours
uniform int uCount;
uniform vec4 uRect[${MAX_GLASS}];   // centre, half size
uniform vec4 uForm[${MAX_GLASS}];   // radius, bend zone, bend distance, blur sigma
uniform vec4 uLook[${MAX_GLASS}];   // body multiplier, rim, caustic, lift
uniform float uFocus[${MAX_GLASS}]; // caustic centre relative to the panel centre
layout(location = 0) out vec4 outColor;
layout(location = 1) out ivec4 outView;

float roundBox(vec2 q, vec2 b, float r) {
  vec2 d = abs(q) - b + r;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;
}

vec2 roundBoxNormal(vec2 q, vec2 b, float r) {
  vec2 d = abs(q) - b + r;
  vec2 n = min(d.x, d.y) > 0.0 ? d / max(length(d), 1e-4) : (d.x > d.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
  return n * vec2(q.x < 0.0 ? -1.0 : 1.0, q.y < 0.0 ? -1.0 : 1.0);
}

/** Blur taps on a disc, spread like a gaussian of sigma 1. */
const vec2 TAPS[${TAPS.length}] = vec2[](${TAPS.map(([x, y]) => `vec2(${x.toFixed(4)}, ${y.toFixed(4)})`).join(', ')});

/** Backdrop with a gaussian blur of sigma CSS pixels; split is the red to green and green to blue offset. */
vec3 backdrop(vec2 p, float sigma, vec2 split) {
  vec2 size = vec2(textureSize(uSky, 0));
  float texels = 1.0 / max(uSize.x / size.x, uSize.y / size.y); // per CSS pixel
  vec2 toUv = texels / size;
  vec2 uv = (p - 0.5 * uSize) * toUv + 0.5;
  split *= toUv;
  float sharp = log2(texels / uDpr);
  if (sigma < 0.3) return textureLod(uSky, uv, sharp).rgb;
  float lod = max(log2(sigma * texels) + 0.1, sharp);
  vec2 spread = sigma * toUv;
  vec3 sum = vec3(0.0);
  if (dot(split, split) == 0.0) {
    for (int i = 0; i < ${TAPS.length}; i++) sum += textureLod(uSky, uv + TAPS[i] * spread, lod).rgb;
  } else {
    for (int i = 0; i < ${TAPS.length}; i++) {
      vec2 tap = uv + TAPS[i] * spread;
      sum += vec3(textureLod(uSky, tap - split, lod).r, textureLod(uSky, tap, lod).g, textureLod(uSky, tap + split, lod).b);
    }
  }
  vec3 c = sum / ${TAPS.length.toFixed(1)};
  // Holds back the moon and the brightest gold, so that white text on the glass stays readable.
  float light = dot(c, vec3(0.299, 0.587, 0.114));
  return c * (light > 0.48 ? 0.3 + 0.336 / light : 1.0);
}

vec3 causticColor(float y) {
  vec3 warm = mix(vec3(1.0, 0.52, 0.27), vec3(1.0, 0.30, 0.27), uNoel);
  vec3 cool = mix(vec3(0.44, 0.66, 1.0), vec3(0.32, 0.92, 0.62), uNoel);
  return cool * 0.60 * smoothstep(0.05, 0.75, y)
    + mix(warm, vec3(1.0, 0.96, 0.86), 0.70) * 0.50 * exp(-(y - 0.10) * (y - 0.10) / 0.075)
    + warm * warm * 0.34 * exp(-(y + 0.36) * (y + 0.36) / 0.09)
    + warm * warm * 0.09 * smoothstep(-0.3, -0.8, y);
}

struct Look {
  vec3 color;
  vec2 shift;    // how far the glass moved the sample position
  float sigma;
  float through; // share of the backdrop that arrives
};

/** edge is the panel whose outline crosses this pixel, and cover how much of the pixel lies inside it. */
Look trace(vec2 start, int skip, out int edge, out float cover) {
  vec2 p = start;
  float mul = 1.0;
  vec3 add = vec3(0.0);
  float blur2 = 0.0;
  vec2 split = vec2(0.0);
  float px = 1.0 / uDpr;
  edge = -1;
  cover = 1.0;
  for (int i = uCount - 1; i >= 0; i--) {
    if (i == skip) continue;
    vec4 rect = uRect[i], form = uForm[i], look = uLook[i];
    vec2 q = p - rect.xy;
    // Outlines seen through frosted glass are widened by its blur instead of being resampled.
    float width = max(px, 2.6 * sqrt(blur2));
    if (any(greaterThan(abs(q), rect.zw + width))) continue;
    float dist = roundBox(q, rect.zw, form.x);
    float inside = clamp(0.5 - dist / width, 0.0, 1.0);
    if (inside <= 0.0) continue;
    float inner = clamp(0.5 - (dist + 1.0) / width, 0.0, 1.0);
    if (blur2 > 0.0) {
      inside = smoothstep(0.0, 1.0, inside);
      inner = smoothstep(0.0, 1.0, inner);
    } else if (inside < 1.0 && edge < 0) {
      edge = i;
      cover = inside;
      inner = max(1.0 - (1.0 - inner) / inside, 0.0);
      inside = 1.0;
    }

    float depth = max(-dist, 0.0);
    // The bend uses a rounder outline than the shape so that tight corners do not crease.
    vec2 n = roundBoxNormal(q, rect.zw, max(form.x, min(form.y, min(rect.z, rect.w))));
    vec2 rimN = roundBoxNormal(q, rect.zw, max(form.x, 1.0));

    float facing = dot(rimN, vec2(-0.848, -0.530));
    float beam = smoothstep(0.28, 1.0, abs(facing)) * (facing > 0.0 ? 1.1 : 0.9);
    float rim = look.y * mix(1.0, beam, smoothstep(0.1, 0.45, look.y)) * (1.0 + 0.45 * look.w);
    float line = (inside - inner) * min(rim, 1.0);
    float glow = inside * exp(-depth / 4.3) * look.y * (0.23 + 0.09 * dot(rimN, vec2(0.98, -0.2))) * (1.0 + look.w);
    float white = 1.0 - (1.0 - min(line, 1.0)) * (1.0 - min(glow, 1.0)) * (1.0 - 0.07 * look.w * inside);

    vec3 light = vec3(white) * 0.82;
    if (look.z > 0.0) {
      float side = q.x - uFocus[i];
      float toward = uFocus[i] > 0.0 ? -side : side;
      float fade = exp(-pow(max(toward, 0.0) / (rect.w * 0.5), 2.0));
      float reach = mix(7.0, 14.0, smoothstep(0.6, 1.0, rimN.y)) * clamp(rect.w / 57.0, 0.35, 1.2);
      // Red carries further on the warm side and blue on the cool side, as in a real rainbow edge.
      vec3 spread = reach * mix(vec3(1.2, 0.95, 0.8), vec3(0.85, 1.05, 1.2), smoothstep(-0.1, 0.4, rimN.y));
      vec3 band = causticColor(rimN.y) + 0.10 * exp(-depth / 2.5) * smoothstep(-0.4, 0.3, rimN.y);
      light += (1.0 - white) * band * exp(-depth * depth / (spread * spread)) * fade * look.z * inside;
    }

    add += mul * light;
    // The highlight keeps some of the backdrop, which is what makes the rim peach over orange clouds.
    mul *= (1.0 - white) * mix(1.0, look.x, inside) + white * 0.45;
    blur2 += form.w * form.w * inside;

    // Convex bevel: rays near the rim lean towards the middle of the panel, ever steeper at the edge.
    float t = clamp(1.0 - depth / form.y, 0.0, 1.0);
    vec2 shift = -n * form.z * (1.0 - sqrt(1.0 - t * t)) * inside;
    split += shift * 0.055;
    p += shift;
  }
  float sigma = sqrt(blur2);
  return Look(backdrop(p, sigma, split) * mul + add, p - start, sigma, mul);
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uSize.y * uDpr - gl_FragCoord.y) / uDpr;
  int edge, ignored;
  float cover, unused;
  Look look = trace(p, -1, edge, cover);
  if (edge >= 0) look.color = mix(trace(p, edge, ignored, unused).color, look.color, cover);
  outColor = vec4(look.color + uDither * dither(gl_FragCoord.xy), 1.0);
  outView = ivec4(vec4(look.shift * 64.0, look.sigma * 256.0, look.through * 16384.0) + 0.5);
}`;

/** Adds falling snow to the stored picture. Runs for every frame of the snowfall, so it only does that. */
export const SNOW_FRAGMENT = `${HEAD}
uniform vec2 uSize;
uniform float uDpr;
uniform float uAmount;
uniform float uDither;
uniform sampler2D uPicture;
uniform highp isampler2D uView;
uniform vec2 uDrift[${SNOW_LAYERS}];
uniform float uSway;
out vec4 outColor;

/** Radius and softness of the flakes in each layer. Near flakes are large, faint and out of focus. */
const vec2 FLAKE[${SNOW_LAYERS}] = vec2[](${FLAKES.map(([r, s]) => `vec2(${r.toFixed(3)}, ${s.toFixed(3)})`).join(', ')});

float snow(vec2 p, float sigma) {
  float light = 0.0;
  for (int i = 0; i < ${SNOW_LAYERS}; i++) {
    float k = float(i);
    float cell = 44.0 + 25.0 * k;
    vec2 q = p - uDrift[i];
    vec2 id = floor(q / cell);
    vec3 rnd = hash3(vec3(mod(id, 64.0), k));
    float phase = uSway * (1.0 + mod(floor(rnd.z * 97.0), 2.0)) + rnd.x * 6.2831853;
    vec2 centre = (0.5 + (rnd.xy - 0.5) * 0.5) * cell + vec2(sin(phase), 0.35 * cos(phase)) * cell * 0.07;
    vec2 d = q - id * cell - centre;
    float radius = FLAKE[i].x * (0.7 + 0.6 * rnd.z);
    float spread = radius * radius + FLAKE[i].y * FLAKE[i].y + sigma * sigma;
    float shown = step(0.25 + 0.09 * k, fract(rnd.z * 53.0));
    light += shown * exp(-dot(d, d) / spread * 1.3) * radius * radius / spread * (0.92 - 0.11 * k);
  }
  return light;
}

void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec3 c = texelFetch(uPicture, at, 0).rgb;
  vec4 view = vec4(texelFetch(uView, at, 0));
  vec2 p = vec2(gl_FragCoord.x, uSize.y * uDpr - gl_FragCoord.y) / uDpr + view.xy / 64.0;
  float light = min(snow(p, view.z / 256.0), 1.0) * uAmount * view.w / 16384.0;
  c += (vec3(0.95, 0.97, 1.0) - c) * light;
  outColor = vec4(c + uDither * dither(gl_FragCoord.xy), 1.0);
}`;
