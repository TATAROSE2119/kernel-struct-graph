import policy from '../parser/compiler_arguments.json';
import { ClangParseError } from './ClangParser';

const valued = new Set([...policy.valueArguments, '-o', '-MF', '-MT', '-MQ', '-MJ',
  '-serialize-diagnostics', '--serialize-diagnostics', '-Xassembler', '-Xlinker', '-mllvm']);

export function canFilterArgument(arg: string): boolean {
  // Only exact, self-contained options. Separate operands need an explicit
  // translation rule; removing them blindly can change the meaning of tokens.
  return /^--?[A-Za-z][^\s*?'"\x00]*$/.test(arg) && !valued.has(arg)
    && !/^-f(?:pass-)?plugin(?:[=-]|$)/.test(arg)
    && !['-load', '-plugin', '-add-plugin'].includes(arg);
}

export function filterUserArguments(args: string[], filters: string[]): { arguments: string[]; removed: string[] } {
  for (const arg of filters) if (!canFilterArgument(arg)) {
    throw new Error(`Cannot filter ${arg}: removeArgs accepts exact standalone options or --option=value forms, without wildcards. Compiler plugins and options with separate values require an explicit parsing context.`);
  }
  const wanted = new Set(filters), kept: string[] = [], removed: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (valued.has(arg)) {
      kept.push(arg);
      if (i + 1 < args.length) kept.push(args[++i]!);
    } else if (wanted.has(arg)) removed.push(arg);
    else kept.push(arg);
  }
  return { arguments: kept, removed };
}

export function unknownArgument(error: unknown, args: string[]): string | undefined {
  if (!(error instanceof ClangParseError)) return;
  for (const diagnostic of error.diagnostics) {
    if (diagnostic.source || !['error', 'fatal'].includes(diagnostic.severity)) continue;
    const arg = /^unknown argument:? ['"]([^'"]+)['"]/.exec(diagnostic.message)?.[1];
    if (arg && canFilterArgument(arg) && filterUserArguments(args, [arg]).removed.length) return arg;
  }
}
