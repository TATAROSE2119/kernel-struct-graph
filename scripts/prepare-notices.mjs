import { readFile, readdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const root = resolve('.');
const manifest = JSON.parse(await readFile('package.json', 'utf8'));
const packages = new Map();
function locate(name, base) {
  for (let directory = base;; directory = dirname(directory)) {
    const file = join(directory, 'node_modules', name, 'package.json');
    if (existsSync(file)) return file;
    if (dirname(directory) === directory) throw new Error(`Cannot resolve production dependency ${name} from ${base}`);
  }
}
async function visit(name, base) {
  const file = locate(name, base);
  if (packages.has(file)) return;
  const pkg = JSON.parse(await readFile(file, 'utf8'));
  const folder = dirname(file);
  const licenseFiles = (await readdir(folder)).filter((name) => /^(?:licen[cs]e|copying|notice)(?:\..*)?$/i.test(name)).sort();
  if (!licenseFiles.length) throw new Error(`Missing license text for ${pkg.name}@${pkg.version}`);
  const texts = await Promise.all(licenseFiles.map(async (name) => `### ${name}\n\n${await readFile(join(folder, name), 'utf8')}`));
  packages.set(file, { name: pkg.name, version: pkg.version, license: pkg.license, texts });
  for (const child of Object.keys(pkg.dependencies ?? {})) await visit(child, folder);
}
for (const name of Object.keys(manifest.dependencies)) await visit(name, root);
const sections = [...packages.values()].sort((a, b) => a.name.localeCompare(b.name)).map((pkg) =>
  `## ${pkg.name} ${pkg.version}\n\nLicense: ${pkg.license ?? 'See license text below.'}\n\n${pkg.texts.join('\n\n')}`);
const clangLicense = await readFile('dist/parser/LIBCLANG-LICENSE.TXT', 'utf8');
await writeFile('THIRD_PARTY_NOTICES.md', '# Third-party notices\n\nThis distribution includes code from the following packages and their production dependency trees. Each retains its own license.\n\n'
  + sections.join('\n\n---\n\n') + '\n\n---\n\n## libclang 18.1.1\n\nLicense: Apache-2.0 WITH LLVM-exception\n\n' + clangLicense + '\n');
console.log(`Prepared third-party notices for ${packages.size} JavaScript packages and libclang.`);
