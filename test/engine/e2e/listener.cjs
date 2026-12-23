const { uIOhook } = require('uiohook-napi');
uIOhook.on('input', ({ type, time, keycode, x, y, button, rotation, direction }) => {
  process.stdout.write(`${JSON.stringify({ type, time, keycode, x, y, button, rotation, direction })}\n`);
});
uIOhook.start();
process.stdout.write('ready\n');
