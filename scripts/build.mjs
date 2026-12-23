// Bundles everything into dist/. Usage: node scripts/build.mjs [--dev]
import { build as esbuild } from 'esbuild';
import { build as vite } from 'vite';
import { cp, mkdir, rm } from 'node:fs/promises';

const dev = process.argv.includes('--dev');
await rm('dist', { recursive: true, force: true });

const node = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: dev,
  minify: !dev,
  legalComments: 'none',
  external: ['electron', 'koffi', 'uiohook-napi'],
  logLevel: 'warning',
  outExtension: { '.js': '.cjs' },
};
await Promise.all([
  esbuild({
    ...node,
    entryPoints: { index: 'src/main/index.ts', 'player-worker': 'src/main/engine/worker.ts' },
    outdir: 'dist/main',
  }),
  esbuild({ ...node, entryPoints: { index: 'src/preload/index.ts' }, outdir: 'dist/preload' }),
  // Shipped inside the Claude Desktop extension, so it must not depend on anything outside itself.
  esbuild({ ...node, external: [], entryPoints: { 'mcp-bridge': 'src/bridge/index.ts' }, outdir: 'dist/bridge' }),
  mkdir('dist/assets', { recursive: true }).then(() => Promise.all(['icon.png', 'tray.png'].map((f) => cp(`resources/${f}`, `dist/assets/${f}`)))),
  vite({ configFile: 'vite.config.ts', logLevel: 'warn' }),
]);
