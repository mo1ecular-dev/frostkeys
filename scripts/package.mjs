// Builds the Windows installer into release/. Usage: node scripts/package.mjs
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, posix } from 'node:path';
import { extractFile, listPackage } from '@electron/asar';
import { Arch, build, Platform } from 'electron-builder';

const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
run('node', ['scripts/build.mjs']);

// The app is packed from its own folder, so that it holds the native modules for Windows
// no matter which system this runs on, and nothing that is only needed for building.
const stage = 'release/stage';
await rm('release', { recursive: true, force: true });
await mkdir(stage, { recursive: true });
// Exactly the versions that were tested. npm checks every download against the lock file.
await cp('package.json', `${stage}/package.json`);
await cp('package-lock.json', `${stage}/package-lock.json`);
run('npm', ['ci', '--omit=dev', '--os=win32', '--cpu=x64', '--ignore-scripts', '--no-audit', '--no-fund'], stage);
await rm(`${stage}/package-lock.json`);
const { name, productName, version, description, author, license, main, dependencies } = JSON.parse(await readFile('package.json', 'utf8'));
await writeFile(`${stage}/package.json`, JSON.stringify({ name, productName, version, description, author, license, main, dependencies }, null, 2));
await cp('dist', `${stage}/dist`, { recursive: true });

const electronVersion = JSON.parse(await readFile('node_modules/electron/package.json', 'utf8')).version;
await build({
  targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
  config: {
    appId: 'app.frostkey.desktop',
    productName,
    electronVersion,
    npmRebuild: false,
    directories: { app: stage, output: 'release', buildResources: 'resources' },
    files: [
      '**/*',
      // Only the Windows x64 binaries are loaded, so the sources and other platforms stay out.
      '!node_modules/uiohook-napi/{libuiohook,src,binding.gyp}',
      '!node_modules/uiohook-napi/prebuilds/!(win32-x64)/**',
      '!node_modules/koffi/{vendor,lib,doc}/**',
      '!**/*.{md,d.ts,map,lib,c,cc,cpp,h,hh,inc,S,asm}',
    ],
    asarUnpack: ['node_modules/**/*.node', 'dist/main/player-worker.cjs', 'dist/bridge/mcp-bridge.cjs', 'node_modules/koffi/**', 'node_modules/@koromix/**'],
    win: { icon: 'resources/icon.ico', artifactName: 'Frostkey-Setup-${version}.${ext}' },
    nsis: { oneClick: true, perMachine: false, packElevateHelper: false, runAfterFinish: true, createDesktopShortcut: true },
    fileAssociations: [{ ext: 'frostkey', name: 'Frostkey macros', role: 'Editor' }],
    electronLanguages: ['en-US'],
    compression: 'maximum',
    publish: null,
  },
});

// Leaving out one file too many would only show up on someone's computer, when a macro is started.
const archive = 'release/win-unpacked/resources/app.asar';
const packed = new Set(listPackage(archive).map((f) => f.replaceAll('\\', '/').slice(1)));
const missing = [];
const seen = new Set();
const need = (file, from) => {
  const found = [file, `${file}.js`, `${file}.cjs`, `${file}.json`, `${file}/index.js`].find((f) => packed.has(f) && /\.\w+$/.test(f));
  if (!found) return missing.push(`${file} (from ${from})`);
  if (seen.has(found) || !/\.c?js$/.test(found)) return;
  seen.add(found);
  const source = extractFile(archive, found).toString();
  for (const [, path] of source.matchAll(/(?:\brequire\(|\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g)) need(posix.join(dirname(found), path), found);
};
for (const file of [
  main, 'dist/main/player-worker.cjs', 'dist/preload/index.cjs', 'dist/bridge/mcp-bridge.cjs', 'dist/renderer/renderer/index.html', 'dist/renderer/overlay/index.html',
  'node_modules/koffi/index.cjs', 'node_modules/koffi/index.js', 'node_modules/@koromix/koffi-win32-x64/index.js', 'node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node',
  'node_modules/uiohook-napi/dist/index.js', 'node_modules/uiohook-napi/prebuilds/win32-x64/uiohook-napi.node', 'node_modules/node-gyp-build/index.js',
]) need(file, 'the app');
if (missing.length) throw new Error(`The installer is missing files:\n${missing.join('\n')}`);
console.log(`Checked ${seen.size} packed scripts, nothing is missing.`);
