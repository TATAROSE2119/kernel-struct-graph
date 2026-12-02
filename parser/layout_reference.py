"""Compare Clang layouts to compiler object symbols; never execute the object."""
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from clang_parser import analyze

PROBE = '''
struct ksg_leaf { short value; char tag; };
struct ksg_probe { char tag; struct ksg_leaf embedded; void *pointer;
                  int values[3]; int (*callback)(void); char payload[]; };
struct __attribute__((packed)) ksg_packed { char tag; int number; };
union ksg_union { int value; char bytes[7]; };
'''


def verify_layouts(params, session):
    compiler = params.get('referenceCompiler', 'gcc')
    nm = shutil.which('nm')
    if not shutil.which(compiler) or not nm:
        return {'ok': True, 'status': 'unavailable', 'reason': 'An independent C compiler (gcc by default) and nm are required. No successful verification result was produced.'}
    checks = []
    for target in ['-m64', '-m32']:
        with tempfile.TemporaryDirectory(prefix='ksg-layout-') as directory:
            file = Path(directory) / 'probe.c'
            file.write_text(PROBE)
            triple = 'x86_64-unknown-linux-gnu' if target == '-m64' else 'i386-unknown-linux-gnu'
            parsed = analyze({'filePath': str(file), 'content': PROBE, 'arguments': ['-x', 'c', '-std=gnu11', '--target=' + triple],
                              'clangPath': params.get('clangPath', 'clang'), 'libclangPath': params.get('libclangPath')}, session)
            records = [record for record in parsed['dataset']['structs'] if record['name'] in ['ksg_leaf', 'ksg_probe', 'ksg_packed', 'ksg_union']]
            declarations, expected = [], {}
            def symbol(name, expression, bits):
                declarations.append(f'char {name}[({expression}) + 1];')
                expected[name] = bits
            for index, record in enumerate(records):
                type_name = f"{record['recordKind']} {record['name']}"
                symbol(f'ksg_size_{index}', f'sizeof({type_name})', record['sizeBits'])
                symbol(f'ksg_align_{index}', f'_Alignof({type_name})', record['alignBits'])
                for field_index, field in enumerate(record['fields']):
                    symbol(f'ksg_offset_{index}_{field_index}', f"__builtin_offsetof({type_name}, {field['name']})", field['offsetBits'])
                    if not field.get('flexibleArray'):
                        symbol(f'ksg_field_{index}_{field_index}', f"sizeof((({type_name} *)0)->{field['name']})", field['sizeBits'])
            file.write_text(PROBE + '\n' + '\n'.join(declarations))
            obj = Path(directory) / 'probe.o'
            try:
                subprocess.run([compiler, '-x', 'c', '-std=gnu11', target, '-c', str(file), '-o', str(obj)], capture_output=True, text=True, check=True, timeout=15)
                if obj.read_bytes()[:4] != b'\x7fELF':
                    checks.append({'target': target, 'status': 'unavailable', 'reason': 'This reference check requires actual symbol sizes from an ELF object. The compiler produced a different format, such as macOS Mach-O; zero sizes from nm are not treated as layout mismatches.'})
                    continue
                output = subprocess.check_output([nm, '-S', '--defined-only', '--format=posix', str(obj)], text=True, timeout=5)
            except (OSError, subprocess.SubprocessError) as error:
                checks.append({'target': target, 'status': 'unavailable', 'reason': str(error), 'stderr': getattr(error, 'stderr', '')}); continue
            sizes = {parts[0]: (int(parts[3], 16) - 1) * 8 for line in output.splitlines() if len(parts := line.split()) >= 4 and parts[0].startswith('ksg_')}
            differences = [{'symbol': name, 'clangBits': value, 'compilerBits': sizes.get(name)} for name, value in expected.items() if sizes.get(name) != value]
            checks.append({'target': target, 'status': 'passed' if not differences else 'mismatch', 'compiler': compiler,
                           'architecture': parsed['dataset']['architecture'], 'valuesChecked': len(expected), 'differences': differences})
    return {'ok': True, 'checks': checks, 'scope': 'Fixed, independent C layout samples. Object files were not executed; this does not verify binary layouts for arbitrary kernel configurations.'}


def verify_binary(params):
    binary, record = params['binary'], params['record']
    if not shutil.which('pahole'):
        return {'ok': True, 'status': 'unavailable', 'reason': 'pahole was not found.'}
    try:
        output = subprocess.check_output(['pahole', '-C', record['name'], binary], text=True, stderr=subprocess.PIPE, timeout=20)
    except (OSError, subprocess.SubprocessError) as error:
        return {'ok': True, 'status': 'unavailable', 'reason': 'Cannot read the DWARF/BTF layout of this type. Debug type information may be missing.', 'detail': getattr(error, 'stderr', str(error))}
    match = re.search(r'/\* size: (\d+)', output)
    if not match:
        return {'ok': True, 'status': 'unavailable', 'reason': 'The pahole output does not contain a reliable type size.', 'output': output}
    differences, unverified, checked = [], [], 0
    if int(match.group(1)) * 8 != record.get('sizeBits'):
        differences.append({'kind': 'sizeof', 'clangBits': record.get('sizeBits'), 'binaryBits': int(match.group(1)) * 8})
    for field in record['fields']:
        lines = [line for line in output.splitlines() if re.search(r'\b' + re.escape(field['name']) + r'\b', line) and re.search(r'/\*\s*\d+\s+\d+\s*\*/', line)]
        if field['kind'] == 'bitfield' or len(lines) != 1:
            unverified.append({'member': field['name'], 'reason': 'This is a bitfield or the output is ambiguous; dedicated debug information decoding is required.'}); continue
        offset, size = map(int, re.search(r'/\*\s*(\d+)\s+(\d+)\s*\*/', lines[0]).groups())
        checked += 1
        if (offset * 8, size * 8) != (field.get('offsetBits'), field.get('sizeBits')):
            differences.append({'member': field['name'], 'clangOffsetBits': field.get('offsetBits'), 'binaryOffsetBits': offset * 8,
                                'clangSizeBits': field.get('sizeBits'), 'binarySizeBits': size * 8})
    return {'ok': True, 'status': 'mismatch' if differences else 'partial' if unverified else 'passed', 'binary': binary,
            'type': record['name'], 'fieldsChecked': checked, 'differences': differences, 'unverified': unverified,
            'scope': 'Type size and unambiguous field offsets and sizes. Alignment was not verified.', 'paholeOutput': output}
