/** Usage: npx tsx test/scene/shoot.ts <outdir> <name>:<w>x<h>@<dpr>[?query] ... with the test page being served. */
import { chromium } from 'playwright-core';

const [out, ...shots] = process.argv.slice(2);
const browser = await chromium.launch({
  executablePath: '/opt/pw-browsers/chromium',
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
for (const shot of shots) {
  const [, name = '', w, h, dpr, query = ''] = /^(\w[\w-]*):(\d+)x(\d+)@([\d.]+)(\?.*)?$/.exec(shot) ?? [];
  if (!name) throw new Error(`Cannot read "${shot}"`);
  const page = await browser.newPage({ viewport: { width: Number(w), height: Number(h) }, deviceScaleFactor: Number(dpr) });
  page.on('console', (m) => console.log(name, m.type(), m.text()));
  page.on('pageerror', (e) => console.log(name, 'error', e.message));
  await page.goto(`http://localhost:5199/${name.startsWith("decor") ? "decor.html" : ""}${query}`);
  await page.waitForFunction(() => window.frameCount > 0, undefined, { timeout: 30_000 });
  await page.evaluate(() => new Promise((done) => setTimeout(done, 300)));
  await page.screenshot({ path: `${out}/${name}.png` });
  await page.close();
}
await browser.close();
