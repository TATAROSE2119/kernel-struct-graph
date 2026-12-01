import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { describe, expect, it } from 'vitest';

const manifest = JSON.parse(readFileSync('package.json', 'utf8'));

describe('source context menus', () => {
  // Evaluate the actual contributed regex. Visibility must depend on the file
  // extension, independent of the local/remote UI scheme or workspace trust.
  for (const menu of ['editor/context', 'explorer/context']) {
    it.each([
      ['file:///src/driver.c', true],
      ['file:///src/driver.h', true],
      ['vscode-remote://wsl+Ubuntu/home/me/linux/include/linux/device/driver.h', true],
      ['vscode-remote://ssh-remote+kernel/home/me/linux/drivers/pci/pci-driver.c', true],
      ['vscode-remote://wsl+Ubuntu/home/me/linux/driver.H', true],
      ['vscode-remote://wsl+Ubuntu/home/me/linux/Makefile', false],
      ['file:///src/parser.py', false],
    ])(`${menu} visibility for %s`, (uri, visible) => {
      const contribution = manifest.contributes.menus[menu][0];
      const match = /^resourceExtname =~ \/(.*)\/([imsu]*)$/.exec(contribution.when);
      expect(match, 'C/H entries must remain visible in remote and restricted workspaces').not.toBeNull();
      const condition = new RegExp(match![1]!, match![2]);
      expect(condition.test(extname(new URL(uri).pathname))).toBe(visible);
      expect(manifest.contributes.commands.some((command: { command: string }) => command.command === contribution.command)).toBe(true);
    });
  }
});
