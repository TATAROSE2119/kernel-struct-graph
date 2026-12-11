import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'parser'))
from clang_parser import analyze, compute_layout_digest, ParseError
from analysis_session import AnalysisSession


class ClangParserTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.file = self.root / 'sample.c'
        self.clang = os.environ.get('KSG_CLANG', 'clang')

    def parse(self, source, args=None, unsaved=None, target=None):
        self.file.write_text(source)
        return analyze({'filePath': str(self.file), 'content': source,
                        'clangPath': self.clang, 'arguments': ['-x', 'c', '-std=gnu11', *(args or [])],
                        'unsavedFiles': unsaved or [], **({'target': target} if target is not None else {})})

    def records(self, result):
        return {item['name']: item for item in result['dataset']['structs']}

    def test_layout_matches_an_executable_built_by_clang(self):
        source = '''
        struct padded { char a; int b; short c; };
        struct __attribute__((packed)) packed { char a; int b; };
        union value { int n; char bytes[7]; };
        '''
        records = self.records(self.parse(source))
        reference = source + '''
        #include <stddef.h>
        #include <stdio.h>
        int main(void) {
          printf("[%zu,%zu,%zu,%zu,%zu,%zu,%zu]", sizeof(struct padded),
            _Alignof(struct padded), offsetof(struct padded,b), offsetof(struct padded,c),
            sizeof(struct packed), _Alignof(struct packed), sizeof(union value));
        }
        '''
        binary = self.root / 'reference'
        subprocess.run([self.clang, '-x', 'c', '-std=gnu11', '-o', str(binary), '-'],
                       input=reference, text=True, capture_output=True, check=True)
        values = json.loads(subprocess.check_output([str(binary)], text=True))
        self.assertEqual([records['padded']['sizeBits'], records['padded']['alignBits'],
                          records['padded']['fields'][1]['offsetBits'], records['padded']['fields'][2]['offsetBits'],
                          records['packed']['sizeBits'], records['packed']['alignBits'], records['value']['sizeBits']],
                         [value * 8 for value in values])

    def test_pointers_callbacks_arrays_and_aliases(self):
        result = self.parse('''
          struct item { int value; struct item *next; };
          typedef struct item item_t;
          typedef int (*handler_t)(struct item *, int);
          struct root { item_t embedded; item_t *ptr; item_t **indirect;
            handler_t callback; item_t items[3]; item_t *pointers[2]; };
        ''')
        records = self.records(result)
        fields = {field['name']: field for field in records['root']['fields']}
        self.assertEqual(fields['embedded']['kind'], 'embedded')
        self.assertEqual(fields['indirect']['pointerDepth'], 2)
        self.assertEqual(fields['callback']['kind'], 'function-pointer')
        self.assertIn('(*)(struct item *, int)', fields['callback']['canonicalType'])
        self.assertEqual(fields['items']['arrayLength'], 3)
        self.assertEqual(fields['pointers']['relationKind'], 'pointer')
        self.assertEqual(fields['items']['relationKind'], 'embedded')
        self.assertEqual(fields['ptr']['targetStructId'], records['item']['id'])
        self.assertIn('item_t', records['item']['aliases'])

    def test_bitfields_and_flexible_array_keep_bit_precision(self):
        record = self.records(self.parse('struct bits { unsigned a:3; unsigned b:5; unsigned :0; char tag; char data[]; };'))['bits']
        fields = record['fields']
        self.assertEqual([(field['offsetBits'], field['sizeBits']) for field in fields[:2]], [(0, 3), (3, 5)])
        self.assertEqual(fields[2]['sizeBits'], 0)
        self.assertTrue(fields[-1]['flexibleArray'])
        self.assertEqual(fields[-1]['sizeBits'], 0)

    def test_anonymous_union_is_one_embedded_field_with_overlapping_members(self):
        records = self.records(self.parse('struct outer { char tag; union { int number; char bytes[4]; }; };'))
        outer = records['outer']
        union_field = outer['fields'][1]
        self.assertEqual(union_field['kind'], 'union')
        target = next(record for record in records.values() if record['id'] == union_field['targetStructId'])
        self.assertEqual(target['recordKind'], 'union')
        self.assertEqual([field['offsetBits'] for field in target['fields']], [0, 0])

    def test_typedef_anonymous_struct_uses_alias(self):
        records = self.records(self.parse('typedef struct { int value; } value_t; struct root { value_t value; };'))
        self.assertIn('value_t', records)
        self.assertEqual(records['root']['fields'][0]['targetStructId'], records['value_t']['id'])

    def test_incomplete_pointee_stays_unknown(self):
        records = self.records(self.parse('struct opaque; struct root { struct opaque *p; };'))
        self.assertTrue(records['opaque']['incomplete'])
        self.assertNotIn('sizeBits', records['opaque'])
        self.assertNotIn('alignBits', records['opaque'])
        self.assertNotIn('layoutDigest', records['opaque'])

    def test_layout_digest_ignores_comments_source_coordinates_and_typedef_spelling(self):
        definition = 'struct root { int value; struct { char c; } named; };'
        first = self.records(self.parse(definition))['root']
        self.file = self.root / 'other.c'
        second = self.records(self.parse('/* Another TU */\n\ntypedef int number;\n'
                                         + definition.replace('int value', 'number value')))['root']
        self.assertNotEqual(first['source'], second['source'])
        self.assertRegex(first['layoutDigest'], r'^[0-9a-f]{16}$')
        self.assertEqual(first['layoutDigest'], second['layoutDigest'])

    def test_layout_digest_flattens_nested_anonymous_records_with_absolute_bit_offsets(self):
        record = self.records(self.parse('''
            struct outer {
                char tag;
                union { struct { unsigned a:3; unsigned b:3; }; unsigned raw; };
            };
        '''))['outer']
        fields = [('tag', 'char', 0, 0, 8), ('a', 'unsigned int', 4, 0, 3),
                  ('b', 'unsigned int', 4, 3, 3), ('raw', 'unsigned int', 4, 0, 32)]
        payload = {'kind': 'struct', 'sizeBytes': 8, 'alignBytes': 4,
                   'fields': [dict(zip(('name', 'canonicalType', 'offsetBytes', 'bitOffset', 'bitWidth'), row))
                              for row in fields]}
        expected = hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(',', ':')).encode()).hexdigest()[:16]
        self.assertEqual(record['layoutDigest'], expected)
        renamed = self.records(self.parse('struct outer { char tag; union { struct { unsigned a:3; unsigned c:3; }; unsigned raw; }; };'))['outer']
        self.assertNotEqual(record['layoutDigest'], renamed['layoutDigest'])

    def test_layout_digest_handles_cycles_without_mutating_records(self):
        record = {'id': 'cycle', 'recordKind': 'struct', 'sizeBits': 32, 'alignBits': 32,
                  'fields': [{'name': '<anonymous field 1>', 'type': 'struct cycle', 'relationKind': 'embedded',
                              'targetStructId': 'cycle', 'offsetBits': 0, 'sizeBits': 32}]}
        snapshot = json.dumps(record, sort_keys=True)
        self.assertEqual(compute_layout_digest(record, {'cycle': record}), compute_layout_digest(record))
        self.assertEqual(json.dumps(record, sort_keys=True), snapshot)
        self.assertIsNone(compute_layout_digest({**record, 'incomplete': True}, {'cycle': record}))

    def test_target_abi_changes_pointer_size_and_dataset_identity(self):
        source = 'struct target { char tag; void *pointer; };'
        narrow = self.parse(source, ['--target=i386-unknown-linux-gnu'])
        wide = self.parse(source, ['--target=x86_64-unknown-linux-gnu'])
        self.assertEqual(self.records(narrow)['target']['fields'][1]['sizeBits'], 32)
        self.assertEqual(self.records(wide)['target']['fields'][1]['sizeBits'], 64)
        self.assertNotEqual(narrow['dataset']['id'], wide['dataset']['id'])
        self.assertNotEqual(self.records(narrow)['target']['layoutDigest'], self.records(wide)['target']['layoutDigest'])
        self.assertIn('i386', narrow['dataset']['architecture'])

    def test_standard_headers_are_found_via_driver_resource_directory(self):
        record = self.records(self.parse('#include <stddef.h>\n#include <stdint.h>\nstruct root { size_t n; uint32_t value; };'))['root']
        self.assertEqual(record['fields'][1]['sizeBits'], 32)

    def test_included_definitions_and_unsaved_header_buffers(self):
        header = self.root / 'types.h'
        header.write_text('struct included { char value; };')
        source = '#include "types.h"\nstruct root { struct included value; };'
        disk = self.parse(source)
        dirty = self.parse(source, unsaved=[{'filePath': str(header), 'content': 'struct included { long value; };'}])
        self.assertEqual(self.records(disk)['included']['sizeBits'], 8)
        self.assertEqual(self.records(dirty)['included']['sizeBits'], 64)
        self.assertNotEqual(disk['dataset']['id'], dirty['dataset']['id'])
        self.assertIn(str(header), [item['file'] for item in disk['dependencies']])
        self.assertNotIn(str(header), [item['file'] for item in dirty['dependencies']])

    def test_macros_affect_layout_and_source_locations_are_one_based(self):
        record = self.records(self.parse('struct root {\n#ifdef WIDE\n long value;\n#else\n char value;\n#endif\n};', ['-DWIDE=1']))['root']
        self.assertEqual(record['sizeBits'], 64)
        self.assertEqual(record['fields'][0]['source']['line'], 3)
        self.assertEqual(record['source']['file'], str(self.file))

    def test_errors_are_rejected_and_warnings_preserved(self):
        with self.assertRaises(ParseError) as error:
            self.parse('#include "missing.h"\nstruct root { int x; };')
        self.assertTrue(error.exception.diagnostics)
        self.assertIn('missing.h', str(error.exception))
        result = self.parse('#warning test warning\nstruct root { int x; };')
        self.assertEqual(result['dataset']['diagnostics'][0]['severity'], 'warning')

    def test_newer_kernel_options_preserve_layout_and_record_effective_arguments(self):
        source = 'struct root { char tag; void *pointer; int values[COUNT]; };'
        layout_args = ['--target=x86_64-unknown-linux-gnu', '-DCOUNT=3', '-fpack-struct=1']
        baseline = self.parse(source, layout_args)
        optional = ['-fexperimental-late-parse-attributes', '-fno-experimental-late-parse-attributes',
                    '-Wno-default-const-init-unsafe', '-Wno-unterminated-string-initialization']
        adapted = self.parse(source, [*layout_args, *optional])['dataset']
        self.assertEqual(adapted['structs'], baseline['dataset']['structs'])
        self.assertEqual(adapted['compilation']['removedArguments'], optional)
        self.assertTrue(all(arg in adapted['compileArgs'] for arg in layout_args))
        self.assertFalse(any(arg in adapted['compileArgs'] for arg in optional))
        self.assertFalse(any('unknown argument' in item['message'] or 'unknown warning option' in item['message']
                             for item in adapted['diagnostics']))

    def test_compatibility_keeps_options_supported_by_a_newer_library_and_caches_the_probe(self):
        session = AnalysisSession()
        session.index = Mock()
        session.index.parse.return_value.diagnostics = []
        arguments = ['-x', 'c', '-fexperimental-late-parse-attributes', '-Wno-default-const-init-unsafe']
        self.assertEqual(session.compatible_arguments(arguments), (arguments, []))
        self.assertEqual(session.compatible_arguments(arguments), (arguments, []))
        session.index.parse.assert_called_once()

    def test_manual_arm_gcc_options_preserve_layout_and_are_recorded(self):
        source = 'struct root { char tag; double value; void *pointer; int values[COUNT]; };'
        codegen = ['-mno-sched-prolog', '-fno-ipa-sra', '-mno-thumb-interwork']
        optional = ['-fexperimental-late-parse-attributes']
        for abi, endian, packing in [('aapcs-linux', '-mlittle-endian', []),
                                      ('apcs-gnu', '-mbig-endian', []),
                                      ('aapcs-linux', '-mlittle-endian', ['-fpack-struct=1'])]:
            with self.subTest(abi=abi, endian=endian, packing=packing):
                layout = ['--target=arm-linux-gnueabihf', '-mcpu=cortex-a7', '-mabi=' + abi,
                          '-msoft-float', endian, '-DCOUNT=3', *packing]
                baseline = self.parse(source, layout)['dataset']
                adapted = self.parse(source, [*layout, *codegen, *optional])['dataset']
                self.assertEqual(adapted['structs'], baseline['structs'])
                self.assertEqual(adapted['compilation']['removedArguments'], [*codegen, *optional])
                self.assertTrue(all(arg in adapted['compileArgs'] for arg in layout))
                self.assertFalse(any(arg in adapted['compileArgs'] for arg in codegen))
                self.assertEqual(self.records({'dataset': adapted})['root']['fields'][2]['sizeBits'], 32)

    def test_argument_probe_uses_target_context_and_does_not_reuse_another_targets_capabilities(self):
        session = AnalysisSession()
        session.index = Mock()
        option = '-fexperimental-late-parse-attributes'
        unsupported = Mock(spelling="unknown argument: '" + option + "'")
        unsupported.location.file = None
        session.index.parse.side_effect = lambda file, args, **kwargs: Mock(
            diagnostics=[unsupported] if '--target=arm-linux-gnueabihf' in args else [])
        for target, removed in [('arm-linux-gnueabihf', [option]), ('aarch64-linux-gnu', []),
                                ('arm-linux-gnueabihf', [option])]:
            args = ['-x', 'c', '--target=' + target, '-std=gnu89', '-include', 'project.h',
                    '-D', '-march=macro-value', option]
            effective, omitted = session.compatible_arguments(args)
            self.assertEqual(omitted, removed)
            self.assertEqual(option in effective, not bool(removed))
        self.assertEqual(session.index.parse.call_count, 2)
        first_args = session.index.parse.call_args_list[0].kwargs['args']
        self.assertIn('--target=arm-linux-gnueabihf', first_args)
        self.assertIn('-std=gnu89', first_args)
        self.assertNotIn('project.h', first_args)
        self.assertNotIn('-march=macro-value', first_args)

    def test_argument_compatibility_preserves_operands_that_look_like_options(self):
        session = AnalysisSession()
        session.index = Mock()
        args = ['-D', '-fno-ipa-sra', '-include', '-mno-sched-prolog',
                '-U', '-fexperimental-late-parse-attributes']
        self.assertEqual(session.compatible_arguments(args), (args, []))
        session.index.parse.assert_not_called()

    def test_compatibility_does_not_hide_other_unknown_options_or_source_errors(self):
        with self.assertRaisesRegex(ParseError, 'unknown argument'):
            self.parse('struct root { int value; };', ['-funknown-abi-option'])
        with self.assertRaisesRegex(ParseError, 'missing_type'):
            self.parse('struct root { missing_type value; };', ['-fexperimental-late-parse-attributes'])

    def test_translation_unit_without_definitions_is_rejected(self):
        with self.assertRaises(ParseError):
            self.parse('struct forward; int function(void);')

    def test_source_without_local_records_exposes_types_from_included_headers(self):
        header = self.root / 'api.h'
        header.write_text('struct api { int value; };')
        result = self.parse('#include "api.h"\nstruct api instance;')
        self.assertIn('api', self.records(result))
        self.assertEqual(result['dataset']['sourceFile'], str(self.file))

    def test_resolves_variables_typedefs_pointer_layers_members_arrays_and_local_records(self):
        source = (Path(__file__).resolve().parents[2] / 'examples/variable_lookup.c').read_text()
        cases = [
            ('(void)pdev;', 'pdev', 'pci_dev'),
            ('(void)pdev->dev;', 'dev;', 'device'),
            ('(void)local.dev;', 'dev;', 'device'),
            ('(void)handle;', 'handle', 'pci_dev'),
            ('(void)entries[0];', 'entries', 'pci_dev'),
            ('(void)alias->next;', 'next', 'pci_dev'),
            ('(void)scoped;', 'scoped', 'local_record'),
            ('(void)anonymous;', 'anonymous', 'anonymous@'),
            ('(void)named_local;', 'named_local', 'local_item_t'),
        ]
        for snippet, token, expected in cases:
            with self.subTest(snippet=snippet):
                offset = source.index(snippet) + snippet.index(token)
                result = self.parse(source, target={'offsetBytes': len(source[:offset].encode('utf-8'))})
                self.assertEqual(result['selection']['status'], 'resolved')
                selected = next(record for record in result['dataset']['structs'] if record['id'] == result['selection']['structId'])
                self.assertTrue(selected['name'].startswith(expected), selected['name'])
                self.assertEqual(result['dataset']['rootId'], selected['id'])
        offset = source.rindex('(void)pdev;') + len('(void)')
        result = self.parse(source, target={'offsetBytes': len(source[:offset].encode())})
        self.assertEqual(result['selection']['structId'], self.records(result)['device']['id'])

    def test_scalar_and_callback_selections_do_not_borrow_record_names_or_callback_parameter_types(self):
        source = 'struct count { int n; }; void inspect(void) { int count = 0; int (*callback)(struct count *); (void)count; (void)callback; }'
        for word in ['count', 'callback']:
            offset = source.index('(void)' + word) + len('(void)')
            result = self.parse(source, target={'offsetBytes': offset})
            self.assertEqual(result['selection']['status'], 'not-record')
            self.assertIn('does not refer to a struct', result['selection']['message'])

    def test_selected_forward_declaration_is_reported_as_incomplete(self):
        source = 'struct opaque; struct root { int value; }; struct opaque *ptr;'
        result = self.parse(source, target={'offsetBytes': source.index('ptr')})
        self.assertEqual(result['selection']['status'], 'incomplete')
        self.assertIn('forward declaration', result['selection']['message'])

    def test_selection_uses_dirty_headers_and_reports_function_body_errors(self):
        header = self.root / 'types.h'
        header.write_text('struct old { int n; }; typedef struct old item_t;')
        source = '#include "types.h"\nvoid inspect(item_t *ptr) { (void)ptr; }'
        offset = source.index('(void)ptr') + len('(void)')
        result = self.parse(source, target={'offsetBytes': offset}, unsaved=[{
            'filePath': str(header), 'content': 'struct changed { long n; }; typedef struct changed item_t;',
        }])
        self.assertEqual(result['selection']['structId'], self.records(result)['changed']['id'])
        broken = 'struct item { int n; }; void inspect(struct item *ptr) { missing_type bad; (void)ptr; }'
        with self.assertRaises(ParseError) as error:
            self.parse(broken, target={'offsetBytes': broken.index('(void)ptr') + len('(void)')})
        self.assertIn('missing_type', str(error.exception))

    def test_rejects_invalid_byte_offsets(self):
        for offset in [-1, 1000000, True, '0']:
            with self.subTest(offset=offset), self.assertRaises(ParseError):
                self.parse('struct item { int n; };', target={'offsetBytes': offset})

    def test_macro_arguments_keep_their_declared_types_and_inactive_branches_remain_unresolved(self):
        source = ('struct child { int n; }; struct parent { struct child child; };\n'
                  '#define GET_CHILD(p) (&(p)->child)\n'
                  'void f(struct parent *ptr) { (void)GET_CHILD(ptr); }\n'
                  '#if 0\nvoid disabled(struct parent *ptr) { (void)ptr; }\n#endif\n')
        result = self.parse(source, target={'offsetBytes': source.index('GET_CHILD(ptr)') + len('GET_CHILD(')})
        self.assertEqual(result['selection']['structId'], self.records(result)['parent']['id'])
        result = self.parse(source, target={'offsetBytes': source.index('(void)ptr;') + len('(void)')})
        self.assertEqual(result['selection']['status'], 'unresolved')
        self.assertIn('CONFIG', result['selection']['message'])


if __name__ == '__main__':
    unittest.main()
