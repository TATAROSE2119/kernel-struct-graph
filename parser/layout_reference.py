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
        return {'ok': True, 'status': 'unavailable', 'reason': '需要独立 C 编译器（默认 gcc）和 nm；未生成校验通过结论。'}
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
                    checks.append({'target': target, 'status': 'unavailable', 'reason': '该参考校验需要 ELF 对象的真实符号大小；当前编译器输出不是 ELF（例如 macOS Mach-O），不会把 nm 的零大小当作布局差异。'})
                    continue
                output = subprocess.check_output([nm, '-S', '--defined-only', '--format=posix', str(obj)], text=True, timeout=5)
            except (OSError, subprocess.SubprocessError) as error:
                checks.append({'target': target, 'status': 'unavailable', 'reason': str(error), 'stderr': getattr(error, 'stderr', '')}); continue
            sizes = {parts[0]: (int(parts[3], 16) - 1) * 8 for line in output.splitlines() if len(parts := line.split()) >= 4 and parts[0].startswith('ksg_')}
            differences = [{'symbol': name, 'clangBits': value, 'compilerBits': sizes.get(name)} for name, value in expected.items() if sizes.get(name) != value]
            checks.append({'target': target, 'status': 'passed' if not differences else 'mismatch', 'compiler': compiler,
                           'architecture': parsed['dataset']['architecture'], 'valuesChecked': len(expected), 'differences': differences})
    return {'ok': True, 'checks': checks, 'scope': '固定的独立 C 布局样例；对象文件未执行，不代表任意内核配置的二进制布局均一致。'}


def verify_binary(params):
    binary, record = params['binary'], params['record']
    if not shutil.which('pahole'):
        return {'ok': True, 'status': 'unavailable', 'reason': '未找到 pahole。'}
    try:
        output = subprocess.check_output(['pahole', '-C', record['name'], binary], text=True, stderr=subprocess.PIPE, timeout=20)
    except (OSError, subprocess.SubprocessError) as error:
        return {'ok': True, 'status': 'unavailable', 'reason': '无法读取该类型的 DWARF/BTF 布局，可能缺少调试类型信息。', 'detail': getattr(error, 'stderr', str(error))}
    match = re.search(r'/\* size: (\d+)', output)
    if not match:
        return {'ok': True, 'status': 'unavailable', 'reason': 'pahole 输出中没有可靠的类型大小。', 'output': output}
    differences, unverified, checked = [], [], 0
    if int(match.group(1)) * 8 != record.get('sizeBits'):
        differences.append({'kind': 'sizeof', 'clangBits': record.get('sizeBits'), 'binaryBits': int(match.group(1)) * 8})
    for field in record['fields']:
        lines = [line for line in output.splitlines() if re.search(r'\b' + re.escape(field['name']) + r'\b', line) and re.search(r'/\*\s*\d+\s+\d+\s*\*/', line)]
        if field['kind'] == 'bitfield' or len(lines) != 1:
            unverified.append({'member': field['name'], 'reason': '位域或输出存在歧义，需要专门的调试信息解码。'}); continue
        offset, size = map(int, re.search(r'/\*\s*(\d+)\s+(\d+)\s*\*/', lines[0]).groups())
        checked += 1
        if (offset * 8, size * 8) != (field.get('offsetBits'), field.get('sizeBits')):
            differences.append({'member': field['name'], 'clangOffsetBits': field.get('offsetBits'), 'binaryOffsetBits': offset * 8,
                                'clangSizeBits': field.get('sizeBits'), 'binarySizeBits': size * 8})
    return {'ok': True, 'status': 'mismatch' if differences else 'partial' if unverified else 'passed', 'binary': binary,
            'type': record['name'], 'fieldsChecked': checked, 'differences': differences, 'unverified': unverified,
            'scope': '类型大小与可明确解码的字段偏移/大小；对齐值未验证。', 'paholeOutput': output}
