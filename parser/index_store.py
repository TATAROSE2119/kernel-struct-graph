"""Configuration-aware, transactional SQLite index; Python stdlib only."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import time
import zlib
from contextlib import closing
from analysis_session import stamp
from clang_parser import analyze, ParseError


def encoded(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':'))


def digest(value):
    return hashlib.sha256(encoded(value).encode()).hexdigest()


def engine_signature():
    from clang import cindex
    files = sorted(Path(__file__).parent.glob('*.py'))
    return digest([[file.name, hashlib.sha256(file.read_bytes()).hexdigest()] for file in files]
                  + [[cindex.__file__, stamp(cindex.__file__)]])


def context_key(request):
    compiler = shutil.which(request.get('clangPath', 'clang')) or request.get('clangPath', 'clang')
    return digest({'engine': engine_signature(), 'tu': request.get('translationUnit', request['filePath']),
                   'cwd': request['cwd'], 'args': request['arguments'], 'library': [request.get('libclangPath'), stamp(request['libclangPath']) if request.get('libclangPath') else None],
                   'compiler': [os.path.realpath(compiler), stamp(compiler)],
                   'buildCompiler': (request.get('compilation') or {}).get('compiler')})


def connect(path):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA foreign_keys=ON')
    db.execute('PRAGMA journal_mode=WAL')
    db.executescript('''
      CREATE TABLE IF NOT EXISTS contexts(key TEXT PRIMARY KEY, database_path TEXT, summary TEXT, inputs TEXT, analysis INTEGER, stale INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS records(variant TEXT PRIMARY KEY, usr TEXT, name TEXT, search_name TEXT, body BLOB);
      CREATE INDEX IF NOT EXISTS record_usr ON records(usr);
      CREATE INDEX IF NOT EXISTS record_name ON records(name);
      CREATE TABLE IF NOT EXISTS membership(context_key TEXT REFERENCES contexts(key) ON DELETE CASCADE, variant TEXT REFERENCES records(variant), PRIMARY KEY(context_key,variant));
      CREATE INDEX IF NOT EXISTS member_variant ON membership(variant);
      CREATE TABLE IF NOT EXISTS field_refs(context_key TEXT REFERENCES contexts(key) ON DELETE CASCADE, owner_variant TEXT, field_id TEXT, field_name TEXT, target_usr TEXT, kind TEXT);
      CREATE INDEX IF NOT EXISTS field_target ON field_refs(target_usr);
      CREATE INDEX IF NOT EXISTS field_owner ON field_refs(owner_variant,field_id);
      CREATE TABLE IF NOT EXISTS functions(context_key TEXT REFERENCES contexts(key) ON DELETE CASCADE, usr TEXT, name TEXT, file TEXT, line INTEGER, definition INTEGER);
      CREATE INDEX IF NOT EXISTS function_usr ON functions(usr);
      CREATE TABLE IF NOT EXISTS evidence(context_key TEXT REFERENCES contexts(key) ON DELETE CASCADE, category TEXT, owner_usr TEXT, member TEXT, function_usr TEXT, target_usr TEXT, body TEXT);
      CREATE INDEX IF NOT EXISTS evidence_owner ON evidence(owner_usr,member);
      CREATE INDEX IF NOT EXISTS evidence_function ON evidence(function_usr,category);
      CREATE TABLE IF NOT EXISTS evidence_members(context_key TEXT REFERENCES contexts(key) ON DELETE CASCADE, evidence_id INTEGER, owner_usr TEXT, member TEXT);
      CREATE INDEX IF NOT EXISTS evidence_member_lookup ON evidence_members(owner_usr,member);
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT);
    ''')
    return db


def fresh(inputs, checked=None):
    checked = checked if checked is not None else {}
    for item in inputs:
        file = item['file']
        if file not in checked:
            checked[file] = stamp(file)
        expected = None if item.get('exists') is False else [item['mtimeNs'], item['size']]
        if checked[file] != expected:
            return False
    return True


def refresh(db):
    checked = {}
    engine = engine_signature()
    for row in db.execute('SELECT key,inputs,summary,database_path FROM contexts WHERE stale=0').fetchall():
        summary = json.loads(row['summary'])
        database_changed = bool(row['database_path']) and stamp(row['database_path']) != summary.get('databaseStamp')
        if summary.get('engineSignature') != engine or database_changed or not fresh(json.loads(row['inputs']), checked):
            db.execute('UPDATE contexts SET stale=1 WHERE key=?', (row['key'],))
    db.commit()


def unpack(body):
    return json.loads(zlib.decompress(body))


def index_context(db, params, session):
    request = params['request']
    os.chdir(request['cwd'])
    from clang import cindex
    session.configure(cindex, request.get('libclangPath'))
    key = context_key(request)
    relationships = bool((request.get('analysis') or {}).get('relationships'))
    snapshots = {item['filePath']: item['content'] for item in request.get('unsavedFiles', [])}
    snapshots[request['filePath']] = request['content']
    snapshot_only = False
    for file, content in snapshots.items():
        try:
            if Path(file).read_bytes().decode('utf-8-sig') != content.lstrip('\ufeff'): snapshot_only = True
        except (OSError, UnicodeError): snapshot_only = True
    previous = db.execute('SELECT * FROM contexts WHERE key=?', (key,)).fetchone()
    if previous and not snapshot_only and not json.loads(previous['summary']).get('force') and (previous['analysis'] or not relationships) and fresh(json.loads(previous['inputs'])):
        summary = json.loads(previous['summary'])
        if params.get('expectedTypes'):
            checked = []
            for name in params['expectedTypes']:
                row = db.execute('SELECT r.body FROM records r JOIN membership m ON m.variant=r.variant WHERE m.context_key=? AND r.name=? LIMIT 1', (key, name)).fetchone()
                record = unpack(row['body']) if row else {}
                checked.append({'name': name, 'found': bool(record) and not record.get('incomplete'), 'sizeBits': record.get('sizeBits'), 'fields': len(record.get('fields', []))})
            summary['expectedTypes'] = checked
            summary['missingTypes'] = [item['name'] for item in checked if not item['found']]
        summary['databaseStamp'] = stamp(params.get('databasePath', (request.get('compilation') or {}).get('database', '')))
        summary['compilation'] = {**(request.get('compilation') or summary['compilation']), 'configHeaders': summary['compilation'].get('configHeaders', [])}
        db.execute('UPDATE contexts SET stale=0,summary=? WHERE key=?', (encoded(summary), key)); db.commit()
        return {'ok': True, 'summary': {**summary, 'status': 'cached', 'contextKey': key}}
    start = time.monotonic()
    try:
        result = analyze(request, session)
    except ParseError as error:
        if previous:
            db.execute('UPDATE contexts SET stale=1 WHERE key=?', (key,)); db.commit()
        return {'ok': True, 'summary': {'contextKey': key, 'status': 'failed', 'translationUnit': request.get('translationUnit', request['filePath']),
                'error': str(error), 'diagnostics': error.diagnostics, 'elapsedMs': round((time.monotonic()-start)*1000, 2)}}
    dataset = result['dataset']
    by_name = {record['name']: record for record in dataset['structs'] if not record.get('incomplete')}
    expected = params.get('expectedTypes', [])
    summary = {'contextKey': key, 'status': 'passed', 'translationUnit': request.get('translationUnit', request['filePath']),
               'engineSignature': engine_signature(),
               'architecture': dataset['architecture'], 'compilation': dataset['compilation'], 'records': len(dataset['structs']),
               'expectedTypes': [{'name': name, 'found': name in by_name,
                  'sizeBits': by_name.get(name, {}).get('sizeBits'), 'fields': len(by_name.get(name, {}).get('fields', []))} for name in expected],
               'missingTypes': [name for name in expected if name not in by_name], 'diagnostics': dataset.get('diagnostics', []),
               'elapsedMs': round((time.monotonic()-start)*1000, 2), 'analysis': relationships}
    if dataset.get('analysis'):
        summary['analysisSummary'] = {category: len(rows) for category, rows in dataset['analysis'].items() if isinstance(rows, list)}
        summary['analysisSummary']['truncated'] = dataset['analysis']['truncated']
    # Keep explicit command-line macro/ABI options to avoid combining different
    # per-file build configurations during cross-translation-unit inference.
    args = request['arguments']
    summary['flowConfiguration'] = [request['cwd'], *[arg for arg in args if not arg.startswith(('-DKBUILD_BASENAME=', '-DKBUILD_MODNAME=', '-D__KBUILD_MODNAME='))]]
    summary['databaseStamp'] = stamp(params.get('databasePath', compilation.get('database', ''))) if (compilation := dataset.get('compilation', {})) else None
    if snapshot_only:
        return {'ok': True, 'summary': {**summary, 'status': 'snapshot-only', 'message': 'Unsaved source buffers are present. Only the current analysis snapshot is returned; the persistent index is not updated.'}}
    inputs = list(result.get('cacheInputs', result['dependencies']))
    from clang import cindex
    compiler = shutil.which(request.get('clangPath', 'clang'))
    for file in {*snapshots.keys(), request.get('translationUnit', request['filePath']), cindex.conf.get_filename(), *([os.path.realpath(compiler)] if compiler else [])}:
        value = stamp(file)
        if value is not None:
            inputs.append({'file': file, 'mtimeNs': value[0], 'size': value[1]})
    compilation = dataset.get('compilation', {})
    config = compilation.get('configHeaders', [])
    with db:
        db.execute('INSERT OR REPLACE INTO contexts VALUES(?,?,?,?,?,0)',
                   (key, params.get('databasePath', compilation.get('database', '')), encoded(summary), encoded(inputs), int(relationships)))
        for record in dataset['structs']:
            variant = digest([record, dataset['architecture'], config])
            db.execute('INSERT OR IGNORE INTO records VALUES(?,?,?,?,?)',
                       (variant, record['id'], record['name'], ' '.join([record['name'], *record.get('aliases', [])]), zlib.compress(encoded(record).encode())))
            db.execute('INSERT INTO membership VALUES(?,?)', (key, variant))
            for field in record['fields']:
                if field.get('targetStructId'):
                    db.execute('INSERT INTO field_refs VALUES(?,?,?,?,?,?)', (key, variant, field['id'], field['name'], field['targetStructId'], field.get('relationKind', field['kind'])))
        for function in dataset.get('functions', []):
            source = function.get('source') or {}
            db.execute('INSERT INTO functions VALUES(?,?,?,?,?,?)', (key, function['usr'], function['name'], source.get('file'), source.get('line'), int(function.get('definition', False))))
        for category, rows in (dataset.get('analysis') or {}).items():
            if not isinstance(rows, list): continue
            for row in rows:
                if not isinstance(row, dict): continue
                entry = db.execute('INSERT INTO evidence VALUES(?,?,?,?,?,?,?)', (key, category, row.get('ownerStructId'), row.get('member'),
                    (row.get('function') or {}).get('usr'), (row.get('callee') or row.get('target') or {}).get('usr', row.get('targetStructId')), encoded(row)))
                members = {(field.get('ownerStructId'), field.get('member')) for field in [row, *row.get('fields', [])] if field.get('ownerStructId')}
                db.executemany('INSERT INTO evidence_members VALUES(?,?,?,?)', [(key, entry.lastrowid, owner, member) for owner, member in members])
    return {'ok': True, 'summary': summary}


def query(db, params):
    refresh(db)
    kind = params.get('kind', 'types')
    limit = min(200, max(1, int(params.get('limit', 100))))
    contexts = {row['key']: json.loads(row['summary']) for row in db.execute('SELECT key,summary FROM contexts WHERE stale=0')}
    variant = params.get('variantId')
    allowed = {row['context_key'] for row in db.execute('SELECT context_key FROM membership WHERE variant=?', (variant,))} if variant else set(contexts)
    scope = ' AND f.context_key IN (SELECT context_key FROM membership WHERE variant=?)' if variant else ''
    scope_values = (variant,) if variant else ()
    def describe_contexts(keys):
        return {'contexts': [{name: contexts[key].get(name) for name in ('contextKey', 'translationUnit', 'architecture', 'compilation', 'analysis')} for key in keys[:20]],
                'contextCount': len(keys), 'contextsTruncated': len(keys) > 20}
    if kind == 'types':
        term = params.get('name', '').replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')
        rows = db.execute("SELECT DISTINCT r.* FROM records r JOIN membership m ON m.variant=r.variant JOIN contexts c ON c.key=m.context_key WHERE c.stale=0 AND r.search_name LIKE ? ESCAPE '\\' ORDER BY r.name LIMIT ?", ('%'+term+'%', limit)).fetchall()
        output = []
        for row in rows:
            record = unpack(row['body'])
            matching = [item['context_key'] for item in db.execute('SELECT context_key FROM membership WHERE variant=?', (row['variant'],)) if item['context_key'] in contexts]
            output.append({'variantId': row['variant'], **record, **describe_contexts(matching)})
    elif kind == 'reverse':
        rows = db.execute('SELECT f.owner_variant,f.field_id,f.field_name,f.kind,r.body FROM field_refs f JOIN records r ON r.variant=f.owner_variant JOIN contexts c ON c.key=f.context_key WHERE c.stale=0 AND f.target_usr=?' + scope + ' GROUP BY f.owner_variant,f.field_id LIMIT ?', (params.get('usr', ''), *scope_values, limit)).fetchall()
        output = []
        for row in rows:
            keys = db.execute('SELECT DISTINCT context_key FROM field_refs WHERE owner_variant=? AND field_id=? AND target_usr=?', (row['owner_variant'], row['field_id'], params.get('usr', '')))
            matching = [item['context_key'] for item in keys if item['context_key'] in contexts and item['context_key'] in allowed]
            output.append({'owner': unpack(row['body']), 'fieldId': row['field_id'], 'member': row['field_name'], 'kind': row['kind'], **describe_contexts(matching)})
    elif kind == 'functions':
        rows = db.execute('SELECT f.* FROM functions f JOIN contexts c ON c.key=f.context_key WHERE c.stale=0 AND f.usr=? AND f.definition=1 LIMIT ?', (params.get('usr', ''), limit)).fetchall()
        output = [dict(row) for row in rows]
    elif kind in ('relations', 'flows'):
        usr, member = params.get('usr'), params.get('member')
        clause, values = [], []
        if usr: clause.append('m.owner_usr=?'); values.append(usr)
        if member: clause.append('m.member=?'); values.append(member)
        predicate = ' AND e.rowid IN (SELECT m.evidence_id FROM evidence_members m WHERE ' + ' AND '.join(clause) + ')' if clause else ''
        sql = 'SELECT e.rowid AS evidence_id,e.* FROM evidence e JOIN contexts c ON c.key=e.context_key WHERE c.stale=0'
        rows = db.execute(sql + predicate + scope.replace('f.context_key', 'e.context_key') + (' AND e.category=\'calls\'' if kind == 'flows' else '') + ' LIMIT ?', (*values, *scope_values, 12000 if kind == 'flows' else limit)).fetchall()
        def decode(rows):
            return [{'category': row['category'], 'contextKey': row['context_key'], **json.loads(row['body'])} for row in rows]
        output = decode(rows)
        if kind == 'flows':
            from kernel_analysis import trace_flows
            items, ids, visited = output, {row['evidence_id'] for row in rows}, set()
            for depth in range(8):
                frontier = {(item.get('callee') or {}).get('usr') for item in items} - visited - {None}
                if not frontier or len(items) >= 12000: break
                visited.update(frontier)
                for offset in range(0, len(frontier), 400):
                    chunk = sorted(frontier)[offset:offset+400]
                    more = db.execute(sql + " AND e.category IN ('calls','parameterAccesses') AND e.function_usr IN (" + ','.join('?' for _ in chunk) + ') LIMIT ?', (*chunk, 12000)).fetchall()
                    fresh_rows = [row for row in more if row['evidence_id'] not in ids][:max(0, 12000-len(items))]
                    ids.update(row['evidence_id'] for row in fresh_rows)
                    items.extend(decode(fresh_rows))
            output = trace_flows(items, usr, member, contexts, limit)
            traversal_limited = len(items) >= 12000
        else:
            for item in output:
                target = item.get('target') or item.get('callee')
                if not target or not target.get('usr'): continue
                definitions = db.execute('SELECT f.* FROM functions f JOIN contexts c ON c.key=f.context_key WHERE c.stale=0 AND f.definition=1 AND f.usr=? LIMIT 50', (target['usr'],))
                item['targetDefinitions'] = [{**dict(row), 'architecture': contexts[row['context_key']]['architecture'],
                                              'compilation': contexts[row['context_key']]['compilation']} for row in definitions]
    else:
        raise ParseError('Unknown index query type.')
    return {'ok': True, 'results': output, 'coverage': {'freshContexts': len(contexts), 'staleContexts': db.execute('SELECT count(*) FROM contexts WHERE stale=1').fetchone()[0],
            'relationshipContexts': db.execute('SELECT count(*) FROM contexts WHERE stale=0 AND analysis=1').fetchone()[0],
            'traversalLimited': locals().get('traversal_limited', False)}, 'limit': limit, 'possiblyTruncated': len(output) >= limit}


def handle_index_request(method, params, session):
    with closing(connect(params['indexPath'])) as db, db:
        if method == 'index':
            return index_context(db, params, session)
        if method == 'queryIndex':
            return query(db, params)
        if method == 'indexStatus':
            refresh(db)
            return {'ok': True, 'contexts': [dict(row) for row in db.execute('SELECT key,summary,stale FROM contexts')],
                    'records': db.execute('SELECT count(*) FROM records').fetchone()[0]}
        if method == 'pruneIndex':
            db.execute('CREATE TEMP TABLE active_keys(key TEXT PRIMARY KEY)')
            db.executemany('INSERT INTO active_keys VALUES(?)', [(key,) for key in params['keys']])
            db.execute('DELETE FROM contexts WHERE database_path=? AND NOT EXISTS(SELECT 1 FROM active_keys a WHERE a.key=contexts.key)', (params['databasePath'],))
            db.execute('DELETE FROM records WHERE NOT EXISTS(SELECT 1 FROM membership m WHERE m.variant=records.variant)')
            return {'ok': True}
        if method == 'invalidateIndex':
            for row in db.execute('SELECT key,summary FROM contexts').fetchall():
                summary = json.loads(row['summary']); summary['force'] = True
                db.execute('UPDATE contexts SET stale=1,summary=? WHERE key=?', (encoded(summary), row['key']))
            return {'ok': True}
        raise ParseError('Unknown backend request.')
