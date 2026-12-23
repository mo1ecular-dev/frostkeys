import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

/**
 * What Claude sees. Shared by the app and the bridge, so both always describe the
 * same tools. Claude Code cuts descriptions and instructions off after 2048 characters.
 */
export const INSTRUCTIONS = `Frostkey plays keyboard and mouse macros on this computer. A macro is a named list of steps, with an optional hotkey that starts it anywhere.

- New macro: create_macro. Read its step format first.
- Change a macro: get_macro, then edit_steps for some of the steps, or update_macro for the name, hotkey, playback or all steps.
- run_macro presses real keys and moves the real mouse in whatever window is in front. Only run a macro when the person asked for it. They may have to approve it in Frostkey first, so tell them to look there.
- The hotkey of a macro you made or changed can stay off until the person looks at the macro in Frostkey and turns it on. The result tells you when that is so. Pass it on to them.
- The person can undo your changes and deletions in Frostkey.
- You cannot see the screen. For clicks at a fixed place, ask the person for the position or suggest they record the macro in Frostkey, unless clicking wherever the pointer already is will do.
- Macros are found by id or by exact name.`;

const STEP_GUIDE = `Steps play in order with no gap between them, so put waits where the target needs time.
- {"type":"key","code":"E"} taps a key. To hold one, use action "down" and later "up", and always release what you hold. holdMs is how long a tap stays pressed (40 unless set; many games need 50 to 100).
- {"type":"text","text":"Hello"} types words. Use key steps for games and shortcuts.
- {"type":"click"} clicks where the pointer is. Add "at":{"x":800,"y":450} for a fixed place, in physical screen pixels from the top left of the main screen.
- {"type":"move","x":800,"y":450} moves the pointer there. With "mode":"relative" it turns the camera in 3D games by x and y (positive is right and down).
- {"type":"scroll","dy":3} scrolls down 3 notches, -3 scrolls up.
- {"type":"wait","ms":500} pauses.
- {"type":"repeat","times":10,"steps":[...]} repeats steps.
- {"type":"launch","appId":"..."} opens an app from list_apps.
Ctrl+C is Ctrl down, C tap, Ctrl up.`;

const EXAMPLE = `Example, walk forward for 2 seconds and then press E ten times, once a second: [{"type":"key","code":"W","action":"down"},{"type":"wait","ms":2000},{"type":"key","code":"W","action":"up"},{"type":"repeat","times":10,"steps":[{"type":"key","code":"E","holdMs":60},{"type":"wait","ms":940}]}]`;

const ms = (text: string) => z.number().min(0).describe(text);
const stepId = z.string().optional().describe('Keep the id of a step that already exists. Leave out for new steps.');
const off = z.boolean().optional().describe('true skips this step while playing.');
const common = { id: stepId, off };

/**
 * Steps described in words instead of a full schema. Inside a repeat because some MCP clients cannot
 * read schemas that refer to themselves, elsewhere so the format is not repeated for every tool.
 */
const looseSteps = z.array(z.record(z.string(), z.unknown()));

export const stepInput = z.discriminatedUnion(
  'type',
  [
    z.object({
      type: z.literal('key'),
      code: z.string().describe('Key name such as E, 5, Enter, Space, Up, F6, Ctrl or Shift. KeyboardEvent.code names such as KeyE work too.'),
      action: z.enum(['tap', 'down', 'up']).optional().describe('tap (default) presses and releases. down holds until a later up.'),
      holdMs: ms('How long a tap stays pressed. Default 40.').optional(),
      ...common,
    }),
    z.object({ type: z.literal('text'), text: z.string(), delayMs: ms('Pause after each character. Default 20.').optional(), ...common }),
    z.object({
      type: z.literal('click'),
      button: z.enum(['left', 'right', 'middle']).optional().describe('Default left.'),
      action: z.enum(['click', 'double', 'down', 'up']).optional().describe('Default click. Use down and up to drag.'),
      at: z.object({ x: z.number(), y: z.number() }).nullish().describe('Physical screen pixels. Leave out to click where the pointer is.'),
      holdMs: ms('How long a click stays pressed. Default 40.').optional(),
      ...common,
    }),
    z.object({
      type: z.literal('move'),
      mode: z.enum(['absolute', 'relative']).optional().describe('absolute (default) goes to a screen position. relative turns the camera in games.'),
      x: z.number(),
      y: z.number(),
      durationMs: ms('0 (default) jumps there at once, more glides.').optional(),
      ...common,
    }),
    z.object({
      type: z.literal('path'),
      points: z.array(z.array(z.number())).optional()
        .describe('A mouse trail as [milliseconds since the previous point, x, y]. Leave out, and keep the id, to keep a recorded trail as it is.'),
      ...common,
    }),
    z.object({
      type: z.literal('scroll'),
      dy: z.number().int().optional().describe('Wheel notches. Positive scrolls down.'),
      dx: z.number().int().optional().describe('Wheel notches. Positive scrolls right.'),
      ...common,
    }),
    z.object({ type: z.literal('wait'), ms: ms('Milliseconds.'), ...common }),
    z.object({
      type: z.literal('repeat'),
      times: z.number().int().min(1),
      steps: looseSteps.optional().describe('The steps to repeat, in this same step format. A repeat can hold other repeats.'),
      ...common,
    }),
    z.object({ type: z.literal('launch'), appId: z.string().describe('id or exact name from list_apps.'), ...common }),
  ],
  { error: (issue) => (issue.code === 'invalid_union' ? 'must be key, text, click, move, path, scroll, wait, repeat or launch' : undefined) },
);
export type StepInput = z.infer<typeof stepInput>;

const name = z.string().trim().min(1).max(80).describe('Short name, up to 80 characters.');
const hotkey = z.string().nullable().describe(
  'Key that starts and stops the macro anywhere, such as "F6" or "Ctrl+Alt+K". null for none. F1 to F12, Insert and Scroll Lock work alone, other keys need Ctrl, Alt or Win. It must not be used by another macro or by Frostkey itself (see get_status). The person may have to turn it on in Frostkey before it works.',
);
const playback = z.object({
  mode: z.enum(['once', 'times', 'until-stopped']).optional(),
  times: z.number().int().min(1).optional().describe('Rounds to play when mode is times.'),
  speed: z.number().min(0.25).max(4).optional().describe('1 is normal, 2 is twice as fast. Scales every delay.'),
  gapMs: ms('Pause between rounds.').optional(),
}).describe('How the whole macro repeats. Plays once unless set.');
const macro = z.string().min(1).describe('Macro id or exact name.');
const none = z.object({});

const readOnly = { readOnlyHint: true, openWorldHint: false };
const define = <S extends z.ZodObject>(title: string, description: string, input: S, annotations: NonNullable<Tool['annotations']>) => ({
  title, description, input, annotations,
});

export const TOOLS = {
  get_status: define('Check Frostkey', 'Shows whether a macro is playing, whether the person must approve runs, which hotkeys are taken, and how many macros and apps there are.', none, readOnly),
  list_macros: define('List macros', 'Lists every macro with its id, length, hotkey and playback. Steps are left out, use get_macro for those.', none, readOnly),
  get_macro: define(
    'Read a macro',
    'Shows one macro with its steps and their ids. Long recorded mouse trails, and very long repeats, are shown in short form with a summary. Long macros come in parts of 300 steps: pass from to read on.',
    z.object({
      macro,
      from: z.number().int().min(1).optional().describe('Number of the first step to show. Default 1.'),
      inside: z.string().optional().describe('Id of a repeat step, to list the steps inside it instead.'),
      pathPoints: z.boolean().optional().describe('true shows every point of the recorded mouse trails. These can be very long.'),
    }),
    readOnly,
  ),
  create_macro: define(
    'Create a macro',
    `Creates a macro and saves it. It does not play it.\n\n${STEP_GUIDE}\n${EXAMPLE}`,
    z.object({ name, steps: z.array(stepInput), hotkey: hotkey.optional(), playback: playback.optional() }),
    { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  ),
  update_macro: define(
    'Change a macro',
    'Changes the name, hotkey, playback or steps of a macro. Whatever you leave out stays as it is. steps replaces the whole list, so use edit_steps to change only some of them. Steps use the format described in create_macro. A step that get_macro showed in short form keeps its saved contents when you send it back with the same id and type. Its hotkey may then be off until the person turns it on again. They can undo the change in Frostkey.',
    z.object({ macro, name: name.optional(), steps: looseSteps.optional().describe('The whole new step list.'), hotkey: hotkey.optional(), playback: playback.optional() }),
    { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  ),
  edit_steps: define(
    'Edit some steps',
    `Changes some steps of a macro without sending the rest. Edits happen in order, and if one fails nothing is changed. Get step ids from get_macro. Its hotkey may then be off until the person turns it on again. They can undo the change in Frostkey.
- update: sets fields on the steps in ids, for example {"op":"update","ids":["a1b2c3d4"],"set":{"ms":200}}
- insert: adds steps at position. "end" (default) and "start" mean the whole macro, or the repeat step given as target. "before" and "after" need a target step.
- remove: deletes the steps in ids.
- move: moves the steps in ids to position, in the order given.
- replace: puts steps where the first of ids was and deletes all of ids.

${STEP_GUIDE}`,
    z.object({
      macro,
      edits: z.array(z.object({
        op: z.enum(['update', 'insert', 'remove', 'move', 'replace']),
        ids: z.array(z.string()).optional().describe('Steps to change. For every op except insert.'),
        set: z.record(z.string(), z.unknown()).optional().describe('For update. Fields to change.'),
        steps: looseSteps.optional().describe('For insert and replace. New steps.'),
        position: z.enum(['start', 'end', 'before', 'after']).optional().describe('For insert and move.'),
        target: z.string().optional().describe('For insert and move. Id of the step that position refers to.'),
      })).min(1),
    }),
    { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  ),
  delete_macro: define('Delete a macro', 'Deletes a macro. Only do this when the person asked for it. They can undo it in Frostkey.', z.object({ macro }), {
    readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false,
  }),
  run_macro: define(
    'Run a macro',
    'Plays a macro: it presses real keys and moves the real mouse in the window that is in front. Only use it when the person asked. It may wait up to 45 seconds for them to approve it in Frostkey. Returns when the macro has started, not when it ends.',
    z.object({ macro }),
    { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  ),
  stop_macro: define('Stop the macro', 'Stops the macro that is playing and releases its keys.', none, {
    readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false,
  }),
  list_apps: define('List apps', 'Lists the apps and links the person added to Frostkey, with the ids that launch_app and launch steps use.', none, readOnly),
  launch_app: define(
    'Open an app',
    'Opens one of the apps from list_apps. It may wait up to 45 seconds for the person to approve it in Frostkey.',
    z.object({ app: z.string().min(1).describe('App id or exact name.') }),
    { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  ),
  list_keys: define('List key names', 'Lists every key name that steps and hotkeys accept.', none, readOnly),
} as const;

export type ToolName = keyof typeof TOOLS;
export const isToolName = (value: string): value is ToolName => Object.hasOwn(TOOLS, value);

export const toolList = (): Tool[] =>
  Object.entries(TOOLS).map(([toolName, t]) => ({
    name: toolName,
    title: t.title,
    description: t.description,
    inputSchema: jsonSchema(t.input),
    annotations: { title: t.title, ...t.annotations },
  }));

function jsonSchema(input: z.ZodObject): Tool['inputSchema'] {
  const { $schema: _, ...schema } = z.toJSONSchema(input, {
    io: 'input',
    override: ({ jsonSchema: node }) => {
      // Every client understands anyOf, not every client understands oneOf.
      if (node.oneOf) {
        node.anyOf = node.oneOf;
        delete node.oneOf;
      }
      // Bounds zod adds to every whole number. They only cost Claude reading time.
      if (node.maximum === Number.MAX_SAFE_INTEGER) delete node.maximum;
      if (node.minimum === Number.MIN_SAFE_INTEGER) delete node.minimum;
    },
  });
  return schema as Tool['inputSchema'];
}
