import { describe, expect, it } from 'vitest';
import { filterUserArguments, unknownArgument } from '../../src/UserArgumentFilters';
import { ClangParseError } from '../../src/ClangParser';

describe('user compiler argument filters', () => {
  it('matches exact flags and preserves option operands and other flags', () => {
    const args = ['-ffixed-r8', '-D', '-ffixed-r8', '-include', '-ffixed-r8', '-o', '-ffixed-r8', '-ffixed-r9', '-mabi=aapcs-linux', '-ffixed-r8'];
    expect(filterUserArguments(args, ['-ffixed-r8'])).toEqual({
      arguments: ['-D', '-ffixed-r8', '-include', '-ffixed-r8', '-o', '-ffixed-r8', '-ffixed-r9', '-mabi=aapcs-linux'], removed: ['-ffixed-r8', '-ffixed-r8'],
    });
  });

  it('rejects wildcard filters, separate operands and plugin bypasses', () => {
    for (const arg of ['-f*', '-I', '-D', '-Xclang', '-target', '-fplugin=randstruct.so', '-fpass-plugin=plugin.so', '-load', 'file.c', '-foo bar']) {
      expect(() => filterUserArguments([], [arg])).toThrow('Cannot filter');
    }
  });

  it('offers only actual standalone unknown options from compiler diagnostics', () => {
    const error = (message: string, source?: any) => new ClangParseError(message, [{ severity: 'error', message, source }]);
    const message = "unknown argument '-ffixed-r8'; did you mean '-ffixed-r9'?";
    expect(unknownArgument(error(message), ['-ffixed-r8'])).toBe('-ffixed-r8');
    expect(unknownArgument(error(message), ['-D', '-ffixed-r8'])).toBeUndefined();
    expect(unknownArgument(error(message), ['-ffixed-r9'])).toBeUndefined();
    expect(unknownArgument(error(message, { file: 'source.c', line: 1 }), ['-ffixed-r8'])).toBeUndefined();
    expect(unknownArgument(new Error(message), ['-ffixed-r8'])).toBeUndefined();
    expect(unknownArgument(error('expected expression'), ['-ffixed-r8'])).toBeUndefined();
    expect(unknownArgument(error("unknown argument: '-fplugin=plugin.so'"), ['-fplugin=plugin.so'])).toBeUndefined();
  });
});
