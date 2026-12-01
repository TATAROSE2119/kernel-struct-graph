// Run only in the publisher's Trusted Publishing workflow. Never persist credentials.
const fs = require('node:fs');
const path = require('node:path');

async function main() {
  if (!process.env.GITHUB_ACTIONS || !process.env.RUNNER_TEMP) {
    throw new Error('Run the status operation of publish.yml in GitHub Actions.');
  }
  const clientRoot = path.join(process.env.RUNNER_TEMP, 'marketplace-tools', 'node_modules', '@vscode', 'vsce', 'out');
  const { getPAT } = require(path.join(clientRoot, 'publish.js'));
  const { getGalleryAPI } = require(path.join(clientRoot, 'util.js'));
  const manifest = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  let credential;
  try {
    credential = await getPAT(manifest.publisher, { oidc: true });
    console.log(`::add-mask::${credential}`);
    const api = await getGalleryAPI(credential);
    const extension = await api.getExtension(null, manifest.publisher, manifest.name, undefined, 17);
    const report = {
      checkedAt: new Date().toISOString(),
      publisher: manifest.publisher,
      extension: manifest.name,
      versions: (extension.versions || []).map(version => ({
        version: version.version,
        targetPlatform: version.targetPlatform || 'universal',
        flags: version.flags,
        validationResultMessage: version.validationResultMessage || null,
        lastUpdated: version.lastUpdated,
      })),
    };
    fs.mkdirSync('artifacts', { recursive: true });
    const output = JSON.stringify(report, null, 2);
    fs.writeFileSync('artifacts/marketplace-status.json', output + '\n');
    console.log(output);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(credential ? message.split(credential).join('[REDACTED]') : message);
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
