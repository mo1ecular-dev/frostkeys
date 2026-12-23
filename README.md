# Frostkey

A macro app for Windows with a liquid glass interface. Record, build, import and play keyboard and mouse macros, keep your apps one click away, and let Claude make macros for you.

## Using it

| | |
|---|---|
| **Record** | Press Record, or F7 anywhere. Press F7 again to finish. |
| **Stop** | F8 stops any macro or recording. |
| **Edit** | Click a macro. Add steps from the bottom row, drag to reorder, and click a step to change it. |
| **Import** | Drop files on the window. Reads Frostkey (`.frostkey`, `.json`), AutoHotkey (`.ahk`) and TinyTask (`.rec`) files. An imported macro shows you its steps once before it plays or its hotkey works. |
| **Apps** | Add installed apps, files or links, then click to open them. |
| **Christmas** | Switch in the title bar. |

Editor shortcuts: Ctrl+Z and Ctrl+Y undo and redo, Ctrl+D duplicates, Delete removes, Alt+Up and Alt+Down move, Shift-click selects a range.

## Connecting Claude

Open the Assistant tab while Frostkey is running.

- **Claude app**: press Connect Claude app, then Install in the window that Claude opens.
- **Claude Code**: press Connect Claude Code. With Claude Code installed you can also chat inside Frostkey.
- **Anything else that speaks MCP**: Connect by hand shows the address and key.

Claude asks before it plays a macro or opens an app. When it writes or changes a macro, that macro's hotkey stays off until you have looked at the steps. Choosing Allow in Settings turns both of these off.

The Assistant tab lists what Claude changed, with Undo and Redo for each change.

Claude can read your macros while it is connected, including text you typed while recording, so do not record passwords. The connection only listens on your own computer and needs a private key. Turn it off with Let Claude connect in Settings.

## Good to know

- Windows blocks programs from controlling apps that run as administrator, unless Frostkey does too.
- The installer is not signed, so Windows SmartScreen warns the first time. Some antivirus programs are wary of anything that presses keys for you.
- Many online games do not allow macros. Check the rules before using one there.

## Building it

Needs Node 22 or newer.

```
npm install
npm start            # build and run
npm test             # tests
npm run package      # Windows installer in release/
```

`npm run preview:build` makes a browser version of the interface that the interface tests use. The app tests in `test/app` drive the real app on Linux and need Xvfb, openbox, xdotool and xterm.
