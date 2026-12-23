/**
 * Runs windows-checks.ts with Windows Node under Wine.
 * Usage: WINE_NODE_DIR=<folder with node.exe and Windows builds of koffi and uiohook-napi> npx tsx test/engine/e2e/wine.ts [fr]
 */
import { build } from 'esbuild';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, sleep, startScreen } from './harness';

const dir = process.env.WINE_NODE_DIR!;
const layout = process.argv[2] ?? 'us';
const root = fileURLToPath(new URL('../../..', import.meta.url));
await build({
  entryPoints: { 'player-worker': join(root, 'src/main/engine/worker.ts') },
  outdir: dir, outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node', format: 'cjs', target: 'node22', minify: true,
  external: ['electron', 'koffi', 'uiohook-napi'], logLevel: 'warning',
});
await build({
  entryPoints: [join(root, 'test/engine/e2e/windows-checks.ts')], outfile: join(dir, 'windows-checks.mjs'),
  bundle: true, platform: 'node', format: 'esm', target: 'node22', external: ['koffi', 'uiohook-napi'], logLevel: 'warning',
});
copyFileSync(join(root, 'test/engine/e2e/wine-koffi.mjs'), join(dir, 'wine-koffi.mjs'));
await startScreen();
run('openbox', []);
execFileSync('setxkbmap', [layout]);
await sleep(300);
mkdirSync('/run/user/0', { recursive: true }); // Wine refuses to start without it
const env = {
  ...process.env, WINEPREFIX: join(dir, `prefix-${layout}`), WINEDEBUG: '-all', WINEDLLOVERRIDES: 'mscoree,mshtml=',
  ...(layout === 'fr' && { LC_ALL: 'fr_FR.UTF-8', LANG: 'fr_FR.UTF-8' }),
};
spawnSync('wineboot', ['-i'], { env, stdio: 'ignore' });
// Node on Wine cannot write to a pipe.
const out = join(dir, `out-${layout}.txt`);
writeFileSync(out, '');
const { status } = spawnSync('wine', ['node.exe', '--import', './wine-koffi.mjs', 'windows-checks.mjs', 'player-worker.cjs', layout], {
  cwd: dir, env, stdio: ['ignore', openSync(out, 'w'), openSync(out, 'a')], timeout: 90_000,
});
console.log(readFileSync(out, 'utf8'));
spawnSync('wineserver', ['-k'], { env });
process.exit(status ?? 1);
