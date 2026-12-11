import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const manifest = JSON.parse(await readFile('package.json', 'utf8'));
const checks = [];
const check = (name, passed, detail) => checks.push({ name, passed: Boolean(passed), detail });
check('publisher', manifest.publisher && !/^(local-dev|your[-_]?publisher|publisher)$/i.test(manifest.publisher), 'Use the Marketplace publisher created under your Microsoft account.');
check('license', manifest.license === 'MIT' && existsSync('LICENSE'), 'The project owner selected MIT.');
const repository = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url;
check('repository', /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(?:\.git)?$/.test(repository ?? ''), 'Configure the actual project GitHub repository.');
check('version', /^\d+\.\d+\.\d+$/.test(manifest.version), manifest.version);
check('release-channel', typeof manifest.preview === 'boolean', 'Set preview to true for a prerelease or false for a stable release.');
check('release-notes', existsSync(`docs/releases/${manifest.version}.md`), 'Release notes must match the packaged version.');
for (const file of ['README.md', 'README.zh-CN.md', 'CHANGELOG.md', 'THIRD_PARTY_NOTICES.md', 'media/icon.png', 'media/struct-map-preview.png', '.github/workflows/publish.yml']) {
  check(file, existsSync(file), 'Required release material.');
}
if (existsSync('media/icon.png')) {
  const png = await readFile('media/icon.png');
  check('icon-format', png.length > 24 && png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && png.readUInt32BE(16) >= 128 && png.readUInt32BE(20) >= 128, 'Marketplace icon must be PNG and at least 128 × 128.');
}
const readme = await readFile('README.md', 'utf8');
check('portable-readme', !/\/home\/tatarose|local-dev|UNLICENSED/.test(readme), 'Public instructions must not contain development placeholders or machine paths.');
const chineseReadme = await readFile('README.zh-CN.md', 'utf8');
check('readme-language-links', readme.includes('](README.zh-CN.md)') && chineseReadme.includes('](README.md)'), 'English and Chinese READMEs must link to each other.');
check('portable-chinese-readme', !/\/home\/tatarose|local-dev|UNLICENSED/.test(chineseReadme), 'Chinese installation instructions must also be portable.');
check('changelog-version', (await readFile('CHANGELOG.md', 'utf8')).includes(`## ${manifest.version}`), 'Changelog matches the packaged version.');
await mkdir('artifacts', { recursive: true });
const report = { version: manifest.version, publisher: manifest.publisher, repository, ready: checks.every((entry) => entry.passed), checks };
await writeFile('artifacts/release-readiness.json', JSON.stringify(report, null, 2) + '\n');
for (const entry of checks) console.log(`${entry.passed ? 'PASS' : 'PENDING'} ${entry.name}${entry.passed ? '' : `: ${entry.detail}`}`);
if (!report.ready) process.exitCode = 1;
