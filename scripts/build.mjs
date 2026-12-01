import { context } from 'esbuild';
import { mkdir } from 'node:fs/promises';
await import('./prepare-parser.mjs');
await import('./prepare-notices.mjs');

await mkdir('artifacts', { recursive: true });
const build = await context({
  entryPoints: ['src/extension.ts'],
  outfile: 'dist/extension.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode'],
  sourcemap: true,
  logLevel: 'info',
});

if (process.argv.includes('--watch')) {
  await build.watch();
} else {
  try {
    await build.rebuild();
  } finally {
    await build.dispose();
  }
}
