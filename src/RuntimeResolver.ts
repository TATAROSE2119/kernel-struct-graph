import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

export interface RuntimeSettings { root: string; extensionPath: string; pythonPath?: string; clangPath?: string; libclangPath?: string }
export interface ParserRuntime { python: string; clang: string; library?: string; script: string }

export function macToolCandidates(tool: 'python3' | 'clang', arch: string): string[] {
  const prefixes = arch === 'arm64' ? ['/opt/homebrew', '/usr/local'] : ['/usr/local', '/opt/homebrew'];
  return tool === 'python3' ? [...prefixes.map((prefix) => `${prefix}/bin/python3`), '/usr/bin/python3']
    : [...prefixes.flatMap((prefix) => [`${prefix}/opt/llvm@18/bin/clang`, `${prefix}/opt/llvm/bin/clang`]), '/usr/bin/clang'];
}

export async function resolveRuntime(settings: RuntimeSettings, platform = process.platform, arch = process.arch,
  exists: (path: string) => Promise<boolean> = async (path) => { try { await access(path); return true; } catch { return false; } }): Promise<ParserRuntime> {
  const expand = (value: string) => {
    const expanded = value.trim().replaceAll('${workspaceFolder}', settings.root).replace(/^~(?=[/\\])/, homedir());
    return !isAbsolute(expanded) && /[/\\]/.test(expanded) ? resolve(settings.root, expanded) : expanded;
  };
  const first = async (candidates: string[], fallback: string) => {
    for (const path of candidates) if (await exists(path)) return path;
    return fallback;
  };
  const python = settings.pythonPath?.trim() ? expand(settings.pythonPath) : await first([
    ...[...new Set([settings.root, settings.extensionPath])].map((base) => join(base, '.venv', platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')),
    ...(platform === 'darwin' ? macToolCandidates('python3', arch) : []),
  ], platform === 'win32' ? 'python' : 'python3');
  // An untouched default "clang" may not include Homebrew in a GUI app's PATH.
  const clang = settings.clangPath?.trim() && settings.clangPath.trim() !== 'clang' ? expand(settings.clangPath)
    : platform === 'darwin' ? await first(macToolCandidates('clang', arch), 'clang') : 'clang';
  const bundled = join(settings.extensionPath, 'dist/parser/clang_parser.py');
  return { python, clang, library: settings.libclangPath?.trim() ? expand(settings.libclangPath) : undefined,
    script: await exists(bundled) ? bundled : join(settings.extensionPath, 'parser/clang_parser.py') };
}
