import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { resolveTarget, runtimePlatforms } from './platforms.mjs';

const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
if (args.some((arg, index) => !['--all', '--target', '--pre-release', '--release'].includes(arg) && args[index - 1] !== '--target') || (args.includes('--all') && args.includes('--target'))) {
  throw new Error('Usage: npm run package -- [--target <platform>] [--all] [--pre-release] [--release]');
}
const targetIndex = args.indexOf('--target');
if (targetIndex >= 0 && !args[targetIndex + 1]) throw new Error('--target needs a value.');
const native = resolveTarget(`${process.platform}-${process.arch}`);
const targets = args.includes('--all') ? [...Object.keys(runtimePlatforms.targets).filter((target) => target !== native), native]
  : [resolveTarget(targetIndex >= 0 ? args[targetIndex + 1] : undefined)];
const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const release = args.includes('--release');
const preRelease = args.includes('--pre-release') || (release && manifest.preview === true);
if (release && preRelease !== manifest.preview) throw new Error('Release packaging must match the preview setting in package.json.');
function run(command, argv, target, wheel = true) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, { stdio: 'inherit', env: { ...process.env, KSG_TARGET: target, KSG_RUNTIME_SOURCE: wheel ? 'wheel' : 'installed' } });
    child.on('error', reject);
    child.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`)));
  });
}
let staged;
try {
  if (release) await run(process.execPath, ['scripts/release-check.mjs'], native, false);
  for (const target of targets) {
    staged = target;
    await run(process.execPath, [require.resolve('@vscode/vsce/vsce'), 'package', '--target', target, '--no-dependencies', '--githubBranch', 'main',
      ...(release ? [] : ['--allow-missing-repository', '--no-rewrite-relative-links']),
      ...(preRelease ? ['--pre-release'] : []),
      '--out', `artifacts/${manifest.name}-${manifest.version}-${target}.vsix`], target);
  }
} finally {
  // Keep F5 and subsequent local tests using a native runtime after cross packaging.
  if (staged && staged !== native) await run(process.execPath, ['scripts/build.mjs'], native, false);
}
