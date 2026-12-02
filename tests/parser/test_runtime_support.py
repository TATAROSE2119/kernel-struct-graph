import importlib.util
import hashlib
import io
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest
import zipfile
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'parser'))
import runtime_support
from clang_parser import analyze, ParseError
spec = importlib.util.spec_from_file_location('prepare_runtime', ROOT / 'scripts/prepare_runtime.py')
packaging = importlib.util.module_from_spec(spec); spec.loader.exec_module(packaging)


class RuntimeSupportTests(unittest.TestCase):
    def test_manual_kernel_requests_require_an_explicit_target(self):
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder, 'probe.c'); file.write_text('struct kernel_probe { void *ptr; };')
            with self.assertRaisesRegex(ParseError, 'target architecture'):
                analyze({'filePath': str(file), 'content': file.read_text(), 'arguments': ['-x', 'c', '-D__KERNEL__']})

    def test_wheel_platlib_staging_checks_hash_and_preserves_the_previous_runtime_on_failure(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); (root / 'scripts').mkdir(); (root / 'parser').mkdir(); (root / '.runtime-cache').mkdir()
            (root / 'parser/service.py').write_text('# parser')
            header = bytearray(32); header[:4] = b'\xcf\xfa\xed\xfe'; struct.pack_into('<I', header, 4, 0x0100000c)
            wheel = root / '.runtime-cache/runtime.whl'
            with zipfile.ZipFile(wheel, 'w') as archive:
                archive.writestr('libclang.data/platlib/clang/native/libclang.dylib', header)
                archive.writestr('libclang.data/platlib/clang/cindex.py', '# bindings')
                archive.writestr('libclang.dist-info/LICENSE.TXT', 'License')
            config = {'libclang': '18.1.1', 'targets': {'darwin-arm64': {'platform': 'darwin', 'architecture': 'arm64', 'library': 'libclang.dylib',
                       'wheel': wheel.name, 'sha256': hashlib.sha256(wheel.read_bytes()).hexdigest(), 'url': 'https://example.invalid/runtime.whl'}}}
            (root / 'scripts/runtime-platforms.json').write_text(json.dumps(config))
            destination = root / 'output'
            with patch.object(packaging, 'ROOT', root), patch.dict(packaging.os.environ, {'KSG_RUNTIME_SOURCE': 'wheel'}):
                packaging.prepare('darwin-arm64', destination)
                self.assertEqual((destination / 'clang/native/libclang.dylib').read_bytes(), header)
                self.assertTrue((destination / 'LIBCLANG-LICENSE.TXT').is_file())
                wheel.write_bytes(b'corrupted cache')
                with patch.object(packaging.urllib.request, 'urlopen', return_value=io.BytesIO(b'corrupted download')):
                    with self.assertRaisesRegex(RuntimeError, 'SHA256'): packaging.prepare('darwin-arm64', destination)
                self.assertEqual((destination / 'clang/native/libclang.dylib').read_bytes(), header)

    def test_binary_headers_distinguish_platform_and_architecture(self):
        for cpu, target in [(62, 'linux-x64'), (183, 'linux-arm64')]:
            header = bytearray(64); header[:6] = b'\x7fELF\x02\x01'; struct.pack_into('<H', header, 18, cpu)
            self.assertEqual(packaging.binary_target(header), target)
        for cpu, target in [(0x01000007, 'darwin-x64'), (0x0100000c, 'darwin-arm64')]:
            header = bytearray(32); header[:4] = b'\xcf\xfa\xed\xfe'; struct.pack_into('<I', header, 4, cpu)
            self.assertEqual(packaging.binary_target(header), target)
        self.assertIsNone(packaging.binary_target(b'invalid'))

    def test_package_guard_explains_mixed_python_and_native_library_architectures(self):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, 'runtime.json').write_text(json.dumps({'platform': 'darwin', 'architecture': 'arm64', 'target': 'darwin-arm64'}))
            with patch.object(runtime_support.sys, 'platform', 'darwin'), patch.object(runtime_support.platform, 'machine', return_value='arm64'):
                self.assertEqual(runtime_support.check_packaged_runtime(folder=folder)['target'], 'darwin-arm64')
            with patch.object(runtime_support.sys, 'platform', 'darwin'), patch.object(runtime_support.platform, 'machine', return_value='x86_64'):
                with self.assertRaisesRegex(RuntimeError, 'Rosetta'): runtime_support.check_packaged_runtime(folder=folder)
                self.assertIsNotNone(runtime_support.check_packaged_runtime(library='/custom/libclang.dylib', folder=folder))

    def test_sdk_discovery_only_applies_to_native_darwin_targets(self):
        with tempfile.TemporaryDirectory() as sdk:
            with patch.object(runtime_support.sys, 'platform', 'darwin'), patch.object(runtime_support.subprocess, 'check_output', return_value=sdk) as command:
                self.assertEqual(runtime_support.sdk_arguments(['-x', 'c']), ['-isysroot', sdk])
                self.assertEqual(runtime_support.sdk_arguments(['--target=x86_64-unknown-linux-gnu']), [])
                self.assertEqual(runtime_support.sdk_arguments(['-target', 'aarch64-linux-gnu']), [])
                self.assertEqual(runtime_support.sdk_arguments(['-nostdinc']), [])
                self.assertEqual(runtime_support.sdk_arguments(['-isysroot', sdk]), [])
                self.assertEqual(command.call_count, 1)

    def test_frontend_can_describe_linux_and_darwin_abis_on_either_host(self):
        source = 'struct cross_platform_probe { char tag; void *pointer; long count; };'
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder, 'probe.c'); file.write_text(source)
            for target in ['x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu', 'x86_64-apple-darwin', 'arm64-apple-darwin']:
                result = analyze({'filePath': str(file), 'content': source, 'arguments': ['-x', 'c', '--target=' + target, '-nostdinc']})
                record = result['dataset']['structs'][0]
                self.assertEqual(record['sizeBits'], 192)
                self.assertEqual(record['fields'][1]['offsetBits'], 64)
                self.assertEqual(record['fields'][2]['sizeBits'], 64)


if __name__ == '__main__': unittest.main()
