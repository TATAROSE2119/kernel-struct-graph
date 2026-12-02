"""Host runtime validation and macOS SDK discovery, separate from C targets."""
import json
from pathlib import Path
import platform
import subprocess
import sys
import tempfile


def machine_arch(machine):
    return {'x86_64': 'x64', 'amd64': 'x64', 'aarch64': 'arm64', 'arm64': 'arm64'}.get(machine.lower(), machine.lower())


def check_packaged_runtime(library=None, folder=None):
    if sys.version_info < (3, 9):
        raise RuntimeError('The parser requires Python 3.9 or newer. Configure kernelStructGraph.pythonPath.')
    metadata_file = Path(folder or Path(__file__).parent) / 'runtime.json'
    if not metadata_file.is_file(): return None  # Source checkout uses its Python environment.
    metadata = json.loads(metadata_file.read_text())
    actual = f'{sys.platform}-{machine_arch(platform.machine())}'
    expected = metadata.get('target', f'{metadata["platform"]}-{metadata["architecture"]}')
    if not library and actual != expected:
        raise RuntimeError(f'Python is running on {actual}, but the packaged native library targets {expected}. Install the VSIX for the extension host and use Python with the same architecture. On Apple Silicon, check whether Python is running through Rosetta.')
    return metadata


def target_argument(arguments):
    target = None
    for index, arg in enumerate(arguments):
        if arg in ('--target', '-target') and index + 1 < len(arguments): target = arguments[index + 1]
        elif arg.startswith(('--target=', '-target=')): target = arg.split('=', 1)[1]
    return target


def sdk_arguments(arguments):
    if sys.platform != 'darwin' or '-nostdinc' in arguments: return []
    target = target_argument(arguments)
    if target and not any(name in target for name in ('darwin', 'apple', 'macos')): return []
    if any(arg in ('-isysroot', '--sysroot') or arg.startswith(('-isysroot', '--sysroot=')) for arg in arguments): return []
    try:
        sdk = subprocess.check_output(['/usr/bin/xcrun', '--show-sdk-path'], text=True, stderr=subprocess.PIPE, timeout=5).strip()
    except (OSError, subprocess.SubprocessError):
        return []  # Clang's diagnostics explain missing SDK headers when needed.
    return ['-isysroot', sdk] if sdk and Path(sdk).is_dir() else []


def runtime_info(params, session):
    from clang_parser import analyze
    from clang import cindex
    with tempfile.TemporaryDirectory(prefix='ksg-environment-') as directory:
        file = Path(directory) / 'probe.c'
        source = '#include <stddef.h>\nstruct ksg_environment_probe { char value; void *pointer; size_t size; };'
        file.write_text(source)
        result = analyze({'filePath': str(file), 'content': source, 'arguments': ['-x', 'c', '-std=gnu11'],
                          'clangPath': params.get('clangPath', 'clang'), 'libclangPath': params.get('libclangPath')}, session)
    record = next(record for record in result['dataset']['structs'] if record['name'] == 'ksg_environment_probe')
    return {'ok': True, 'python': {'executable': sys.executable, 'version': platform.python_version(), 'platform': sys.platform, 'architecture': machine_arch(platform.machine())},
            'bundledRuntime': check_packaged_runtime(params.get('libclangPath')), 'loadedLibrary': cindex.conf.get_filename(),
            'clangVersion': result['dataset']['parserVersion'], 'effectiveArguments': result['dataset']['compileArgs'],
            'probe': {'architecture': result['dataset']['architecture'], 'sizeBits': record['sizeBits'], 'alignBits': record['alignBits']}}
