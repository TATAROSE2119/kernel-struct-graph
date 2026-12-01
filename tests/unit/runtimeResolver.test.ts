import { describe, expect, it } from 'vitest';
import { resolveRuntime, macToolCandidates } from '../../src/RuntimeResolver';

const settings = { root: '/work/kernel', extensionPath: '/extensions/struct' };
const exists = (paths: string[]) => async (path: string) => paths.includes(path);
describe('host runtime resolution', () => {
  it.each(['x64', 'arm64'] as const)('finds native Homebrew tools on macOS %s without a shell PATH', async (arch) => {
    const prefix = arch === 'arm64' ? '/opt/homebrew' : '/usr/local';
    const python = `${prefix}/bin/python3`, clang = `${prefix}/opt/llvm@18/bin/clang`;
    const result = await resolveRuntime(settings, 'darwin', arch, exists([python, clang]));
    expect(result.python).toBe(python); expect(result.clang).toBe(clang);
    expect(macToolCandidates('clang', arch)[0]).toBe(clang);
  });
  it('honors configured paths, spaces, workspace substitutions and a local virtual environment', async () => {
    const config = { ...settings, pythonPath: '${workspaceFolder}/tools with spaces/python3', clangPath: './clang/bin/clang', libclangPath: './lib/libclang.dylib' };
    const result = await resolveRuntime(config, 'darwin', 'arm64', exists([]));
    expect(result.python).toBe('/work/kernel/tools with spaces/python3');
    expect(result.clang).toBe('/work/kernel/clang/bin/clang');
    expect(result.library).toBe('/work/kernel/lib/libclang.dylib');
    const local = await resolveRuntime(settings, 'darwin', 'arm64', exists(['/work/kernel/.venv/bin/python', '/opt/homebrew/bin/python3']));
    expect(local.python).toBe('/work/kernel/.venv/bin/python');
  });
  it('uses the extension host Linux environment and the packaged parser for WSL or native Linux', async () => {
    const script = '/extensions/struct/dist/parser/clang_parser.py';
    const result = await resolveRuntime(settings, 'linux', 'x64', exists([script]));
    expect(result).toEqual({ python: 'python3', clang: 'clang', library: undefined, script });
  });
});
