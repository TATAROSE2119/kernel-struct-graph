#!/usr/bin/env python3
"""JSON-lines worker; stdout contains protocol messages only."""
import json
import os
import sys
import time
from analysis_session import AnalysisSession
from clang_parser import analyze, ParseError


def main():
    session = AnalysisSession()
    for line in sys.stdin:
        request_id = None
        start = time.monotonic()
        try:
            message = json.loads(line)
            request_id = message.get('id')
            method = message.get('method', 'analyze')
            params = message.get('params', {})
            if method == 'invalidate':
                session.invalidate()
                result = {'ok': True}
            elif method == 'analyze':
                os.chdir(params.get('cwd', os.getcwd()))
                result = analyze(params, session)
            elif method == 'verifyLayouts':
                from layout_reference import verify_layouts
                result = verify_layouts(params, session)
            elif method == 'verifyBinary':
                from layout_reference import verify_binary
                result = verify_binary(params)
            elif method == 'runtimeInfo':
                from runtime_support import runtime_info
                os.chdir(params.get('cwd', os.getcwd()))
                result = runtime_info(params, session)
            else:
                from index_store import handle_index_request
                result = handle_index_request(method, params, session)
            result['stats'] = {**session.statistics(), 'elapsedMs': round((time.monotonic() - start) * 1000, 2)}
        except ParseError as error:
            result = {'ok': False, 'error': str(error), 'diagnostics': error.diagnostics}
        except Exception as error:
            result = {'ok': False, 'error': f'Parser service error: {error}', 'diagnostics': []}
        print(json.dumps({'id': request_id, **result}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
