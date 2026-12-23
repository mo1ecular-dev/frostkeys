import { describe, expect, test } from 'vitest';
import { ahk, brief, bytesOf, only, sent } from './helpers';
import { importFile } from '../../src/main/importers';

const key = (code: string, mods: Partial<Record<'ctrl' | 'alt' | 'shift' | 'meta', boolean>> = {}) => ({ code, ctrl: false, alt: false, shift: false, meta: false, ...mods });

describe('Send', () => {
  test.each([
    ['e', 'tap KeyE'],
    ['7', 'tap Digit7'],
    ['/', 'tap Slash'],
    ['E', 'text "E"'],
    ['hello', 'text "hello"'],
    ['{Enter}', 'tap Enter'],
    ['{enter}{TAB}{Esc}{Space}{PgDn}{F5}{LWin}', 'tap Enter; tap Tab; tap Escape; tap Space; tap PageDown; tap F5; tap MetaLeft'],
    ['{e down}', 'down KeyE; wait 86400000'],
    ['{e down}{e up}', 'down KeyE; up KeyE'],
    ['{Left 5}', '5x[tap ArrowLeft]'],
    ['{a 3}b', '3x[tap KeyA]; tap KeyB'],
    ['{a 0}b', 'tap KeyB'],
    ['^c', 'down ControlLeft; tap KeyC; up ControlLeft'],
    ['^+{Esc}', 'down ControlLeft; down ShiftLeft; tap Escape; up ShiftLeft; up ControlLeft'],
    ['!{Tab 2}', 'down AltLeft; 2x[tap Tab]; up AltLeft'],
    ['#r', 'down MetaLeft; tap KeyR; up MetaLeft'],
    ['+abc', 'down ShiftLeft; tap KeyA; up ShiftLeft; text "bc"'],
    // AutoHotkey has no groups: a modifier only affects the very next key, here the bracket.
    ['^(ac)', 'down ControlLeft; down ShiftLeft; tap Digit9; up ShiftLeft; up ControlLeft; text "ac)"'],
    ['(hi)', 'text "(hi)"'],
    ['^A', 'down ControlLeft; down ShiftLeft; tap KeyA; up ShiftLeft; up ControlLeft'],
    ['{!}{+}{^}{#}{{}{}}', 'text "!+^#{}"'],
    ['Hi{!} there', 'text "Hi! there"'],
    ['{Shift down}ab{Shift up}c', 'down ShiftLeft; tap KeyA; tap KeyB; up ShiftLeft; tap KeyC'],
    ['{Blind}{w down}{w up}', 'down KeyW; up KeyW'],
    ['{Blind}^c', 'down ControlLeft; tap KeyC; up ControlLeft'],
    ['{Text}^c{Enter}', 'text "^c{Enter}"'],
    ['a{Raw}!{b}', 'tap KeyA; text "!{b}"'],
    ['{U+263A}', 'text "☺"'],
    ['{U+1F600}!', 'text "😀"'],
    ['{Asc 0233}', 'text "é"'],
    ['{Asc 0150}{Asc 65}', 'text "–A"'],
    ['{vk41}{sc02A}{vk0Dsc11C}', 'tap KeyA; tap ShiftLeft; tap NumpadEnter'],
    ['{Click}', 'click left'],
    ['{Click, 100, 200}', 'click left 100,200'],
    ['{Click 100 200 right 2}', 'double right 100,200'],
    ['{Click down}{Click up}', 'down left; up left'],
    ['{LButton down}{LButton up}{RButton}', 'down left; up left; click right'],
    ['{WheelDown 3}', 'scroll 0,3'],
    ['a`nb', 'tap KeyA; tap Enter; tap KeyB'],
    ['50`% off', 'text "50% off"'],
    ['one, two, three', 'text "one, two, three"'],
    ['é', 'text "é"'],
    ['{Numpad5}{NumpadAdd}', 'tap Numpad5; tap NumpadAdd'],
  ])('%s', (keys, expected) => {
    expect(sent(keys)).toBe(expected);
  });

  test('unknown keys are reported and the rest is kept', () => {
    const m = only('F1::Send a{Volume_Up}{Nonsense}{F13}b');
    expect(m.brief).toBe('text "ab"');
    expect(m.notes).toEqual(expect.arrayContaining([
      expect.stringMatching(/^Line 1: Frostkey has no "Volume_Up" key/), expect.stringMatching(/"Nonsense" isn't a key/), expect.stringMatching(/no "F13" key/),
    ]));
  });
  test('raw and text commands take everything literally', () => {
    expect(only('F1::SendRaw, ^c {Enter}!').brief).toBe('text "^c {Enter}!"');
    expect(only('F1::SendText e').brief).toBe('text "e"');
  });
  test('shift stays down across commands', () => {
    expect(only('F1::\nSend {Shift down}\nSend ab\nSend {Shift up}\nreturn').brief).toBe('down ShiftLeft; tap KeyA; tap KeyB; up ShiftLeft');
  });
  test('SetKeyDelay changes the pace of Send but not of SendInput', () => {
    const m = only('SetKeyDelay, 50, 30\nF1::\nSend e\nSendInput e\nSend hi\nreturn');
    expect(m.steps).toMatchObject([
      { type: 'key', holdMs: 30 }, { type: 'wait', ms: 50 }, { type: 'key', holdMs: 20 }, { type: 'text', delayMs: 50 },
    ]);
  });
});

describe('mouse', () => {
  test.each([
    ['Click', 'click left'],
    ['Click, right', 'click right'],
    ['Click 100, 200', 'click left 100,200'],
    ['Click, 100, 200, 2', 'double left 100,200'],
    ['Click, 100, 200, middle, 5', '5x[click middle 100,200]'],
    ['Click, 2', 'double left'],
    ['Click, -5, 20, 0', 'move -5,20'],
    ['Click, WheelUp, 4', 'scroll 0,-4'],
    ['Click, 10, 20, WheelDown', 'move 10,20; scroll 0,1'],
    ['Click, Rel, 30, 40', 'move by 30,40; click left'],
    ['MouseMove, 10, 20', 'move 10,20'],
    ['MouseMove, 10, 20, 0, R', 'move by 10,20'],
    ['MouseMove, 5+5, 2*10', 'move 10,20'],
    ['MouseClick', 'click left'],
    ['MouseClick, left', 'click left'],
    ['MouseClick, right, 5, 6', 'click right 5,6'],
    ['MouseClick, left, 5, 6, 2', 'double left 5,6'],
    ['MouseClick, left, , , 3', '3x[click left]'],
    ['MouseClick, WheelDown, , , 2', 'scroll 0,2'],
    ['MouseClickDrag, left, 1, 2, 300, 400', 'down left 1,2; move 300,400; up left'],
    ['DllCall("mouse_event", "UInt", 0x01, "Int", 120, "Int", -30, "UInt", 0, "Int", 0)', 'move by 120,-30'],
  ])('%s', (line, expected) => {
    expect(only(`F1::${line}`).brief).toBe(expected);
  });
  test('press and release', () => {
    expect(only('F1::\nClick, down\nSleep 500\nClick, up\nreturn').brief).toBe('down left; wait 500; up left');
    expect(only('F1::\nMouseClick, left, 5, 6, 1, 0, D\nMouseClick, left, , , 1, 0, U\nreturn').brief).toBe('down left 5,6; up left');
  });
  test('speed becomes a duration, except with SendInput where moves are instant', () => {
    const duration = (script: string) => (only(script).steps[0] as { durationMs: number }).durationMs;
    expect(duration('F1::MouseMove, 10, 20, 0')).toBe(0);
    expect(duration('F1::MouseMove, 10, 20, 50')).toBeGreaterThan(1000);
    expect(duration('F1::MouseMove, 10, 20, 100')).toBeGreaterThan(duration('F1::MouseMove, 10, 20, 50'));
    expect(duration('SendMode Input\nF1::MouseMove, 10, 20, 50')).toBe(0);
  });
  test('positions relative to a window are pointed out once', () => {
    const warning = /active window, but Frostkey uses the whole screen/;
    expect(only('F1::Click, 1, 2').notes.filter((n) => warning.test(n))).toHaveLength(1);
    expect(only('CoordMode, Mouse, Screen\nF1::Click, 1, 2').notes).toEqual([]);
    expect(only('CoordMode "Mouse", "Screen"\nF1::Click("1 2")').notes).toEqual([]);
    expect(only('CoordMode "Mouse", "Screen"\nF1::Click 100 200').brief).toBe('click left 100,200');
    expect(only('F1::Click').notes).toEqual([]);
  });
  test('hotkeys Windows needs for itself are left out, and the note says so', () => {
    const { drafts, notes } = ahk('#Space::Send, a');
    expect(drafts[0]).toMatchObject({ steps: [{ type: 'key', code: 'KeyA' }] });
    expect(drafts[0]!.hotkey ?? null).toBeNull();
    expect(notes.join('\n')).toMatch(/without its hotkey.*Win/);
  });
  test('side buttons and unknown positions are skipped, never clicked somewhere else', () => {
    const { drafts, notes } = ahk('F1::\nClick, X1\nClick, %x%, %y%\nMouseMove, x, 5\nClick, 5, 6, sideways\nreturn');
    expect(drafts).toEqual([]);
    expect(notes.join('\n')).toMatch(/Line 2: .*side buttons[^]*Lines 3 and 4: The position is only known[^]*Line 5: The click option "sideways"/);
  });
});

describe('hotkeys', () => {
  test.each([
    ['F6', key('F6')],
    ['^!e', key('KeyE', { ctrl: true, alt: true })],
    ['+F2', key('F2', { shift: true })],
    ['~*$F3', key('F3')],
    ['<^>!m', key('KeyM', { ctrl: true, alt: true })],
    ['^+', key('Equal', { ctrl: true, shift: true })],
    ['^Numpad1', key('Numpad1', { ctrl: true })],
    ['LCtrl & k', key('KeyK', { ctrl: true })],
    ['^`;', key('Semicolon', { ctrl: true })],
    ['vk75', key('F6')],
    ['^sc012', key('KeyE', { ctrl: true })],
  ])('%s', (spec, expected) => {
    const m = only(`${spec}::Click`);
    expect(m.hotkey).toEqual(expected);
    expect(m.brief).toBe('click left');
  });
  test.each(['LButton', 'WheelUp', 'a & b', 'Joy1', 'XButton1', 'CapsLock & j', 'Media_Next'])('%s cannot start a macro, which is said', (spec) => {
    const m = only(`${spec}::Send hi`);
    expect(m.hotkey).toBeNull();
    expect(m.notes.join()).toMatch(/Line 1: Frostkey can't use ".*" as a hotkey/);
  });
  test('a hotkey that would block typing is dropped', () => {
    const m = only('e::Send hi');
    expect(m.hotkey).toBeNull();
    expect(m.notes.join()).toMatch(/without its hotkey\. .*block normal typing/);
  });
  test('stacked hotkeys share their steps', () => {
    for (const script of ['F1::\nF2::\nSend hi\nreturn', 'F1::\nF2::Send hi', 'F1::\nF2::{\nSend "hi"\n}']) {
      const { drafts } = ahk(script);
      expect(drafts.map((d) => [d.name, d.hotkey?.code, brief(d.steps)])).toEqual([['script (F1)', 'F1', 'text "hi"'], ['script (F2)', 'F2', 'text "hi"']]);
    }
  });
  test('on release', () => {
    const { drafts, notes } = ahk('F1::Send {w down}\nF1 up::Send {w up}');
    expect(drafts.map((d) => [d.name, d.hotkey?.code ?? null])).toEqual([['script (F1)', 'F1'], ['script (F1 release)', null]]);
    expect(notes).toEqual([
      '"script (F1 release)" was added without its hotkey. "script (F1)" already uses F1.',
      'Line 1: The script leaves a key or button pressed. The macro holds it until you stop it.',
      'Line 2: This hotkey reacted to letting the key go. In Frostkey it reacts to pressing it.',
    ]);
  });
  test('remaps and script controls are explained', () => {
    const { drafts, notes } = ahk('CapsLock::Ctrl\nXButton1::e\nF8::Pause\nEsc::ExitApp\nF5::Reload\nF1::Send hi');
    expect(drafts).toHaveLength(1);
    expect(notes).toHaveLength(5);
    expect(notes[0]).toBe('Line 1: "Caps Lock" was turned into another key. Frostkey can\'t swap keys, so it was skipped.');
    expect(notes[3]).toMatch(/"Esc" only stopped or paused the script/);
  });
  test('window limits are mentioned', () => {
    expect(only('#IfWinActive, ahk_exe RobloxPlayerBeta.exe\nF1::Send hi\n#IfWinActive').notes).toEqual(['Line 1: The script limits hotkeys to certain windows. In Frostkey they work everywhere.']);
    expect(only('#HotIf WinActive("Roblox")\nF1::Send("hi")\n#HotIf').notes).toHaveLength(1);
  });
});

describe('loops', () => {
  test('counted and nested', () => {
    expect(only('F1::\nLoop, 3\n{\n  Send a\n  Loop 2\n    Send b\n  Sleep 10\n}\nSend c\nreturn').brief).toBe('3x[tap KeyA; 2x[tap KeyB]; wait 10]; tap KeyC');
    expect(only('F1::\nLoop 5 {\nSend a\n}\nreturn').brief).toBe('5x[tap KeyA]');
    expect(only('F1::\nLoop % 2 * 3\nSend a\nreturn').brief).toBe('6x[tap KeyA]');
  });
  test('an endless outer loop repeats until stopped', () => {
    const m = only('F1::\nLoop\n{\nSend a\nSleep 50\n}\nreturn');
    expect(m.playback?.mode).toBe('until-stopped');
    expect(m.brief).toBe('tap KeyA; wait 50');
    expect(m.notes).toEqual([]);
    for (const head of ['while true', 'While (1)', 'loop {', 'Loop,']) {
      const open = head.endsWith('{') ? '' : '{';
      expect(only(`F1::\n${head}\n${open}\nSend a\n}\nreturn`).playback?.mode).toBe('until-stopped');
    }
  });
  test('an endless loop after other steps becomes a long one, with a note', () => {
    const m = only('F1::\nSend {w down}\nLoop {\nClick\n}\nreturn');
    expect(m.playback?.mode ?? 'once').toBe('once');
    expect(m.brief).toBe('down KeyW; 100000x[click left]');
    expect(m.notes.join()).toMatch(/Line 3: Only a whole macro can repeat without end/);
  });
  test('a starting pause does not stop a loop from being endless', () => {
    const m = only('Sleep 3000\nLoop {\nClick\nSleep 10\n}');
    expect([m.playback?.mode, m.brief]).toEqual(['until-stopped', 'click left; wait 10']);
    expect(m.notes.join()).toMatch(/pause before this loop was left out/);
  });
  test('break ends a loop', () => {
    expect(only('F1::\nLoop {\nSend a\nbreak\nSend b\n}\nSend c\nreturn').brief).toBe('tap KeyA; tap KeyC');
  });
  test('return inside a loop ends the macro', () => {
    expect(only('F1::\nLoop {\nSend a\nreturn\n}\nSend c\nreturn').brief).toBe('tap KeyA');
  });
  test('loops with a condition run on, with a warning', () => {
    const m = only('F1::\nWhile GetKeyState("F1", "P")\n{\nClick\nSleep 10\n}\nreturn');
    expect(m.playback?.mode).toBe('until-stopped');
    expect(m.notes.join()).toMatch(/may behave differently[^]*Line 2: Frostkey can't check what ends this loop/);
    expect(only('F1::\nLoop {\nClick\n} Until x > 5\nreturn').notes.join()).toMatch(/what ends this loop/);
  });
  test('file loops, for loops and switches are skipped whole', () => {
    const { drafts, notes } = ahk('F1::\nLoop, Files, C:\\*.txt\n{\nSend a\n}\nfor k, v in list {\nSend b\n}\nswitch x {\ncase 1:\nSend c\n}\nSend d\nreturn');
    expect(brief(drafts[0]!.steps)).toBe('tap KeyD');
    expect(notes.join('\n')).toMatch(/Line 2: Loops over files[^]*Line 6: "for"[^]*Line 9: "switch"/);
  });
  test('goto back to a label repeats', () => {
    const m = only('F1::\nagain:\nSend e\nSleep 1000\nGoto, again');
    expect([m.playback?.mode, m.brief]).toEqual(['until-stopped', 'tap KeyE; wait 1000']);
  });
});

describe('conditions and variables', () => {
  test('constant variables are filled in without a warning', () => {
    const m = only('delay := 250\nkey = e\nname := "Bob"\nF1::\nSend, {%key% down}\nSleep, %delay%\nSend, {%key% up}\nSend, Hi %name%\nSleep, delay * 2\nreturn');
    expect(m.brief).toBe('down KeyE; wait 250; up KeyE; text "Hi Bob"; wait 500');
    expect(m.notes).toEqual([]);
  });
  test('changing values are used once, with a warning', () => {
    const m = only('delay := 100\nF1::\nSend a\nSleep, %delay%\nreturn\nF2::delay += 50');
    expect(m.brief).toBe('tap KeyA; wait 100');
    expect(m.notes.join()).toMatch(/Line 4: This uses a value that changes/);
  });
  test('random pauses use the middle', () => {
    expect(only('F1::\nRandom, r, 50, 150\nSend a\nSleep, %r%\nreturn').brief).toBe('tap KeyA; wait 100');
    expect(only('F1::{\nSend("a")\nSleep(Random(50, 150))\n}').brief).toBe('tap KeyA; wait 100');
  });
  test('an unknown pause is never left out, because that would flood the computer', () => {
    const m = only('InputBox, wait, Speed\nF1::\nLoop {\nClick\nSleep, %wait%\n}\nreturn');
    expect(m.brief).toBe('click left; wait 100');
    expect(m.notes.join()).toMatch(/Line 5: The length of this pause is only known/);
  });
  test('unknown text is left out', () => {
    const m = only('F1::Send Today is %A_DDDD%{Enter}');
    expect(m.brief).toBe('text "Today is "; tap Enter');
    expect(m.notes.join()).toMatch(/Part of this text is only known/);
  });
  test('no key or click is guessed when its name or place is unknown', () => {
    const m = only('F1::\nSend a{%key% down}^%key%b{Click %x% %y%}{%key%}{Enter %n%}\nreturn');
    expect(m.brief).toBe('text "ab"');
    expect(m.notes.join()).toMatch(/Line 2: Part of this text is only known/);
  });
  test('else branches are kept but turned off', () => {
    const m = only('F1::\nif (x > 1) {\nSend a\n} else if (x > 2) {\nSend b\n} else {\nSend c\n}\nSend d\nreturn');
    expect(m.brief).toBe('tap KeyA; ~tap KeyB; ~tap KeyC; tap KeyD');
    expect(m.notes.join()).toMatch(/Lines 2 and 4: .*one side of this "if" always runs/);
  });
  test('known conditions pick one side quietly', () => {
    const m = only('fast := true\nF1::\nif (fast)\nSend a\nelse\nSend b\nif false {\nSend c\n}\nreturn');
    expect([m.brief, m.notes]).toEqual(['tap KeyA', []]);
  });
  test('functions and labels are followed', () => {
    expect(only('F1::\nPress("e", 40)\nGosub, Finish\nreturn\nPress(k, ms) {\nSend {%k% down}\nSleep %ms%\nSend {%k% up}\n}\nFinish:\nSend f\nreturn').brief).toBe('down KeyE; wait 40; up KeyE; tap KeyF');
    expect(only('#Requires AutoHotkey v2\nF1::Hop()\nHop() => Send("{Space}")').brief).toBe('tap Space');
  });
  test('endless recursion ends', () => {
    const m = only('F1::Again()\nAgain() {\nSend a\nAgain()\n}');
    expect(m.brief).toBe('tap KeyA');
    expect(m.notes.join()).toMatch(/starts itself again/);
  });
});

describe('scripts people share', () => {
  test('auto clicker with a toggle loop', () => {
    const m = only(`#NoEnv
#SingleInstance force
#MaxThreadsPerHotkey 2
SetBatchLines, -1

F6::
Toggle := !Toggle
Loop
{
    If (!Toggle)
        Break
    Click
    Sleep 83 ; Make this number higher for slower clicks
}
Return

F8::ExitApp
`);
    expect(m).toMatchObject({ name: 'script', hotkey: key('F6'), playback: { mode: 'until-stopped' }, brief: 'click left; wait 83' });
    expect(m.steps[0]).toMatchObject({ type: 'click', button: 'left', action: 'click', at: null });
    expect(m.notes[0]).toMatch(/depends on conditions/);
  });
  test('auto clicker with a timer, version 1', () => {
    const m = only('F6::\ntoggle := !toggle\nif (toggle) {\nSetTimer, ClickIt, 50\n} else {\nSetTimer, ClickIt, Off\n}\nreturn\n\nClickIt:\nClick\nreturn');
    expect([m.playback?.mode, m.brief]).toEqual(['until-stopped', 'click left; wait 50']);
  });
  test('auto clicker with a timer, version 2', () => {
    const { drafts } = ahk(`#Requires AutoHotkey v2.0
#SingleInstance
on := false
F6:: {
    global on
    on := !on
    SetTimer(DoClick, on ? 50 : 0)
}
DoClick() {
    Click
}
F7::SetTimer(() => Send("e"), 1000)
Esc::ExitApp`);
    expect(drafts.map((d) => [d.hotkey?.code, d.playback?.mode, brief(d.steps)])).toEqual([
      ['F6', 'until-stopped', 'click left; wait 50'], ['F7', 'until-stopped', 'tap KeyE; wait 1000'],
    ]);
  });
  test('timer switched with the off half first', () => {
    expect(only('#Requires AutoHotkey v2\nF6::SetTimer(Hit, (t := !t) ? 0 : 40)\nHit() => Click()').brief).toBe('click left; wait 40');
    expect(only('F6::\nt := !t\nSetTimer, Hit, % t ? "Off" : 40\nreturn\nHit:\nClick\nreturn').brief).toBe('click left; wait 40');
  });
  test('key spammer', () => {
    const m = only('^j::\nLoop, 10\n{\n  Send, e\n  Sleep, 100\n  SendInput {Space down}\n  Sleep 50\n  SendInput {Space up}\n}\nreturn');
    expect(m.hotkey).toEqual(key('KeyJ', { ctrl: true }));
    expect(m.brief).toBe('10x[tap KeyE; wait 100; down Space; wait 50; up Space]');
    expect(m.notes).toEqual([]);
  });
  test('fishing loop', () => {
    const m = only(`CoordMode, Mouse, Screen
castTime = 500
F1::
Loop {
  MouseMove, 960, 540, 10
  Click, 960, 540, down
  Sleep, %castTime%
  Click, 960, 540, up
  Sleep, 1000 * 8
  PixelSearch, px, py, 900, 500, 1000, 600, 0x00FF00, 5, Fast
  if ErrorLevel = 0
    Click %px% %py%
  Loop, 20
  {
    Send {Space}
    Sleep 25
  }
}
return
F2::Pause`);
    expect([m.playback?.mode, m.brief]).toEqual(['until-stopped', 'move 960,540; down left 960,540; wait 500; up left 960,540; wait 8000; 20x[tap Space; wait 25]']);
    expect(m.notes.join('\n')).toMatch(/Line 10: "PixelSearch" isn't supported/);
  });
  test('text expander', () => {
    const { drafts, notes } = ahk(`; my shortcuts
::btw::by the way
:*:sig#::Best regards,{Enter}John
:R:br::{literal}
::addr::
(
1 Main St
Town
)
^!e::Send my.email@example.com
^!m::
SendRaw, 100\`% {sure} ^^
return`);
    expect(drafts.map((d) => [d.name, brief(d.steps)])).toEqual([
      ['script (btw)', 'text "by the way"'],
      ['script (sig#)', 'text "Best regards,"; tap Enter; text "John"'],
      ['script (br)', 'text "{literal}"'],
      ['script (addr)', 'text "1 Main St"; tap Enter; text "Town"'],
      ['script (Ctrl + Alt + E)', 'text "my.email@example.com"'],
      ['script (Ctrl + Alt + M)', 'text "100% {sure} ^^"'],
    ]);
    expect(drafts.slice(0, 4).every((d) => d.hotkey === null)).toBe(true);
    expect(notes).toEqual([expect.stringMatching(/^Lines 2, 3, 4 and 5: Frostkey can't watch for typed shortcuts/)]);
  });
  test('key hold toggles keep holding until stopped', () => {
    const v1 = only('F2::\nToggle := !Toggle\nIf (Toggle)\n    Send {w down}\nelse\n    Send {w up}\nreturn');
    expect([v1.playback?.mode, v1.brief]).toEqual(['until-stopped', 'down KeyW; ~up KeyW; wait 86400000']);
    const early = only('$F3::\nif (sprint) {\n  Send {Shift up}\n  sprint := false\n  return\n}\nSend {Shift down}\nsprint := true\nreturn');
    expect([early.playback?.mode, early.brief]).toEqual(['until-stopped', '~up ShiftLeft; down ShiftLeft; wait 86400000']);
    const v2 = only('#Requires AutoHotkey v2.0\nF2:: {\n    static on := false\n    on := !on\n    if on\n        Send "{w down}"\n    else\n        Send "{w up}"\n}');
    expect([v2.playback?.mode, v2.brief]).toEqual(['until-stopped', 'down KeyW; ~up KeyW; wait 86400000']);
    const short = only('#Requires AutoHotkey v2.0\nF3::Send (t := !t) ? "{LButton down}" : "{LButton up}"');
    expect(short.brief).toBe('down left; wait 86400000');
  });
  test('anti-idle script without a hotkey', () => {
    const m = only('#Persistent\nSetTimer, MoveIt, 60000\nreturn\nMoveIt:\nMouseMove, 1, 0, 0, R\nMouseMove, -1, 0, 0, R\nreturn');
    expect(m).toMatchObject({ hotkey: null, playback: { mode: 'until-stopped' }, brief: 'move by 1,0; move by -1,0; wait 60000' });
  });
  test('version 2 combo with functions, comments and joined lines', () => {
    const m = only(`#Requires AutoHotkey v2.0
/* combo
   F9::Send "never"
*/
F4::
{
    SendMode "Event"
    SetKeyDelay 30, 15
    Send "{1}"           ; first skill
    Sleep 200
    Send "{Text}gg \`n"
    Click 640, 360, "Right"
    MouseMove(
        100,
        200,
        0
    )
    Click("100 200 2"), Sleep(25)
}`);
    expect(m.brief).toBe('tap Digit1; wait 230; text "gg "; tap Enter; wait 30; click right 640,360; move 100,200; double left 100,200; wait 25');
  });
});

describe('statements over several lines', () => {
  test('sections of literal text', () => {
    expect(only('F1::\nSend,\n(\none\n  two ; kept\n)\nreturn').brief).toBe('text "one"; tap Enter; text "  two ; kept"');
    expect(only('F1::\nSend\n(LTrim Join|\n  a\n  b\n)\nreturn').brief).toBe('text "a|b"');
    expect(only('#Requires AutoHotkey v2\nF1::\n{\nSend "\n(\n    say "hi"\n    there\n)"\n}').brief).toBe('text "say \\"hi\\""; tap Enter; text "there"');
  });
  test('operators, commas and open brackets', () => {
    expect(only('x := "a" . "b"\n  . "c"\nF1::Send, %x%').brief).toBe('text "abc"');
    expect(only('F1::\nMouseMove, 10\n, 20\nreturn').brief).toBe('move 10,20');
    expect(only('#Requires AutoHotkey v2\nF1::Click(\n10,\n20\n)').brief).toBe('click left 10,20');
  });
  test('comments', () => {
    expect(only('/* F9::Send no\nF8::Send no */\nF1::Send a;b ; no\n;F2::Send no\n/*\n*/ F3::Send c'.replace('*/ F3::Send c', '*/')).brief).toBe('text "a;b"');
    expect(ahk('F1::Send `;x\n/* open to the end\nF2::Send b').drafts.map((d) => brief(d.steps))).toEqual(['text ";x"']);
  });
  test('line numbers point into the original file', () => {
    expect(only('; one\n\n/*\n*/\nF1::\nSend,\n(\na\n)\nMsgBox, hi\nreturn').notes).toEqual(['Line 10: "MsgBox" isn\'t supported, so it was skipped.']);
  });
});

describe('files', () => {
  const script = 'F1::Send héllo{Enter}\r\nF2::Send b\r\n';
  const expected = [['x (F1)', 'text "héllo"; tap Enter'], ['x (F2)', 'tap KeyB']];
  const read = (bytes: Uint8Array) => importFile('C:\\scripts\\x.ahk', bytes).drafts.map((d) => [d.name, brief(d.steps)]);
  const utf16 = (text: string, big: boolean, mark: boolean) => {
    const out = Buffer.from((mark ? '\ufeff' : '') + text, 'utf16le');
    return new Uint8Array(big ? out.swap16() : out);
  };
  test.each([
    ['UTF-8', bytesOf(script)],
    ['UTF-8 with mark', bytesOf(`\ufeff${script}`)],
    ['UTF-16 LE', utf16(script, false, true)],
    ['UTF-16 BE', utf16(script, true, true)],
    ['UTF-16 LE without mark', utf16(script, false, false)],
    ['UTF-16 BE without mark', utf16(script, true, false)],
    ['Windows-1252', new Uint8Array(Buffer.from(script, 'latin1'))],
    ['old Mac line ends', bytesOf(script.replaceAll('\r\n', '\r'))],
  ])('%s', (_, bytes) => expect(read(bytes)).toEqual(expected));

  test('nothing to play', () => {
    for (const text of ['', '; only a comment', 'MsgBox, hi', 'x := 5', '\ufeff']) {
      const { drafts, notes } = importFile('a.ahk', bytesOf(text));
      expect(drafts).toEqual([]);
      expect(notes.length).toBeGreaterThan(0);
    }
  });
  test('skipped lines name the line and the command once per kind', () => {
    const { notes } = ahk('F1::\nSend a\nMsgBox, one\nToolTip, two\nMsgBox, three\n???\nRun, https://example.com\nreturn');
    expect(notes).toEqual([
      'Lines 3 and 5: "MsgBox" isn\'t supported, so it was skipped.',
      'Line 4: "ToolTip" isn\'t supported, so it was skipped.',
      'Line 6: This line couldn\'t be read, so it was skipped.',
      'Line 7: Opening "https://example.com" was skipped. Add it under Apps, then add an "Open app" step to the macro.',
    ]);
  });
  test('notes stay a readable number', () => {
    const { notes } = ahk(`F1::\nSend a\n${Array.from({ length: 500 }, (_, i) => `Command${i}, x`).join('\n')}`);
    expect(notes.length).toBeLessThanOrEqual(42);
    expect(notes.at(-1)).toMatch(/more notes are not shown/);
  });
});
