"""Check archive identity/native binary, optionally exercise its real worker."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from prepare_runtime import binary_target, host_target


def verify(file, target=None, smoke=False):
    with zipfile.ZipFile(file) as archive:
        runtime = json.loads(archive.read('extension/dist/parser/runtime.json'))
        target = target or runtime['target']
        assert runtime['target'] == target, 'Archive runtime target differs from requested target'
        manifest = ET.fromstring(archive.read('extension.vsixmanifest'))
        identity = next(node for node in manifest.iter() if node.tag.endswith('}Identity'))
        assert identity.attrib.get('TargetPlatform') == target, 'Marketplace target differs from runtime target'
        library = archive.read('extension/dist/parser/clang/native/' + runtime['library'])
        assert binary_target(library) == target, 'Native library has wrong platform/CPU'
        assert hashlib.sha256(library).hexdigest() == runtime['librarySha256'], 'Native library checksum mismatch'
        assert archive.read('extension/dist/parser/LIBCLANG-LICENSE.TXT'), 'Missing libclang license'
        assert archive.read('extension/dist/parser/runtime_support.py'), 'Missing runtime support module'
        assert archive.read('extension/dist/parser/compiler_arguments.json'), 'Missing compiler argument policy'
        report = {'archive': str(file), 'target': target, 'host': host_target(), 'archiveCheck': 'passed', 'nativeSmoke': 'not-run'}
        if smoke:
            assert target == host_target(), 'Cannot execute a foreign-platform package on this host'
            with tempfile.TemporaryDirectory(prefix='ksg-vsix-smoke-') as folder:
                folder = Path(folder).resolve()
                for name in archive.namelist():
                    path = Path(name)
                    assert not path.is_absolute() and '..' not in path.parts
                    if not name.endswith('/') and (name.startswith('extension/dist/parser/') or name == 'extension/examples/kernel_patterns.c'):
                        output = folder / path
                        output.parent.mkdir(parents=True, exist_ok=True); output.write_bytes(archive.read(name))
                file = folder / 'extension/examples/kernel_patterns.c'
                cache = folder / 'cache'; cache.mkdir()
                params = {'filePath': str(file), 'content': file.read_text(), 'arguments': ['-x', 'c', '--target=x86_64-unknown-linux-gnu'],
                          'cwd': str(folder), 'clangPath': __import__('os').environ.get('KSG_CLANG', 'clang'), 'unsavedFiles': [], 'analysis': {'relationships': True}}
                arm_file = folder / 'arm-layout.c'
                arm_source = 'struct arm_layout { char tag; void *pointer; double value; };'
                arm_file.write_text(arm_source)
                codegen = ['-mno-sched-prolog', '-fno-ipa-sra', '-mno-thumb-interwork']
                arm_params = {**params, 'filePath': str(arm_file), 'content': arm_source,
                              'arguments': ['-x', 'c', '--target=arm-linux-gnueabihf', '-mcpu=cortex-a7',
                                            '-mabi=aapcs-linux', '-msoft-float', '-fpack-struct=1', *codegen]}
                messages = [
                    {'id': 1, 'method': 'runtimeInfo', 'params': {'cwd': str(folder), 'clangPath': params['clangPath']}},
                    {'id': 2, 'method': 'analyze', 'params': params},
                    {'id': 3, 'method': 'index', 'params': {'indexPath': str(cache / 'index.sqlite'), 'request': params}},
                    {'id': 4, 'method': 'queryIndex', 'params': {'indexPath': str(cache / 'index.sqlite'), 'kind': 'flows', 'usr': 'c:@S@driver', 'member': 'count'}},
                    {'id': 5, 'method': 'analyze', 'params': arm_params},
                ]
                result = subprocess.run([sys.executable, str(folder / 'extension/dist/parser/service.py')],
                                        input=''.join(json.dumps(message) + '\n' for message in messages), text=True,
                                        capture_output=True, check=True, timeout=60)
                responses = [json.loads(line) for line in result.stdout.splitlines()]
                assert len(responses) == len(messages), result.stderr
                assert all(row['ok'] for row in responses), responses
                assert responses[2]['summary']['status'] == 'passed', responses[2]
                flow = responses[3]['results'][0]
                assert [step['callee']['name'] for step in flow['path']] == ['forward_value', 'set_value'], flow
                assert flow['effects'][0]['mode'] == 'write', flow
                arm = responses[4]['dataset']
                record = next(item for item in arm['structs'] if item['name'] == 'arm_layout')
                assert record['sizeBits'] == 104 and record['alignBits'] == 8, record
                assert [field['offsetBits'] for field in record['fields']] == [0, 8, 40], record
                assert record['fields'][1]['sizeBits'] == 32, record
                assert arm['compilation']['removedArguments'] == codegen, arm['compilation']
                assert not any(arg in arm['compileArgs'] for arg in codegen), arm['compileArgs']
                report.update(nativeSmoke='passed', architecture=responses[1]['dataset']['architecture'],
                              records=len(responses[1]['dataset']['structs']), probe=responses[0]['probe'],
                              armCompatibility={'architecture': arm['architecture'], 'sizeBits': record['sizeBits'],
                                                'removedArguments': arm['compilation']['removedArguments']})
    return report


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('archive', type=Path)
    cli.add_argument('--target')
    cli.add_argument('--smoke', action='store_true')
    args = cli.parse_args()
    report = verify(args.archive, args.target, args.smoke)
    print(json.dumps(report, indent=2))
    args.archive.with_suffix('.verification.json').write_text(json.dumps(report, indent=2) + '\n')
