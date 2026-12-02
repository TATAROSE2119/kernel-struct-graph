import json
from pathlib import Path
import sys
import tempfile
import unittest
import shutil
import subprocess
import copy
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'parser'))
from clang_parser import analyze
from analysis_session import AnalysisSession
from kernel_analysis import trace_flows
from layout_reference import verify_layouts, verify_binary


class KernelAnalysisTests(unittest.TestCase):
    def test_non_elf_reference_objects_are_unavailable_instead_of_false_layout_mismatches(self):
        if not shutil.which('gcc') or not shutil.which('nm'): self.skipTest('gcc and nm are required')
        original = subprocess.run
        def compiler_output(argv, *args, **kwargs):
            if argv[0] == 'gcc' and '-c' in argv:
                Path(argv[argv.index('-o') + 1]).write_bytes(b'\xcf\xfa\xed\xfe' + bytes(28))
                return subprocess.CompletedProcess(argv, 0, '', '')
            return original(argv, *args, **kwargs)
        with patch('subprocess.run', side_effect=compiler_output):
            result = verify_layouts({}, AnalysisSession())
        self.assertTrue(all(item['status'] == 'unavailable' and 'ELF' in item['reason'] for item in result['checks']))

    def test_ownership_callbacks_accesses_and_parameter_forwarding_have_source_evidence(self):
        file = Path(__file__).resolve().parents[2] / 'examples/kernel_patterns.c'
        result = analyze({'filePath': str(file), 'content': file.read_text(), 'arguments': ['-x', 'c', '-std=gnu11'], 'analysis': {'relationships': True}})
        analysis = result['dataset']['analysis']
        self.assertEqual({item['kind'] for item in analysis['ownership']}, {'container-of', 'list-owner'})
        self.assertEqual({item['member'] for item in analysis['ownership']}, {'work', 'node'})
        self.assertEqual({item['mechanism'] for item in analysis['callbacks']}, {'assignment', 'designated-initializer'})
        self.assertTrue(all(item['target']['name'] == 'sample_probe' and item['source']['file'] == str(file) for item in analysis['callbacks']))
        count = [item for item in analysis['accesses'] if item['member'] == 'count']
        self.assertEqual([item['mode'] for item in count], ['read-write', 'write', 'read-write', 'read', 'address', 'type-only'])
        self.assertEqual([item['mode'] for item in analysis['accesses'] if item['member'] == 'pointer'], ['read'])
        self.assertEqual([item['mode'] for item in analysis['accesses'] if item['member'] == 'values'], ['write'])
        self.assertFalse(any(item.get('source', {}).get('line', 0) > 32 for item in analysis['accesses']))
        items = [{'category': category, 'contextKey': 'test', **row} for category in ['calls', 'parameterAccesses'] for row in analysis[category]]
        traces = trace_flows(items, 'c:@S@driver', 'count', {'test': {'architecture': 'x86_64'}})
        self.assertEqual(len(traces), 1)
        self.assertEqual([step['callee']['name'] for step in traces[0]['path']], ['forward_value', 'set_value'])
        self.assertEqual(traces[0]['effects'][0]['mode'], 'write')
        self.assertEqual(traces[0]['effectTarget'], 'field-storage')
        self.assertEqual(traces[0]['confidence'], 'candidate')

    def test_runtime_callback_choice_is_not_promoted_to_a_definite_target(self):
        source = 'struct ops { int (*fn)(int); }; int a(int v){return v;} int b(int v){return v+1;} void f(struct ops *ops,int v) { ops->fn=v?a:b; }'
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / 'sample.c'; file.write_text(source)
            result = analyze({'filePath': str(file), 'content': source, 'arguments': ['-x', 'c'], 'analysis': {'relationships': True}})
        callbacks = result['dataset']['analysis']['callbacks']
        self.assertEqual({item['target']['name'] for item in callbacks}, {'a', 'b'})
        self.assertTrue(all(item['confidence'] == 'candidate' for item in callbacks))

    def test_compiler_object_layout_probe_checks_both_pointer_widths_without_execution(self):
        result = verify_layouts({}, AnalysisSession())
        if result.get('status') == 'unavailable': self.skipTest(result['reason'])
        checked = [item for item in result['checks'] if item['status'] != 'unavailable']
        if not checked: self.skipTest('The compiler / nm on this platform does not support independent object-symbol checks')
        self.assertTrue(checked)
        self.assertTrue(all(item['status'] == 'passed' and item['valuesChecked'] >= 30 for item in checked))

    def test_debug_object_comparison_reports_verified_fields_and_detects_a_mismatch(self):
        if not shutil.which('gcc') or not shutil.which('pahole'): self.skipTest('gcc and pahole are required')
        source = 'struct check { char a; int b; }; struct check global;'
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / 'probe.c'; file.write_text(source)
            binary = Path(directory) / 'probe.o'
            subprocess.run(['gcc', '-g', '-c', str(file), '-o', str(binary)], check=True, capture_output=True)
            parsed = analyze({'filePath': str(file), 'content': source, 'arguments': ['-x', 'c']})
            record = next(record for record in parsed['dataset']['structs'] if record['name'] == 'check')
            result = verify_binary({'binary': str(binary), 'record': record})
            self.assertEqual(result['status'], 'passed')
            self.assertEqual(result['fieldsChecked'], 2)
            incorrect = copy.deepcopy(record); incorrect['fields'][1]['offsetBits'] = 0
            result = verify_binary({'binary': str(binary), 'record': incorrect})
            self.assertEqual(result['status'], 'mismatch')
            self.assertEqual(result['differences'][0]['member'], 'b')
            subprocess.run(['gcc', '-c', str(file), '-o', str(binary)], check=True, capture_output=True)
            self.assertEqual(verify_binary({'binary': str(binary), 'record': record})['status'], 'unavailable')


if __name__ == '__main__':
    unittest.main()
