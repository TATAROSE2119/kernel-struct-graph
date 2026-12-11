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
      CREATE TABLE IF NOT EXISTS records(variant TEXT PRIMARY KEY, usr TEXT, name TEXT, search_name TEXT, body BLOB,
        layout_digest TEXT, anonymous_scope TEXT NOT NULL DEFAULT '');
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
    def record_columns():
        return {row['name'] for row in db.execute('PRAGMA table_info(records)')}

    with db:
        if not {'layout_digest', 'anonymous_scope'} <= record_columns():
            db.execute('BEGIN IMMEDIATE')
            columns = record_columns()
            if 'layout_digest' not in columns:
                db.execute('ALTER TABLE records ADD COLUMN layout_digest TEXT')
            if 'anonymous_scope' not in columns:
                db.execute("ALTER TABLE records ADD COLUMN anonymous_scope TEXT NOT NULL DEFAULT ''")
                rows = db.execute("SELECT variant, body FROM records WHERE name GLOB 'anonymous@*' AND layout_digest IS NOT NULL").fetchall()
                db.executemany('UPDATE records SET anonymous_scope=? WHERE variant=?',
                               ((anonymous_scope(unpack(row['body'])), row['variant']) for row in rows))
        db.execute('CREATE INDEX IF NOT EXISTS record_layout_digest ON records(name, layout_digest)')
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


def anonymous_scope(record):
    # The generated name contains a line and column but is only unique within a file.
    return ((record.get('source') or {}).get('file') or record['id']) if record['name'].startswith('anonymous@') else ''


def active_defines(arguments):
    defines = {}
    args = iter(arguments)
    for arg in args:
        if arg[:2] not in ('-D', '-U'):
            continue
        definition = next(args, '') if len(arg) == 2 else arg[2:]
        name = definition.split('=', 1)[0]
        if not name or name in ('KBUILD_BASENAME', 'KBUILD_MODNAME', '__KBUILD_MODNAME'):
            continue
        if arg.startswith('-D'):
            defines[name] = definition
        else:
            defines.pop(name, None)
    return sorted(defines.values())


def config_fingerprint(headers, architecture, defines):
    prefixes = sorted({header['sha256'][:12] for header in headers if header.get('sha256')})
    return ', '.join(prefixes) if prefixes else digest([architecture, defines])[:16]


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
    compilation = dataset.get('compilation', {})
    config = compilation.get('configHeaders', [])
    summary['activeDefines'] = active_defines(args)
    summary['configFingerprint'] = config_fingerprint(config, dataset['architecture'], summary['activeDefines'])
    summary['indexedAt'] = time.time()
    summary['databaseStamp'] = stamp(params.get('databasePath', compilation.get('database', '')))
    if snapshot_only:
        return {'ok': True, 'summary': {**summary, 'status': 'snapshot-only', 'message': 'Unsaved source buffers are present. Only the current analysis snapshot is returned; the persistent index is not updated.'}}
    inputs = list(result.get('cacheInputs', result['dependencies']))
    from clang import cindex
    compiler = shutil.which(request.get('clangPath', 'clang'))
    for file in {*snapshots.keys(), request.get('translationUnit', request['filePath']), cindex.conf.get_filename(), *([os.path.realpath(compiler)] if compiler else [])}:
        value = stamp(file)
        if value is not None:
            inputs.append({'file': file, 'mtimeNs': value[0], 'size': value[1]})
    with db:
        db.execute('INSERT OR REPLACE INTO contexts VALUES(?,?,?,?,?,0)',
                   (key, params.get('databasePath', compilation.get('database', '')), encoded(summary), encoded(inputs), int(relationships)))
        for record in dataset['structs']:
            variant = digest([record, dataset['architecture'], config])
            db.execute('INSERT OR IGNORE INTO records(variant,usr,name,search_name,body,layout_digest,anonymous_scope) VALUES(?,?,?,?,?,?,?)',
                       (variant, record['id'], record['name'], ' '.join([record['name'], *record.get('aliases', [])]),
                        zlib.compress(encoded(record).encode()), record.get('layoutDigest'), anonymous_scope(record)))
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


_COMPLETE_OCCURRENCES = '''
    FROM records r JOIN membership m ON m.variant=r.variant
    JOIN contexts c ON c.key=m.context_key WHERE c.stale=0 AND r.layout_digest IS NOT NULL
'''


def _group_complete_records(db, rows, contexts):
    groups, decoded = {}, {}
    for row in rows:
        name, layout, variant_id, context_key = row['name'], row['layout_digest'], row['variant'], row['context_key']
        variants = groups.setdefault((name, row['anonymous_scope']), {})
        if variant_id not in decoded:
            body = db.execute('SELECT body FROM records WHERE variant=?', (variant_id,)).fetchone()['body']
            decoded[variant_id] = unpack(body)
        record = decoded[variant_id]
        source = record.get('source')
        if layout not in variants:
            variant = {key: record[key] for key in ('recordKind', 'sizeBits', 'alignBits', 'fields', 'source') if key in record}
            for key in ('size', 'align'):
                if key + 'Bits' in variant:
                    variant[key + 'Bytes'] = variant[key + 'Bits'] // 8
            variants[layout] = {**variant, 'layoutDigest': layout, 'variantId': variant_id, 'occurrences': []}
        context = contexts[context_key]
        occurrence = {'tuPath': context['translationUnit'], 'contextKey': context_key,
                      'architecture': context['architecture']}
        if isinstance(context.get('configFingerprint'), str):
            occurrence['configFingerprint'] = context['configFingerprint']
        if source:
            occurrence['definedAt'] = source
        if 'activeDefines' in context:
            occurrence['activeDefines'] = context['activeDefines']
        variants[layout]['occurrences'].append(occurrence)
    return [{'name': name, 'hasConflict': len(variants) > 1, 'variants': list(variants.values()),
             **({'anonymousScope': scope} if scope else {})}
            for (name, scope), variants in sorted(groups.items())]


def _conflicts(db, params, contexts, limit):
    only_conflicts = params.get('onlyConflicts', True)
    names = params.get('names')
    truncated = False
    select = 'SELECT r.name, r.anonymous_scope, r.layout_digest, r.variant, m.context_key' + _COMPLETE_OCCURRENCES
    order = ' ORDER BY r.name, r.anonymous_scope, r.layout_digest, m.context_key, r.variant'
    if names is None:
        term = params.get('name', '').replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')
        groups_query = ('SELECT r.name, r.anonymous_scope' + _COMPLETE_OCCURRENCES
                        + " AND r.name LIKE ? ESCAPE '\\' GROUP BY r.name, r.anonymous_scope")
        if only_conflicts:
            groups_query += ' HAVING count(DISTINCT r.layout_digest)>1'
        keys = db.execute(groups_query + ' ORDER BY r.name, r.anonymous_scope LIMIT ? OFFSET ?',
                          ('%' + term + '%', limit + 1, max(0, int(params.get('offset', 0))))).fetchall()
        truncated = len(keys) > limit
        keys = keys[:limit]
        placeholders = ','.join('(?,?)' for _ in keys)
        values = [value for row in keys for value in row]
        rows = db.execute(select + f' AND (r.name,r.anonymous_scope) IN (VALUES {placeholders})' + order, values) if keys else []
    else:
        names = sorted(set(names))
        rows = []
        for start in range(0, len(names), 400):
            chunk = names[start:start + 400]
            placeholders = ','.join('?' for _ in chunk)
            rows.extend(db.execute(select + f' AND r.name IN ({placeholders})' + order, chunk))
    groups = _group_complete_records(db, rows, contexts)
    return [group for group in groups if group['hasConflict'] or not only_conflicts], truncated


def _extra_structs(db, root, context_key):
    records = {root['id']: root}
    scanned = set()
    queue = [(root, True)]
    while queue:
        owner, include_pointers = queue.pop()
        key = (owner['id'], include_pointers)
        if key in scanned:
            continue
        scanned.add(key)
        for field in owner['fields']:
            target = field.get('targetStructId')
            relation = field.get('relationKind')
            if not target or (relation != 'embedded' and not (include_pointers and relation == 'pointer')):
                continue
            if target not in records:
                row = db.execute('SELECT r.body FROM records r JOIN membership m ON m.variant=r.variant '
                                 'WHERE r.usr=? AND m.context_key=? LIMIT 1', (target, context_key)).fetchone()
                if not row:
                    continue
                records[target] = unpack(row['body'])
            queue.append((records[target], include_pointers and relation == 'embedded'))
    return [record for record_id, record in records.items() if record_id != root['id']]


def _resolve(db, params, contexts):
    def candidates(column, value, scope=None):
        if not value:
            return []
        scope_clause = ' AND r.anonymous_scope=?' if scope is not None else ''
        values = (value, scope) if scope is not None else (value,)
        rows = db.execute('SELECT r.*, m.context_key' + _COMPLETE_OCCURRENCES + f' AND r.{column}=?' + scope_clause
                          + ' ORDER BY r.name, r.layout_digest, m.context_key, r.variant', values)
        if kind is None:
            return list(rows)
        return [row for row in rows if unpack(row['body']).get('recordKind') == kind]

    name, usr = params.get('name'), params.get('usr')
    kind = params.get('recordKind')
    scope = params.get('anonymousScope')
    if (name or '').startswith('anonymous@') and scope is None and usr:
        rows = candidates('usr', usr)
    else:
        rows = candidates('name', name, scope) or candidates('usr', usr, scope)
    if name and (name.startswith('anonymous@') or scope is not None):
        rows = [row for row in rows if row['name'] == name]
    empty = {'resolved': None, 'extraStructs': [], 'group': None}
    if not rows:
        return empty

    architecture = params.get('architecture')
    fingerprint = params.get('configFingerprint')
    headers = params.get('configHeaders') or []
    arguments = params.get('compileArgs')
    if fingerprint is None and (headers or (architecture is not None and arguments is not None)):
        fingerprint = config_fingerprint(headers, architecture, active_defines(arguments or []))
    current_tu = params.get('currentTu')
    current_dir = Path(os.path.normcase(os.path.normpath(current_tu))).parent.parts if current_tu else ()

    def rank(row):
        context = contexts[row['context_key']]
        candidate_dir = Path(os.path.normcase(context['translationUnit'])).parent.parts
        depth = 0
        for left, right in zip(current_dir, candidate_dir):
            if left != right:
                break
            depth += 1
        return (fingerprint is not None and context.get('configFingerprint') == fingerprint,
                architecture is not None and context['architecture'] == architecture,
                depth, context.get('indexedAt', 0))

    layout = params.get('layoutDigest')
    matching = [row for row in rows if not layout or row['layout_digest'] == layout]
    groups = {(row['name'], row['anonymous_scope']) for row in matching or rows}
    if len(groups) > 1 and any(scope for _, scope in groups):
        return empty
    winner = max(matching or rows, key=rank)
    group_name, group_scope = winner['name'], winner['anonymous_scope']
    group_rows = (candidates('name', group_name, group_scope) if group_scope
                  else [row for row in rows if row['name'] == group_name and not row['anonymous_scope']])
    group = _group_complete_records(db, group_rows, contexts)[0]
    if not matching:
        return {**empty, 'group': group}
    context = contexts[winner['context_key']]
    record = unpack(winner['body'])
    source = record.get('source') or {}
    origin = {'kind': 'workspace-index', 'sourceTu': context['translationUnit'],
              'headerFile': source.get('file', context['translationUnit']),
              'candidateCount': len(group_rows)}
    if isinstance(context.get('configFingerprint'), str):
        origin['configFingerprint'] = context['configFingerprint']
    return {'resolved': {**record, 'resolvedOrigin': origin, 'layoutVariants': group['variants'],
                         'hasConflict': group['hasConflict']},
            'extraStructs': _extra_structs(db, record, winner['context_key']), 'group': group, 'contextKey': winner['context_key']}


def _coverage(db, contexts, traversal_limited=False):
    return {'freshContexts': len(contexts), 'staleContexts': db.execute('SELECT count(*) FROM contexts WHERE stale=1').fetchone()[0],
            'relationshipContexts': db.execute('SELECT count(*) FROM contexts WHERE stale=0 AND analysis=1').fetchone()[0],
            'traversalLimited': traversal_limited}


def query(db, params):
    refresh(db)
    db.execute('BEGIN')
    kind = params.get('kind', 'types')
    limit = min(200, max(1, int(params.get('limit', 100))))
    contexts = {row['key']: json.loads(row['summary']) for row in db.execute('SELECT key,summary FROM contexts WHERE stale=0')}
    if kind == 'resolve':
        return {'ok': True, **_resolve(db, params, contexts), 'coverage': _coverage(db, contexts)}
    if kind == 'conflicts':
        groups, truncated = _conflicts(db, params, contexts, limit)
        return {'ok': True, 'results': groups, 'coverage': _coverage(db, contexts), 'limit': limit,
                'possiblyTruncated': truncated}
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
    return {'ok': True, 'results': output, 'coverage': _coverage(db, contexts, locals().get('traversal_limited', False)),
            'limit': limit, 'possiblyTruncated': len(output) >= limit}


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
