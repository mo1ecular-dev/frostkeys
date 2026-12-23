import { KEYS } from '../../shared/keys';
import { countSteps, DEFAULT_PLAYBACK, durationOf, formatDuration, hotkeyLabel, needsLook } from '../../shared/macro';
import type { AppState, Hotkey, Macro, Playback, Settings } from '../../shared/types';
import type { Control } from '../control';
import { isToolName, TOOLS, type ToolName } from './definitions';
import { editSteps } from './edit';
import { parseHotkey } from './keys';
import { problem } from './problem';
import { findApp, findByName, indexSteps, neverReleased, readSteps, showSteps } from './steps';
import type { z } from 'zod';

const PAGE = 300;

export interface Outcome {
  ok: boolean;
  /** What Claude reads. */
  text: string;
  /** What the person reads in Frostkey. Only for calls that change or start something. */
  activity: string | null;
}

type Input<N extends ToolName> = z.infer<(typeof TOOLS)[N]['input']>;
interface Done {
  text: string;
  activity?: string;
}
interface Call {
  control: Control;
  /** Name of the MCP client, shown when Frostkey asks the person for approval. */
  client: string;
  state: AppState;
  /** Aborts when nobody is waiting for the answer any more. */
  signal: AbortSignal;
}
type Handler<N extends ToolName> = (input: Input<N>, call: Call) => Done | Promise<Done>;

const handlers: { [N in ToolName]: Handler<N> } = {
  get_status: (_, { state }) => ({ text: status(state) }),

  list_macros: (_, { state }) => ({
    text: state.macros.length
      ? state.macros.map((m) => `- "${m.name}" (id ${m.id}): ${summary(m, state.settings)}`).join('\n')
      : 'There are no macros yet. Use create_macro to make one.',
  }),

  get_macro: (input, { state }) => {
    const m = findMacro(state, input.macro);
    const index = indexSteps(m.steps);
    let steps = m.steps;
    let title = `"${m.name}" (id ${m.id}): ${summary(m, state.settings)}`;
    if (input.inside) {
      const step = index.find(input.inside);
      if (step?.type !== 'repeat') throw new Error(`"${input.inside}" is not a repeat step in this macro.`);
      steps = step.steps;
      title = `Inside repeat step ${input.inside} of "${m.name}", which plays ${step.times} times:`;
    }
    if (!steps.length) return { text: `${title}\nIt has no steps.` };
    const from = input.from ?? 1;
    if (from > steps.length) throw new Error(steps.length === 1 ? 'There is only 1 step.' : `There are only ${steps.length} steps.`);
    const page = steps.slice(from - 1, from - 1 + PAGE);
    const to = from + page.length - 1;
    const range = page.length === steps.length ? 'Steps:'
      : `Steps ${from} to ${to} of ${steps.length}.${to < steps.length ? ` Pass from: ${to + 1} to read on.` : ''} Change this macro with edit_steps, because the steps of update_macro would replace all of them:`;
    return { text: `${title}\n${range}\n${showSteps(page, index, input)}` };
  },

  create_macro: (input, { control, state }) => {
    const macro = control.createMacro({
      name: input.name,
      steps: readSteps(input.steps, { saved: indexSteps([]), apps: state.apps }),
      ...(input.hotkey !== undefined && { hotkey: readHotkey(input.hotkey) }),
      ...(input.playback && { playback: readPlayback(input.playback) }),
    }, 'claude');
    return {
      text: `Created "${macro.name}" (id ${macro.id}): ${summary(macro, state.settings)}${advice(macro, state.settings)}`,
      activity: `Created "${macro.name}".`,
    };
  },

  update_macro: ({ macro: ref, ...input }, { control, state }) => {
    const before = findMacro(state, ref);
    if (Object.values(input).every((v) => v === undefined)) throw new Error('Nothing to change. Pass name, steps, hotkey or playback.');
    const macro = control.updateMacro(before.id, {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.steps && { steps: readSteps(input.steps, { saved: indexSteps(before.steps), apps: state.apps }) }),
      ...(input.hotkey !== undefined && { hotkey: readHotkey(input.hotkey) }),
      ...(input.playback && { playback: readPlayback(input.playback, before.playback) }),
    }, 'claude');
    return {
      text: `Changed "${macro.name}": ${summary(macro, state.settings)}${advice(macro, state.settings)}`,
      activity: before.name === macro.name ? `Changed "${macro.name}".` : `Renamed "${before.name}" to "${macro.name}".`,
    };
  },

  edit_steps: (input, { control, state }) => {
    const before = findMacro(state, input.macro);
    const macro = control.updateMacro(before.id, { steps: editSteps(before.steps, input.edits, state.apps) }, 'claude');
    const steps = countSteps(macro.steps) <= 40 ? `\nSteps now:\n${showSteps(macro.steps, indexSteps(macro.steps))}` : '';
    return { text: `Changed "${macro.name}": ${summary(macro, state.settings)}${advice(macro, state.settings)}${steps}`, activity: `Edited the steps of "${macro.name}".` };
  },

  delete_macro: (input, { control, state }) => {
    const macro = findMacro(state, input.macro);
    control.deleteMacro(macro.id, 'claude');
    return { text: `Deleted "${macro.name}". The person can undo this in Frostkey.`, activity: `Deleted "${macro.name}".` };
  },

  run_macro: async (input, { control, state, client, signal }) => {
    const macro = findMacro(state, input.macro);
    await control.runMacroFor(client, macro.id, signal);
    const until = macro.playback.mode === 'until-stopped' ? ` It repeats until ${hotkeyLabel(state.settings.stopHotkey)} is pressed or stop_macro is used.` : '';
    return { text: `Started "${macro.name}".${until}`, activity: `Started "${macro.name}".` };
  },

  stop_macro: (_, { control, state }) => {
    if (state.run.status === 'idle') return { text: 'Nothing was playing.' };
    control.stopRun();
    return { text: `Stopped "${state.run.macroName}".`, activity: `Stopped "${state.run.macroName}".` };
  },

  list_apps: (_, { state }) => ({
    text: state.apps.length
      ? state.apps.map((a) => `- "${a.name}" (id ${a.id}), ${a.kind === 'file' ? 'app' : 'link'}`).join('\n')
      : 'There are no apps yet. The person can add them on the Apps tab in Frostkey.',
  }),

  launch_app: async (input, { control, state, client, signal }) => {
    const app = await control.launchAppFor(client, findApp(state.apps, input.app).id, signal);
    return { text: `Opened "${app.name}".`, activity: `Opened "${app.name}".` };
  },

  list_keys: () => ({
    text: `${KEYS.map((k) => (k.label === k.code ? k.code : `${k.code} (${k.label})`)).join(', ')}.\nBoth names work. Ctrl, Shift, Alt and Win mean the left one.`,
  }),
};

/** What a call was trying to do, for the activity list when it fails. */
const ATTEMPT: Partial<Record<ToolName, string>> = {
  create_macro: 'create a macro', update_macro: 'change a macro', edit_steps: 'edit a macro', delete_macro: 'delete a macro',
  run_macro: 'start a macro', stop_macro: 'stop the macro', launch_app: 'open an app',
};

/** Never throws. Every failure comes back as a sentence Claude can act on. */
export async function callTool(control: Control, client: string, name: string, args: unknown, signal: AbortSignal): Promise<Outcome> {
  if (!isToolName(name)) return { ok: false, text: `There is no tool called "${name}".`, activity: null };
  try {
    if (signal.aborted) throw new Error('The request was cancelled.');
    const input = TOOLS[name].input.safeParse(args ?? {});
    if (!input.success) throw new Error(problem(input.error));
    const done = await (handlers[name] as Handler<ToolName>)(input.data as never, { control, client, signal, state: control.state() });
    return { ok: true, text: done.text, activity: done.activity ?? null };
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    const attempt = ATTEMPT[name];
    return { ok: false, text, activity: attempt ? `Could not ${attempt}. ${text}` : null };
  }
}

function findMacro(state: AppState, ref: string): Macro {
  const macro = findByName(state.macros, ref);
  if (!macro) throw new Error(`There is no macro "${ref}", or more than one has that name. Use list_macros to get its id.`);
  return macro;
}

const readHotkey = (text: string | null): Hotkey | null => (text === null || !text.trim() ? null : parseHotkey(text));

function readPlayback(input: NonNullable<Input<'create_macro'>['playback']>, saved: Playback = DEFAULT_PLAYBACK): Playback {
  return {
    mode: input.mode ?? (input.times === undefined ? saved.mode : 'times'),
    times: input.times ?? saved.times,
    speed: input.speed ?? saved.speed,
    gapMs: input.gapMs ?? saved.gapMs,
  };
}

const WAITING = 'off until the person turns it on in Frostkey';

function summary(m: Macro, settings: Settings): string {
  const { mode, times, speed, gapMs } = m.playback;
  const rounds = mode === 'once' ? 'plays once' : mode === 'times' ? `plays ${times} times` : 'plays until stopped';
  const count = countSteps(m.steps);
  return [
    `${count} ${count === 1 ? 'step' : 'steps'}`,
    `${formatDuration(durationOf(m.steps) / speed)} per round`,
    rounds,
    ...(speed === 1 ? [] : [`${speed}x speed`]),
    ...(gapMs && mode !== 'once' ? [`${formatDuration(gapMs)} between rounds`] : []),
    m.hotkey ? `hotkey ${hotkeyLabel(m.hotkey)}${needsLook(m, settings) ? ` (${WAITING})` : ''}` : 'no hotkey',
  ].join(', ') + '.';
}

function advice(m: Macro, settings: Settings): string {
  const held = neverReleased(m.steps);
  return [
    ...(held.length ? [`Note: ${held.join(' and ')} ${held.length === 1 ? 'is' : 'are'} pressed down and never released. Add a step with action "up" unless that is intended.`] : []),
    ...(m.hotkey && needsLook(m, settings) ? [`Note: ${hotkeyLabel(m.hotkey)} does not start this macro yet. Ask the person to look at the macro in Frostkey and turn the hotkey on there.`] : []),
  ].map((note) => `\n${note}`).join('');
}

function status({ run, record, settings, macros, apps }: AppState): string {
  const playing = run.status === 'idle' ? 'Nothing is playing.'
    : `${run.status === 'countdown' ? 'About to play' : 'Playing'} "${run.macroName}"${run.round ? `, round ${run.round}${run.rounds ? ` of ${run.rounds}` : ''}` : ''}.`;
  const taken = [
    `${hotkeyLabel(settings.recordHotkey)} (record)`,
    `${hotkeyLabel(settings.stopHotkey)} (stop)`,
    ...macros.filter((m) => m.hotkey).map((m) => `${hotkeyLabel(m.hotkey!)} ("${m.name}"${needsLook(m, settings) ? `, ${WAITING}` : ''})`),
  ];
  return [
    playing,
    ...(record.status === 'idle' ? [] : ['The person is recording a macro.']),
    settings.claudeRuns === 'ask' ? 'The person approves each run and app launch in Frostkey.' : 'Runs and app launches start without asking the person.',
    `Macro hotkeys are ${settings.hotkeysOn ? 'on' : 'turned off in Settings'}. Hotkeys in use: ${taken.join(', ')}.`,
    `${macros.length} ${macros.length === 1 ? 'macro' : 'macros'}, ${apps.length} ${apps.length === 1 ? 'app' : 'apps'}.`,
  ].join('\n');
}
