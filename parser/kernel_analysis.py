"""Source-backed kernel relations and bounded, direct-argument member flows.

These are static source facts, not assertions about runtime pointer values or
which conditional branch executes. Macro ownership requires a verified member.
"""
import hashlib
import re


def analyze_kernel(c, tu, scope_files, add_record, record_id, location, limit=12000):
    scope_files = set(scope_files)
    result = {'scopeFiles': sorted(scope_files), 'ownership': [], 'callbacks': [],
              'accesses': [], 'calls': [], 'parameterAccesses': [], 'unresolved': [],
              'truncated': False, 'evidenceLimit': limit,
              'limitations': ['Coverage is limited to source files in scopeFiles. Missing header inline functions or translation units do not imply that no accesses exist.',
                              'Cross-function tracing covers direct argument forwarding and direct dereferences, up to eight levels. It does not prove general aliasing or path reachability.',
                              'Ordinary member accesses inside macro expansions are not confirmed results. Callback bindings describe static assignments, not runtime call targets.']}
    seen, count = set(), 0
    sources = {}
    array_kinds = {c.TypeKind.CONSTANTARRAY, c.TypeKind.INCOMPLETEARRAY, c.TypeKind.VARIABLEARRAY}
    wrappers = {c.CursorKind.UNEXPOSED_EXPR, c.CursorKind.PAREN_EXPR, c.CursorKind.CSTYLE_CAST_EXPR}
    assignment_kinds = {c.CursorKind.BINARY_OPERATOR, c.CursorKind.COMPOUND_ASSIGNMENT_OPERATOR}

    def local(cursor):
        point = location(cursor)
        return point and point['file'] in scope_files

    def text(cursor):
        file = cursor.extent.start.file
        if not file: return ''
        path = str(file)
        if path not in sources:
            # get_tokens preserves the actual unsaved translation-unit buffer.
            sources[path] = None
        return ' '.join(token.spelling for token in cursor.get_tokens())[:1000]

    def emit(category, value):
        nonlocal count
        key = (category, str(value))
        if key in seen: return
        seen.add(key)
        if count >= limit:
            result['truncated'] = True
            return
        result[category].append(value); count += 1

    def unwrap(cursor):
        while cursor.kind in wrappers:
            children = list(cursor.get_children())
            if len(children) != 1: break
            cursor = children[0]
        return cursor

    def record_type(value):
        value = value.get_canonical()
        while value.kind == c.TypeKind.POINTER or value.kind in array_kinds:
            value = (value.get_pointee() if value.kind == c.TypeKind.POINTER else value.element_type).get_canonical()
        if value.kind != c.TypeKind.RECORD: return None
        declaration = value.get_declaration()
        return declaration.get_definition() or declaration

    def function_info(cursor):
        definition = cursor.get_definition() or cursor
        return {'usr': cursor.get_usr(), 'name': cursor.spelling, 'source': location(definition)}

    def field_info(field):
        if not field or field.kind != c.CursorKind.FIELD_DECL: return None
        owner = field.semantic_parent
        if owner.kind not in (c.CursorKind.STRUCT_DECL, c.CursorKind.UNION_DECL): return None
        owner_id = add_record(owner)
        fields = list(owner.type.get_fields())
        index = next((i for i, value in enumerate(fields) if value == field), None)
        if index is None: return None
        return {'ownerStructId': owner_id, 'ownerName': owner.spelling,
                'fieldId': f'field:{index}:{field.location.offset}', 'member': field.spelling,
                'type': field.type.spelling, 'source': location(field)}

    def descendants(cursor):
        stack = [cursor]
        while stack:
            node = stack.pop()
            yield node
            stack.extend(reversed(list(node.get_children())))

    def operator(node):
        children = list(node.get_children())
        tokens = list(node.get_tokens())
        if node.kind in assignment_kinds and len(children) >= 2:
            left, right = children[0].extent.end.offset, children[1].extent.start.offset
            return ''.join(token.spelling for token in tokens if left <= token.extent.start.offset < right)
        if node.kind == c.CursorKind.UNARY_OPERATOR:
            return next((token.spelling for token in tokens if token.spelling in ('++', '--', '&', '*', '+', '-', '!', '~')), '')
        return ''

    def access_mode(cursor, parents):
        current = cursor
        for parent, child_index in reversed(parents):
            if parent.kind in wrappers:
                current = parent; continue
            if parent.kind == c.CursorKind.MEMBER_REF_EXPR:
                return 'read' if current.type.get_canonical().kind == c.TypeKind.POINTER else 'address'
            if parent.kind == c.CursorKind.ARRAY_SUBSCRIPT_EXPR and child_index == 0:
                current = parent; continue
            if parent.kind == c.CursorKind.UNARY_OPERATOR:
                op = operator(parent)
                if op in ('++', '--'): return 'read-write'
                if op == '&': return 'address'
                if op == '*': return 'read'
            if parent.kind in assignment_kinds:
                op = operator(parent)
                if child_index == 0 and op in ('=', '+=', '-=', '*=', '/=', '%=', '<<=', '>>=', '&=', '|=', '^='):
                    return 'write' if op == '=' else 'read-write'
                return 'read'
            if parent.kind == c.CursorKind.CXX_UNARY_EXPR:
                return 'type-only'
            return 'read'
        return 'read'

    def callback(field, value, source, mechanism, function):
        info = field_info(field)
        if not info: return
        canonical = field.type.get_canonical()
        if canonical.kind != c.TypeKind.POINTER or canonical.get_pointee().get_canonical().kind not in (c.TypeKind.FUNCTIONPROTO, c.TypeKind.FUNCTIONNOPROTO): return
        nodes = list(descendants(value))
        functions = {node.referenced.get_usr(): node.referenced for node in nodes
                     if node.kind == c.CursorKind.DECL_REF_EXPR and node.referenced and node.referenced.kind == c.CursorKind.FUNCTION_DECL}
        if any(node.kind == c.CursorKind.CALL_EXPR for node in nodes):
            emit('unresolved', {'kind': 'callback-factory', **info, 'source': source,
                 'expression': text(value), 'reason': 'The assignment comes from a function return value; the runtime callback target cannot be confirmed.'})
            return
        for target in functions.values():
            emit('callbacks', {**info, 'target': function_info(target), 'source': source,
                 'mechanism': mechanism, 'function': function, 'expression': text(value),
                 'confidence': 'confirmed' if len(functions) == 1 else 'candidate'})

    # Only active macro invocations are emitted by the preprocessing record.
    macros = [cursor for cursor in tu.cursor.get_children() if cursor.kind == c.CursorKind.MACRO_INSTANTIATION and local(cursor)]
    macro_ranges = {(location(cursor)['file'], cursor.extent.start.offset, cursor.extent.end.offset) for cursor in macros}
    declarations = {}
    local_variables = []
    for cursor in tu.cursor.get_children():
        if cursor.kind in (c.CursorKind.STRUCT_DECL, c.CursorKind.UNION_DECL) and cursor.is_definition():
            declarations.setdefault(f'{"union" if cursor.kind == c.CursorKind.UNION_DECL else "struct"} {cursor.spelling}', []).append(cursor)
        elif cursor.kind == c.CursorKind.TYPEDEF_DECL:
            declaration = record_type(cursor.underlying_typedef_type)
            if declaration: declarations.setdefault(cursor.spelling, []).append(declaration)

    def split_arguments(tokens):
        groups, group, level = [], [], 0
        for token in tokens:
            if token.spelling in ('(', '[', '{'): level += 1
            if token.spelling in (')', ']', '}'): level -= 1
            if token.spelling == ',' and level == 0: groups.append(group); group = []
            else: group.append(token)
        if group: groups.append(group)
        return groups

    def initializer(cursor, function):
        owner = record_type(cursor.type)
        if not owner: return
        fields = {field.spelling: field for field in owner.type.get_fields()}
        for child in cursor.get_children():
            tokens = list(child.get_tokens())
            # Designated initializers expose a MEMBER_REF cursor in libclang.
            designators = [node for node in child.get_children() if node.kind == c.CursorKind.MEMBER_REF and node.referenced]
            if designators:
                field = designators[-1].referenced
                callback(field, child, location(child), 'designated-initializer', function)
            elif len(tokens) >= 3 and tokens[0].spelling == '.' and tokens[1].spelling in fields:
                callback(fields[tokens[1].spelling], child, location(child), 'designated-initializer', function)
        # Positional fields are resolved from Clang's normalized initializer order.
        children = list(cursor.get_children())
        if children and not any(node.kind == c.CursorKind.MEMBER_REF for child in children for node in child.get_children()):
            for field, child in zip(owner.type.get_fields(), children): callback(field, child, location(child), 'positional-initializer', function)

    def visit(cursor, parents=(), function=None, parameters=None):
        if not local(cursor): return
        if cursor.kind == c.CursorKind.FUNCTION_DECL:
            function = function_info(cursor)
            parameters = {value.get_usr(): index for index, value in enumerate(cursor.get_arguments())}
        parameters = parameters or {}
        if cursor.kind in (c.CursorKind.STRUCT_DECL, c.CursorKind.UNION_DECL) and cursor.is_definition():
            declarations.setdefault(f'{"union" if cursor.kind == c.CursorKind.UNION_DECL else "struct"} {cursor.spelling}', []).append(cursor)
        if cursor.kind == c.CursorKind.VAR_DECL:
            owner = record_type(cursor.type)
            if owner: local_variables.append((cursor, owner, function))
        extent = (location(cursor)['file'], cursor.extent.start.offset, cursor.extent.end.offset)
        if extent in macro_ranges and cursor.kind != c.CursorKind.MACRO_INSTANTIATION:
            return  # expanded macro internals are not original-source accesses
        if cursor.kind == c.CursorKind.INIT_LIST_EXPR: initializer(cursor, function)
        if cursor.kind == c.CursorKind.MEMBER_REF_EXPR:
            field = field_info(cursor.referenced)
            if field: emit('accesses', {**field, 'source': location(cursor), 'mode': access_mode(cursor, parents),
                                      'expression': text(cursor), 'function': function, 'confidence': 'confirmed'})
        if cursor.kind in assignment_kinds:
            children = list(cursor.get_children())
            if len(children) >= 2 and operator(cursor) == '=':
                lhs = unwrap(children[0])
                if lhs.kind == c.CursorKind.MEMBER_REF_EXPR and lhs.referenced:
                    callback(lhs.referenced, children[1], location(cursor), 'assignment', function)
        if cursor.kind == c.CursorKind.UNARY_OPERATOR and operator(cursor) == '*':
            children = list(cursor.get_children())
            operand = unwrap(children[0]) if children else None
            refs = [operand.referenced] if operand and operand.kind == c.CursorKind.DECL_REF_EXPR and operand.referenced and operand.referenced.get_usr() in parameters else []
            if len(refs) == 1:
                emit('parameterAccesses', {'function': function, 'parameterIndex': parameters[refs[0].get_usr()],
                     'mode': access_mode(cursor, parents), 'source': location(cursor), 'confidence': 'confirmed'})
        if cursor.kind == c.CursorKind.CALL_EXPR and function:
            target = cursor.referenced
            if target and target.kind == c.CursorKind.FUNCTION_DECL:
                formal = list(target.get_arguments())
                for index, argument in enumerate(cursor.get_arguments()):
                    fields = [field_info(node.referenced) for node in descendants(argument) if node.kind == c.CursorKind.MEMBER_REF_EXPR and node.referenced]
                    fields = [field for field in fields if field]
                    forwarded = unwrap(argument)
                    origin_parameters = [parameters[forwarded.referenced.get_usr()]] if forwarded.kind == c.CursorKind.DECL_REF_EXPR and forwarded.referenced and forwarded.referenced.get_usr() in parameters else []
                    record = record_type(argument.type)
                    if fields or origin_parameters or record:
                        emit('calls', {'function': function, 'callee': function_info(target), 'parameterIndex': index,
                             'parameterName': formal[index].spelling if index < len(formal) else '<vararg>',
                             'fields': fields, 'originParameters': origin_parameters,
                             'argumentStructId': add_record(record) if record else None, 'argumentType': argument.type.spelling,
                             'argumentAddress': argument.kind == c.CursorKind.UNARY_OPERATOR and operator(argument) == '&',
                             'expression': text(argument), 'source': location(argument), 'confidence': 'confirmed'})
            elif target and target.kind == c.CursorKind.FIELD_DECL:
                field = field_info(target)
                if field: emit('calls', {**field, 'kind': 'indirect-callback-call', 'function': function,
                                        'source': location(cursor), 'expression': text(cursor), 'confidence': 'candidate'})
        for index, child in enumerate(cursor.get_children()): visit(child, (*parents, (cursor, index)), function, parameters)

    for cursor in tu.cursor.get_children():
        if cursor.kind != c.CursorKind.MACRO_INSTANTIATION: visit(cursor)

    for macro in macros:
        name = macro.spelling
        explicit = name in ('container_of', 'container_of_const', 'list_entry', 'list_first_entry', 'list_last_entry', 'list_first_entry_or_null', 'hlist_entry', 'hlist_entry_safe')
        implicit = name in ('list_for_each_entry', 'list_for_each_entry_safe', 'hlist_for_each_entry', 'timer_container_of', 'from_timer')
        if not (explicit or implicit): continue
        tokens = list(macro.get_tokens())
        if len(tokens) < 4: continue
        args = split_arguments(tokens[2:-1])
        if len(args) < 3: continue
        type_name = ' '.join(token.spelling for token in args[1])
        member = ''.join(token.spelling for token in args[-1])
        candidates = declarations.get(type_name, []) if explicit else []
        if implicit:
            variable = ''.join(token.spelling for token in args[0])
            candidates = [owner for declaration, owner, function in local_variables if declaration.spelling == variable
                          and declaration.location.file == macro.location.file and declaration.location.offset <= macro.location.offset
                          and (not function or ((function.get('source') or {}).get('line', 0) <= macro.location.line <= (function.get('source') or {}).get('endLine', 0)))]
        unique = {record_id(candidate): candidate for candidate in candidates}
        owner = next(iter(unique.values())) if len(unique) == 1 else None
        current, leaf = owner, None
        if current:
            for part in member.split('.'):
                leaf = next((field for field in current.type.get_fields() if field.spelling == part), None)
                if not leaf: break
                current = record_type(leaf.type)
                if not current and part != member.split('.')[-1]: leaf = None; break
        if not owner or not leaf:
            emit('unresolved', {'kind': 'ownership', 'macro': name, 'source': location(macro), 'expression': text(macro),
                               'reason': 'Cannot uniquely resolve the owner type or verify the member path.'})
            continue
        target = record_type(leaf.type)
        emit('ownership', {'kind': 'container-of' if 'container' in name or name == 'from_timer' else 'list-owner',
             'ownerStructId': add_record(owner), 'ownerName': owner.spelling, 'member': member,
             'targetStructId': add_record(target) if target else None, 'macro': name, 'source': location(macro),
             'expression': text(macro), 'confidence': 'confirmed' if explicit else 'candidate'})
    return result


def trace_flows(items, usr, member, contexts, limit=100):
    calls = [item for item in items if item['category'] == 'calls' and item.get('callee')]
    effects = [item for item in items if item['category'] == 'parameterAccesses']
    output = []
    for initial in calls:
        if not any((not usr or field.get('ownerStructId') == usr) and (not member or field.get('member') == member) for field in initial.get('fields', [])): continue
        origin_context = contexts.get(initial['contextKey'], {})
        def compatible(item):
            other = contexts.get(item['contextKey'], {})
            return (other.get('architecture') == origin_context.get('architecture')
                    and other.get('flowConfiguration') == origin_context.get('flowConfiguration')
                    and (other.get('compilation') or {}).get('configHeaders') == (origin_context.get('compilation') or {}).get('configHeaders'))
        stack = [(initial, [], set())]
        while stack and len(output) < limit:
            call, path, seen = stack.pop()
            key = (call['callee']['usr'], call['parameterIndex'])
            if key in seen or len(path) >= 8:
                output.append({'origin': initial, 'path': path, 'truncated': True, 'confidence': 'candidate'}); continue
            path = [*path, call]
            matches = [effect for effect in effects if compatible(effect) and effect.get('function', {}).get('usr') == key[0] and effect.get('parameterIndex') == key[1]]
            next_calls = [item for item in calls if compatible(item) and item.get('function', {}).get('usr') == key[0] and key[1] in item.get('originParameters', [])]
            if matches or not next_calls: output.append({'origin': initial, 'path': path, 'effects': matches,
                'effectTarget': 'field-storage' if initial.get('argumentAddress') else 'value-or-pointee', 'confidence': 'candidate', 'truncated': False})
            stack.extend((item, path, seen | {key}) for item in next_calls)
    return output[:limit]
