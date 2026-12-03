import { downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath, runTests } from '@vscode/test-electron';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const manifest = JSON.parse(await readFile('package.json', 'utf8'));
const target = `${process.platform}-${process.arch}`;
const folder = await mkdtemp(join(tmpdir(), 'ksg-editor-test-'));
try {
  const extensions = join(folder, 'extensions'), userData = join(folder, 'user-data');
  const harness = join(folder, 'harness'), workspace = join(folder, 'workspace');
  await mkdir(harness); await mkdir(join(workspace, '.vscode'), { recursive: true });
  await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'kernel-struct-host-tests', publisher: 'local-tests', version: '0.0.1', engines: { vscode: '^1.106.0' } }));
  await writeFile(join(workspace, '.vscode/settings.json'), JSON.stringify(process.env.KSG_CLANG ? { 'kernelStructGraph.clangPath': process.env.KSG_CLANG } : {}));
  const sample = join(workspace, 'sample.c');
  await writeFile(sample, 'struct sample_model { char tag; void *pointer; };');
  const report = resolve(`artifacts/extension-host-${target}.verification.json`);
  const runner = join(harness, 'test.cjs');
  await writeFile(runner, `
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const vscode = require('vscode');
exports.run = async () => {
  const extension = vscode.extensions.getExtension(${JSON.stringify(`${manifest.publisher}.${manifest.name}`)});
  assert(extension, 'Packaged extension must be installed');
  assert.equal(extension.packageJSON.version, ${JSON.stringify(manifest.version)});
  await extension.activate();
  const commands = await vscode.commands.getCommands();
  assert(commands.includes('kernelStructGraph.viewStructMap'));
  await vscode.commands.executeCommand('kernelStructGraph.openDemo');
  const source = await vscode.workspace.openTextDocument(vscode.Uri.file(${JSON.stringify(sample)}));
  const editor = await vscode.window.showTextDocument(source);
  editor.selection = new vscode.Selection(0, 10, 0, 10);
  await vscode.commands.executeCommand('kernelStructGraph.viewStructMap');
  await vscode.commands.executeCommand('kernelStructGraph.checkEnvironment');
  const result = JSON.parse(vscode.window.activeTextEditor.document.getText());
  assert.equal(result.python.platform, process.platform);
  assert.equal(result.bundledRuntime.target, ${JSON.stringify(target)});
  assert(result.probe.sizeBits > 0);
  await fs.writeFile(${JSON.stringify(report)}, JSON.stringify({ status: 'passed', target: ${JSON.stringify(target)}, version: ${JSON.stringify(manifest.version)}, vscode: vscode.version, extensionHost: result.extensionHost, probe: result.probe }, null, 2));
};
`);
  const executable = process.env.KSG_VSCODE_EXECUTABLE || await downloadAndUnzipVSCode({ version: '1.106.0' });
  const cli = resolveCliArgsFromVSCodeExecutablePath(executable, { reuseMachineInstall: true });
  await promisify(execFile)(cli[0], [...cli.slice(1), '--extensions-dir', extensions, '--user-data-dir', userData,
    '--install-extension', resolve(`artifacts/${manifest.name}-${manifest.version}-${target}.vsix`), '--force'], { timeout: 60_000 });
  await runTests({ vscodeExecutablePath: executable, extensionDevelopmentPath: harness, extensionTestsPath: runner,
    launchArgs: [workspace, '--extensions-dir', extensions, '--user-data-dir', userData, '--disable-workspace-trust',
      '--skip-welcome', '--skip-release-notes', '--disable-gpu', '--no-sandbox'] });
} finally { await rm(folder, { recursive: true, force: true }); }
