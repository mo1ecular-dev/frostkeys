import { z } from 'zod';
import { keyByCode } from './keys';
import { DEFAULT_PLAYBACK, newId } from './macro';
import { plainName } from './text';
import type { MacroDraft, MacroPatch, Step } from './types';

/** Limits keep a bad file or a confused client from freezing the app. */
export const LIMITS = { name: 80, steps: 20_000, depth: 6, pathPoints: 200_000, text: 20_000, waitMs: 24 * 3_600_000, times: 100_000 };

const coord = z.number().finite().min(-100_000).max(100_000).transform(Math.round);
const ms = z.number().finite().min(0).max(LIMITS.waitMs);
const id = z.string().min(1).max(100).optional().transform((v) => v ?? newId());
const off = z.boolean().optional();

const keyCode = z.string().refine((c) => !!keyByCode(c), { error: 'Unknown key. Use a KeyboardEvent.code name such as KeyE, Digit1, Space or ArrowUp.' });

const leaf = [
  z.object({ id, off, type: z.literal('key'), code: keyCode, action: z.enum(['tap', 'down', 'up']).default('tap'), holdMs: ms.default(40) }),
  z.object({ id, off, type: z.literal('text'), text: z.string().max(LIMITS.text), delayMs: ms.default(20) }),
  z.object({
    id, off, type: z.literal('click'), button: z.enum(['left', 'right', 'middle']).default('left'),
    action: z.enum(['click', 'double', 'down', 'up']).default('click'),
    at: z.object({ x: coord, y: coord }).nullable().default(null), holdMs: ms.default(40),
  }),
  z.object({ id, off, type: z.literal('move'), mode: z.enum(['absolute', 'relative']).default('absolute'), x: coord, y: coord, durationMs: ms.default(0) }),
  z.object({ id, off, type: z.literal('path'), points: z.array(z.tuple([ms, coord, coord])).min(1).max(LIMITS.pathPoints) }),
  z.object({ id, off, type: z.literal('scroll'), dx: z.number().int().min(-1000).max(1000).default(0), dy: z.number().int().min(-1000).max(1000).default(0) }),
  z.object({ id, off, type: z.literal('wait'), ms }),
  z.object({ id, off, type: z.literal('launch'), appId: z.string().min(1).max(100) }),
] as const;

export const stepSchema: z.ZodType<Step> = z.lazy(() =>
  z.discriminatedUnion('type', [
    ...leaf,
    z.object({ id, off, type: z.literal('repeat'), times: z.number().int().min(1).max(LIMITS.times), steps: z.array(stepSchema) }),
  ]),
) as unknown as z.ZodType<Step>;

function tooBig(steps: Step[]): string | null {
  let count = 0;
  const walk = (list: Step[], depth: number): string | null => {
    if (depth > LIMITS.depth) return `Repeats can be nested ${LIMITS.depth} levels deep at most.`;
    for (const s of list) {
      if (++count > LIMITS.steps) return `A macro can have ${LIMITS.steps.toLocaleString('en-US')} steps at most.`;
      if (s.type === 'repeat') { const e = walk(s.steps, depth + 1); if (e) return e; }
    }
    return null;
  };
  return walk(steps, 1);
}
/** Gives every step a unique id, so editing and drag and drop stay reliable. */
function uniqueIds(steps: Step[], seen = new Set<string>()): Step[] {
  return steps.map((s) => {
    const nextId = seen.has(s.id) ? newId() : s.id;
    seen.add(nextId);
    return s.type === 'repeat' ? { ...s, id: nextId, steps: uniqueIds(s.steps, seen) } : { ...s, id: nextId };
  });
}
export const stepsSchema = z.array(stepSchema)
  .superRefine((steps, ctx) => { const e = tooBig(steps); if (e) ctx.addIssue({ code: 'custom', message: e }); })
  .transform((steps) => uniqueIds(steps));

export const hotkeySchema = z.object({
  code: keyCode, ctrl: z.boolean().default(false), alt: z.boolean().default(false),
  shift: z.boolean().default(false), meta: z.boolean().default(false),
});
export const playbackSchema = z.object({
  mode: z.enum(['once', 'times', 'until-stopped']).default('once'),
  times: z.number().int().min(1).max(LIMITS.times).default(DEFAULT_PLAYBACK.times),
  speed: z.number().min(0.25).max(4).default(1),
  gapMs: ms.default(0),
});
const name = z.string().transform(plainName).pipe(z.string().trim().min(1).max(LIMITS.name));

export const macroDraftSchema = z.object({
  name, steps: stepsSchema, hotkey: hotkeySchema.nullable().optional(), playback: playbackSchema.optional(),
}) as unknown as z.ZodType<MacroDraft>;
export const macroPatchSchema = z.object({
  name: name.optional(), steps: stepsSchema.optional(), hotkey: hotkeySchema.nullable().optional(), playback: playbackSchema.optional(),
}) as unknown as z.ZodType<MacroPatch>;

/** First problem as one readable sentence. */
export function explain(error: z.ZodError): string {
  const i = error.issues[0];
  return i ? `${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}` : 'The data is not valid.';
}
