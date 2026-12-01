import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile, realpath, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HeaderContextIndex, kbuildIncludes } from '../../src/HeaderContexts';
import type { CompileDatabase } from '../../src/CompilationDatabase';

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'struct-header-context-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function dependencies(...paths: string[]) {
  return `savedcmd_a.o := gcc -include include/fake.h -c a.c\n\nsource_a.o := a.c\n\ndeps_a.o := \\\n${paths.map((path) => `  ${path} \\`).join('\n')}\n\nother := include/not-a-dependency.h\n`;
}

describe('Kbuild header contexts', () => {
  it('reads later dependency lines, rather than stopping at the first newline', () => {
    const content = dependencies('$(wildcard include/config/PCI)', 'include/linux/types.h', 'include/linux/pci.h');
    expect(kbuildIncludes(content, root, join(root, 'include/linux/pci.h'))).toBe(true);
    expect(kbuildIncludes(content, root, join(root, 'include/fake.h'))).toBe(false);
    expect(kbuildIncludes(content, root, join(root, 'include/not-a-dependency.h'))).toBe(false);
  });

  it('handles CRLF and escaped spaces without evaluating make expressions', () => {
    const content = dependencies('include/space\\ header.h', '$(wildcard include/config/SYMBOL)').replaceAll('\n', '\r\n');
    expect(kbuildIncludes(content, root, join(root, 'include/space header.h'))).toBe(true);
    expect(kbuildIncludes(content, root, join(root, 'include/config/SYMBOL'))).toBe(false);
  });

  it('filters unrelated translation units using their object dependency files', async () => {
    await mkdir(join(root, 'include'));
    await writeFile(join(root, 'include/model.h'), 'struct model { int value; };');
    await writeFile(join(root, '.a.o.cmd'), dependencies('include/model.h'));
    await writeFile(join(root, '.b.o.cmd'), dependencies('include/other.h'));
    const db: CompileDatabase = { path: join(root, 'compile_commands.json'), fingerprint: 'one', entries: ['a', 'b'].map((name, index) => ({
      index, directory: root, file: join(root, `${name}.c`), arguments: ['gcc', '-c', `${name}.c`, '-o', `${name}.o`],
    })) };
    const result = await new HeaderContextIndex().find(db, join(root, 'include/model.h'));
    expect(result.evidence).toBe('kbuild');
    expect(result.entries.map((entry) => entry.file)).toEqual([join(root, 'a.c')]);
  });

  it('keeps all C choices available when no dependency evidence exists', async () => {
    const db: CompileDatabase = { path: join(root, 'compile_commands.json'), fingerprint: 'one', entries: [{
      index: 0, directory: root, file: join(root, 'source.c'), arguments: ['clang', 'source.c'],
    }] };
    const result = await new HeaderContextIndex().find(db, join(root, 'header.h'));
    expect(result.evidence).toBe('database');
    expect(result.entries).toHaveLength(1);
  });

  it('matches relative and absolute Kbuild paths through a symlinked workspace directory', async () => {
    const real = await realpath(root);
    const header = join(real, 'header.h'); await writeFile(header, 'struct item { int value; };');
    const alias = join(root, 'linked'); await symlink(real, alias, 'dir');
    const db: CompileDatabase = { path: join(alias, 'compile_commands.json'), fingerprint: 'alias', entries: ['a', 'b', 'c'].map((name, index) => ({
      index, directory: alias, file: join(alias, `${name}.c`), arguments: ['gcc', '-c', `${name}.c`, '-o', `${name}.o`],
    })) };
    await writeFile(join(real, '.a.o.cmd'), dependencies('header.h'));
    await writeFile(join(real, '.b.o.cmd'), dependencies(join(alias, 'header.h')));
    await writeFile(join(real, '.c.o.cmd'), dependencies('other.h'));
    const found = await new HeaderContextIndex().find(db, header);
    expect(found.evidence).toBe('kbuild');
    expect(found.entries.map((entry) => entry.index)).toEqual([0, 1]);
  });

  it('invalidates cached header choices when Kbuild dependency files change or appear', async () => {
    const header = join(root, 'header.h');
    const db: CompileDatabase = { path: join(root, 'compile_commands.json'), fingerprint: 'same', entries: ['a', 'b'].map((name, index) => ({
      index, directory: root, file: join(root, `${name}.c`), arguments: ['gcc', '-c', `${name}.c`, '-o', `${name}.o`],
    })) };
    await writeFile(join(root, '.a.o.cmd'), dependencies('header.h'));
    const index = new HeaderContextIndex();
    expect((await index.find(db, header)).entries.map((entry) => entry.index)).toEqual([0]);
    await writeFile(join(root, '.a.o.cmd'), dependencies('other.h'));
    await writeFile(join(root, '.b.o.cmd'), dependencies('header.h'));
    expect((await index.find(db, header)).entries.map((entry) => entry.index)).toEqual([1]);
  });
});
