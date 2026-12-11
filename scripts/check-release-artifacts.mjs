import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { runtimePlatforms } from './platforms.mjs';

const manifest = JSON.parse(await readFile('package.json', 'utf8'));
for (const target of Object.keys(runtimePlatforms.targets)) {
  const stem = `artifacts/${manifest.name}-${manifest.version}-${target}`;
  const proof = JSON.parse(await readFile(`${stem}.verification.json`, 'utf8'));
  if (proof.target !== target || proof.archiveCheck !== 'passed' || proof.nativeSmoke !== 'passed' || proof.host !== target) {
    throw new Error(`Missing native packaged-parser evidence for ${target}`);
  }
  const host = JSON.parse(await readFile(`artifacts/extension-host-${target}.verification.json`, 'utf8'));
  if (host.status !== 'passed' || host.target !== target || host.version !== manifest.version) throw new Error(`Missing real VS Code Extension Host evidence for ${target}`);
  // Inspect each archive's real identity instead of relying on its filename.
  execFileSync('python3', ['-c', [
    'import json,sys,zipfile,xml.etree.ElementTree as E',
    'z=zipfile.ZipFile(sys.argv[1]); p=json.loads(z.read("extension/package.json")); preview=json.loads(sys.argv[4])',
    'assert p["publisher"]==sys.argv[2] and p["version"]==sys.argv[3] and p["preview"] is preview, "Unexpected package identity or release channel"',
    'license_path=next(n for n in z.namelist() if n.lower() in ("extension/license","extension/license.txt"))',
    'assert z.read(license_path) and z.read("extension/THIRD_PARTY_NOTICES.md")',
    'm=E.fromstring(z.read("extension.vsixmanifest"))',
    'markers=[n.attrib.get("Value") for n in m.iter() if n.attrib.get("Id")=="Microsoft.VisualStudio.Code.PreRelease"]',
    'assert markers==(["true"] if preview else []), "Unexpected VSIX prerelease marker"',
  ].join('\n'), `${stem}.vsix`, manifest.publisher, manifest.version, JSON.stringify(manifest.preview)], { stdio: 'inherit' });
  console.log(`PASS ${target}: identity, release channel, licenses and native worker`);
}
