"""Bounded, dependency-aware libclang translation-unit cache for one worker."""
from collections import OrderedDict
import hashlib
import json
import os
from pathlib import Path
import re


# The database reader and worker share reviewed rules. Never discard arbitrary
# unknown options: they may affect preprocessing, the target ABI or layout.
ARGUMENT_POLICY = json.loads(Path(__file__).with_name('compiler_arguments.json').read_text())
CODEGEN_COMPILER_ARGUMENTS = frozenset(ARGUMENT_POLICY['codegenOnly'])
OPTIONAL_COMPILER_ARGUMENTS = frozenset(ARGUMENT_POLICY['probeWhenOptional'])
VALUE_ARGUMENTS = frozenset(ARGUMENT_POLICY['valueArguments'])
PROBE_VALUE_ARGUMENTS = frozenset(['-target', '--target', '-arch', '-isysroot', '--sysroot', '-resource-dir', '-x', '-std'])


def argument_probe_context(arguments):
    """Keep target/language settings without parsing project headers twice."""
    context = []
    tokens = iter(arguments)
    for arg in tokens:
        if arg in VALUE_ARGUMENTS:
            value = next(tokens, None)
            if arg in PROBE_VALUE_ARGUMENTS:
                context.append(arg)
                if value is not None:
                    context.append(value)
        elif arg.startswith(('-m', '--target=', '-target=', '-resource-dir=', '--sysroot=', '-isysroot=', '-std=')):
            context.append(arg)
    return tuple(context)


def stamp(path):
    try:
        info = os.stat(path)
        return [str(info.st_mtime_ns), str(info.st_size)]
    except OSError:
        return None


def dependency_paths(tu, arguments, unsaved):
    files = {os.path.realpath(tu.spelling)} | {os.path.realpath(item.include.name) for item in tu.get_includes()}
    paths = set(files - set(unsaved))
    paths.update(str(Path(file).parent) for file in files)
    for index, arg in enumerate(arguments):
        if arg in ('-I', '-isystem', '-iquote', '-idirafter') and index + 1 < len(arguments):
            paths.add(os.path.abspath(arguments[index + 1]))
        elif arg.startswith('-I') and len(arg) > 2:
            paths.add(os.path.abspath(arg[2:]))
    return {path: stamp(path) for path in sorted(paths)}


class AnalysisSession:
    def __init__(self, limit=3):
        self.limit = limit
        self.units = OrderedDict()
        self.index = None
        self.library = None
        self.parse_count = 0
        self.cache_hits = 0
        self.catalog_hits = 0
        self.argument_support = {}

    def configure(self, c, library=None):
        if self.index is not None:
            if library != self.library:
                raise RuntimeError('The libclang configuration has changed. Restart the parser service.')
            return
        from runtime_support import check_packaged_runtime
        check_packaged_runtime(library)
        if library:
            c.Config.set_library_file(library)
        self.index = c.Index.create()
        self.library = library

    def compatible_arguments(self, arguments):
        # Consume option operands before classifying tokens: a macro/include
        # value that happens to look like a compiler option must stay intact.
        removable = set()
        tokens = iter(enumerate(arguments))
        for index, arg in tokens:
            if arg in VALUE_ARGUMENTS:
                next(tokens, None)
            elif arg in CODEGEN_COMPILER_ARGUMENTS or arg in OPTIONAL_COMPILER_ARGUMENTS:
                removable.add(index)
        context = argument_probe_context([arg for index, arg in enumerate(arguments)
                                          if index not in removable or arg not in CODEGEN_COMPILER_ARGUMENTS])
        pending = list(dict.fromkeys(arg for index, arg in enumerate(arguments)
            if index in removable and arg in OPTIONAL_COMPILER_ARGUMENTS and (context, arg) not in self.argument_support))
        if pending:
            # Probe the loaded library, not the driver used to find builtin
            # headers. They can be different versions, especially on macOS.
            file = os.path.join(os.getcwd(), '__ksg_argument_probe__.c')
            probe = self.index.parse(file, args=['-x', 'c', '-fsyntax-only', *context, *pending],
                                     unsaved_files=[(file, '')])
            unsupported = set()
            for diagnostic in probe.diagnostics:
                match = re.match(r"(?:unknown argument:|unknown warning option) '([^']+)'", diagnostic.spelling)
                if match and not diagnostic.location.file:
                    unsupported.add(match.group(1))
            self.argument_support.update(((context, arg), arg not in unsupported) for arg in pending)
        removed_indices = {index for index in removable if arguments[index] in CODEGEN_COMPILER_ARGUMENTS
                           or self.argument_support.get((context, arguments[index])) is False}
        removed = [arg for index, arg in enumerate(arguments) if index in removed_indices]
        return [arg for index, arg in enumerate(arguments) if index not in removed_indices], removed

    def translation_unit(self, file, arguments, unsaved, options=0):
        key = hashlib.sha256(json.dumps([os.getcwd(), file, arguments, options,
            sorted((name, hashlib.sha256(content.encode()).hexdigest()) for name, content in unsaved.items())], sort_keys=True).encode()).hexdigest()
        cached = self.units.get(key)
        if cached and all(stamp(path) == value for path, value in cached['dependencies'].items()):
            self.cache_hits += 1
            self.units.move_to_end(key)
            return cached
        tu = self.index.parse(file, args=arguments, unsaved_files=list(unsaved.items()), options=options)
        self.parse_count += 1
        entry = {'tu': tu, 'dependencies': dependency_paths(tu, arguments, unsaved), 'catalog': None}
        self.units[key] = entry
        self.units.move_to_end(key)
        while len(self.units) > self.limit:
            self.units.popitem(last=False)
        return entry

    def invalidate(self):
        self.units.clear()

    def statistics(self):
        return {'servicePid': os.getpid(), 'parseCount': self.parse_count,
                'tuCacheHits': self.cache_hits, 'catalogCacheHits': self.catalog_hits,
                'cachedTranslationUnits': len(self.units)}
