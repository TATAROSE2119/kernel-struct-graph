"""Stage pinned native libclang wheels without executing foreign-platform code."""
import argparse
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import platform
import shutil
import struct
import sys
import tempfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def binary_target(data):
    if len(data) < 20: return None
    if data[:4] == b'\x7fELF':
        endian = '<' if data[5] == 1 else '>'
        machine = struct.unpack_from(endian + 'H', data, 18)[0]
        return {62: 'linux-x64', 183: 'linux-arm64'}.get(machine) if data[4] == 2 else None
    if data[:4] in (b'\xcf\xfa\xed\xfe', b'\xfe\xed\xfa\xcf'):
        endian = '<' if data[:4] == b'\xcf\xfa\xed\xfe' else '>'
        machine = struct.unpack_from(endian + 'I', data, 4)[0]
        return {0x01000007: 'darwin-x64', 0x0100000c: 'darwin-arm64'}.get(machine)
    return None


def host_target():
    arch = {'x86_64': 'x64', 'amd64': 'x64', 'aarch64': 'arm64', 'arm64': 'arm64'}.get(platform.machine().lower(), platform.machine())
    return f'{sys.platform}-{arch}'


def prepare(target, destination):
    config = json.loads((ROOT / 'scripts/runtime-platforms.json').read_text())
    if target not in config['targets']:
        raise RuntimeError(f'不支持的打包目标：{target}')
    spec = config['targets'][target]
    cache = ROOT / '.runtime-cache'
    cache.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='ksg-runtime-') as temp:
        temp = Path(temp)
        source = None
        license_file = None
        origin = 'wheel'
        if target == host_target() and os.environ.get('KSG_RUNTIME_SOURCE') != 'wheel':
            try:
                dist = importlib.metadata.distribution('libclang')
                candidate = Path(dist.locate_file('clang'))
                if dist.version == config['libclang'] and (candidate / 'native' / spec['library']).is_file():
                    source = candidate
                    license_file = next((Path(dist.locate_file(file)) for file in dist.files if file.name.upper() in ('LICENSE.TXT', 'LICENSE')), None)
                    origin = 'installed'
            except importlib.metadata.PackageNotFoundError:
                pass
        if source is None:
            wheel = cache / spec['wheel']
            if not wheel.is_file() or hashlib.sha256(wheel.read_bytes()).hexdigest() != spec['sha256']:
                print(f'Downloading pinned {target} runtime: {spec["wheel"]}', flush=True)
                with urllib.request.urlopen(spec['url'], timeout=120) as response:
                    data = response.read()
                if hashlib.sha256(data).hexdigest() != spec['sha256']:
                    raise RuntimeError('libclang wheel SHA256 不匹配，未写入安装包。')
                wheel.write_bytes(data)
            with zipfile.ZipFile(wheel) as archive:
                # Extract only the package and license, never wheel scripts.
                for item in archive.infolist():
                    path = Path(item.filename)
                    if path.is_absolute() or '..' in path.parts:
                        raise RuntimeError('wheel 包含不安全路径。')
                    if len(path.parts) > 2 and path.parts[0].endswith('.data') and path.parts[1] in ('platlib', 'purelib'):
                        path = Path(*path.parts[2:])
                    if item.is_dir(): continue
                    if path.parts[0] == 'clang' or path.name.upper() in ('LICENSE.TXT', 'LICENSE'):
                        output = temp / path
                        output.parent.mkdir(parents=True, exist_ok=True)
                        output.write_bytes(archive.read(item))
                        if path.name.upper() in ('LICENSE.TXT', 'LICENSE'): license_file = output
            source = temp / 'clang'
        library = source / 'native' / spec['library']
        data = library.read_bytes()
        actual = binary_target(data)
        if actual != target:
            raise RuntimeError(f'原生库与打包目标不一致：请求 {target}，实际 {actual}。请检查 Python/虚拟环境架构。')
        if not license_file or not license_file.is_file():
            raise RuntimeError('缺少 libclang 许可证，停止打包。')
        stage = temp / 'staged'
        shutil.copytree(ROOT / 'parser', stage, ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
        shutil.copytree(source, stage / 'clang', ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
        shutil.copy2(license_file, stage / 'LIBCLANG-LICENSE.TXT')
        (stage / 'runtime.json').write_text(json.dumps({
            'schema': 1, 'libclang': config['libclang'], 'platform': spec['platform'], 'architecture': spec['architecture'],
            'target': target, 'library': spec['library'], 'librarySha256': hashlib.sha256(data).hexdigest(),
            'source': origin, 'wheel': spec['wheel'], 'wheelSha256': spec['sha256'] if origin == 'wheel' else None,
        }, indent=2) + '\n')
        destination = Path(destination)
        destination.parent.mkdir(parents=True, exist_ok=True)
        if destination.exists(): shutil.rmtree(destination)
        shutil.copytree(stage, destination)
        print(f'Prepared {target}: {spec["library"]} ({origin})', flush=True)


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('--target', required=True)
    cli.add_argument('--destination', default=str(ROOT / 'dist/parser'))
    args = cli.parse_args()
    prepare(args.target, args.destination)
