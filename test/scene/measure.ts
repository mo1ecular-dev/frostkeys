/** Usage: npx tsx test/scene/measure.ts <screenshot.png>, with the test page being served. Counts frames and checks the scene's life cycle. */
import { chromium, type Page } from 'playwright-core';

const browser = await chromium.launch({
  executablePath: '/opt/pw-browsers/chromium',
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});

async function open(query: string, width = 1180, height = 760): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on('pageerror', (e) => console.log('page error', e.message));
  await page.goto(`http://localhost:5199/${query}`);
  await page.waitForFunction(() => window.frameCount > 0);
  await page.waitForTimeout(400);
  return page;
}
async function framesDuring(page: Page, ms: number): Promise<number> {
  const before = await page.evaluate(() => window.frameCount);
  await page.waitForTimeout(ms);
  return (await page.evaluate(() => window.frameCount)) - before;
}
/** Median time to draw the canvas. The software rasteriser runs on the CPU, so this is only an upper bound. */
async function cost(page: Page, redraw: boolean): Promise<string> {
  const times: number[] = [];
  for (let i = 0; i < 9; i++) {
    const count = await page.evaluate((redraw) => {
      if (redraw) window.scene.resize();
      return window.frameCount;
    }, redraw);
    await page.waitForFunction((count) => window.frameCount > count, count);
    times.push(await page.evaluate(() => window.drawMs));
  }
  return `${times.sort((a, b) => a - b)[4]!.toFixed(1)} ms`;
}

const page = await open('?gpu&time');
console.log('dusk idle, frames in 2 s:', await framesDuring(page, 2000));
await page.evaluate(() => { for (let i = 0; i < 100; i++) dispatchEvent(new Event('resize')); });
console.log('100 resize events, frames:', await framesDuring(page, 300));
console.log('dusk redraw 1180x760, software:', await cost(page, true));

const before = await page.evaluate(() => window.frameCount);
await page.evaluate(() => window.scene.setTheme('christmas'));
await page.waitForTimeout(1500);
console.log('cross-fade to christmas, frames in 1.5 s:', (await page.evaluate(() => window.frameCount)) - before);
console.log('christmas, frames in 2 s:', await framesDuring(page, 2000));
console.log('snow frame 1180x760, software:', await cost(page, false));
await page.evaluate(() => window.scene.setPaused(true));
await page.waitForTimeout(100);
console.log('christmas paused, frames in 1 s:', await framesDuring(page, 1000));
await page.evaluate(() => { window.scene.setPaused(false); window.scene.setMotion(false); });
await page.waitForTimeout(200);
console.log('christmas without motion, frames in 1 s:', await framesDuring(page, 1000));
await page.evaluate(() => window.scene.setTheme('dusk'));
console.log('switch without motion, frames:', await framesDuring(page, 800));

// Passed as text because tsx adds helpers to functions that do not exist in the page.
console.log('context loss:', await page.evaluate(`(async () => {
  const canvas = document.querySelector('canvas');
  const ext = canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  ext.loseContext();
  await wait(200);
  const lost = canvas.style.visibility;
  const count = window.frameCount;
  ext.restoreContext();
  await wait(1500);
  return lost + ' while lost, ' + (canvas.style.visibility || 'visible') + ' after restore, ' + (window.frameCount - count) + ' frames';
})()`));
if (process.argv[2]) await page.screenshot({ path: process.argv[2] });

const small = await open('?gpu&bare&theme=christmas', 320, 200);
console.log('snow frame rate, 320x200:', (await framesDuring(small, 3000)) / 3);
await browser.close();
