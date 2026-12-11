#!/usr/bin/env python3
"""Read one JSON request from stdin; emit compiler-derived C record data as JSON.

Function bodies are read on demand to resolve a source selection. This module
never compiles, links or runs the input.
All offsets and sizes in the public model are expressed in bits.
"""

import ctypes
import hashlib
import json
import os
import re
from pathlib import Path
import sys
import subprocess
from functools import lru_cache
from analysis_session import AnalysisSession
from runtime_support import sdk_arguments, target_argument


class ParseError(Exception):
    def __init__(self, message, diagnostics=None):
        super().__init__(message)
        self.diagnostics = diagnostics or []


@lru_cache(maxsize=4096)
def canonical_path(filename):
    return str(Path(filename).resolve())


def location(cursor):
    loc = cursor.location
    if not loc.file:
        return None
    return {"file": canonical_path(loc.file.name), "line": loc.line,
            "column": loc.column, "endLine": cursor.extent.end.line}


def known_bits(byte_count):
    return byte_count * 8 if byte_count >= 0 else None


def compute_layout_digest(record, records_by_id=None):
    if record.get("incomplete"):
        return None

    records_by_id = records_by_id or {}

    def fields_at(owner, base_offset, ancestors):
        for field in owner.get("fields", []):
            offset = field.get("offsetBits")
            absolute = base_offset + offset if base_offset is not None and offset is not None else None
            target_id = field.get("targetStructId")
            target = records_by_id.get(target_id)
            if (field["name"].startswith("<anonymous ") and field.get("relationKind") == "embedded"
                    and target and not target.get("incomplete") and target_id not in ancestors):
                yield from fields_at(target, absolute, ancestors | {target_id})
                continue
            spelling = field.get("canonicalType") or field["type"]
            # Clang includes source coordinates in spellings for unnamed types.
            spelling = re.sub(r"(\((?:anonymous|unnamed)[^()]*?) at [^\n]*?:\d+:\d+\)", r"\1)", spelling)
            yield {"name": field["name"], "canonicalType": spelling,
                   "offsetBytes": absolute // 8 if absolute is not None else None,
                   "bitOffset": absolute % 8 if absolute is not None else None,
                   "bitWidth": field.get("sizeBits")}

    def bytes_from_bits(key):
        bits = record.get(key)
        return bits // 8 if bits is not None else None

    payload = {"kind": record.get("recordKind"), "sizeBytes": bytes_from_bits("sizeBits"),
               "alignBytes": bytes_from_bits("alignBits"),
               "fields": list(fields_at(record, 0, {record.get("id")}))}
    return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:16]


def checked_diagnostics(c, tu):
    severity = {c.Diagnostic.Note: "note", c.Diagnostic.Warning: "warning",
                c.Diagnostic.Error: "error", c.Diagnostic.Fatal: "fatal"}
    diagnostics = []
    for diagnostic in tu.diagnostics:
        entry = {"severity": severity.get(diagnostic.severity, "note"), "message": diagnostic.spelling}
        if diagnostic.location.file:
            entry["source"] = {"file": canonical_path(diagnostic.location.file.name),
                               "line": diagnostic.location.line, "column": diagnostic.location.column}
        diagnostics.append(entry)
    errors = [item for item in diagnostics if item["severity"] in ("error", "fatal")]
    if errors:
        raise ParseError("Clang parsing failed: " + errors[0]["message"] + ". Check the source, -I, -D, language standard, and target architecture.", diagnostics)
    return diagnostics


def target_information(cindex, tu):
    # libclang 18's Python wrapper omits these stable C APIs. Register their
    # signatures explicitly against the same library used for the translation unit.
    lib = cindex.conf.lib
    lib.clang_getTranslationUnitTargetInfo.argtypes = [cindex.TranslationUnit]
    lib.clang_getTranslationUnitTargetInfo.restype = ctypes.c_void_p
    lib.clang_TargetInfo_getTriple.argtypes = [ctypes.c_void_p]
    lib.clang_TargetInfo_getTriple.restype = cindex._CXString
    lib.clang_TargetInfo_getTriple.errcheck = cindex._CXString.from_result
    lib.clang_TargetInfo_getPointerWidth.argtypes = [ctypes.c_void_p]
    lib.clang_TargetInfo_getPointerWidth.restype = ctypes.c_int
    lib.clang_TargetInfo_dispose.argtypes = [ctypes.c_void_p]
    lib.clang_TargetInfo_dispose.restype = None
    lib.clang_getClangVersion.argtypes = []
    lib.clang_getClangVersion.restype = cindex._CXString
    lib.clang_getClangVersion.errcheck = cindex._CXString.from_result
    info = lib.clang_getTranslationUnitTargetInfo(tu)
    if not info:
        raise ParseError("Clang did not return target architecture information.")
    try:
        return (lib.clang_TargetInfo_getTriple(info), lib.clang_TargetInfo_getPointerWidth(info),
                lib.clang_getClangVersion())
    finally:
        lib.clang_TargetInfo_dispose(info)


def analyze(request, session=None):
    try:
        from clang import cindex as c
    except ImportError as error:
        raise ParseError("The libclang Python bindings are missing. Install parser/requirements.txt using the configured Python interpreter.") from error

    session = session or AnalysisSession()
    try:
        session.configure(c, request.get("libclangPath"))
    except Exception as error:
        raise ParseError(f"Cannot load libclang: {error}") from error

    file_path = str(Path(request["filePath"]).resolve())
    translation_unit = os.path.abspath(request.get("translationUnit", file_path))
    arguments = list(request.get("arguments", ["-x", "c", "-std=gnu11"]))
    kernel = any(re.match(r'^-D__KERNEL__(?:=|$)', arg) or (arg == '-D' and index + 1 < len(arguments) and re.match(r'^__KERNEL__(?:=|$)', arguments[index + 1])) for index, arg in enumerate(arguments))
    if kernel and not target_argument(arguments):
        raise ParseError('Kernel analysis requires an explicit target architecture. Set --target through the compilation database or kernelStructGraph.clangArgs to avoid using the host ABI.')
    arguments.extend(sdk_arguments(arguments))
    # The PyPI libclang wheel ships the shared library, but no builtin C headers.
    # Ask the configured driver for them instead of hardcoding an installation path.
    if not any(arg == "-resource-dir" or arg.startswith("-resource-dir=") for arg in arguments):
        try:
            resource_dir = subprocess.check_output([request.get("clangPath", "clang"), "-print-resource-dir"], text=True, timeout=5).strip()
        except (OSError, subprocess.SubprocessError) as error:
            raise ParseError("No usable Clang driver was found. Install clang or configure kernelStructGraph.clangPath.") from error
        if not Path(resource_dir).is_dir():
            raise ParseError("The Clang builtin headers directory does not exist. Check clangPath or set -resource-dir explicitly.")
        arguments.append(f"-resource-dir={resource_dir}")
    unsaved = {str(Path(item["filePath"]).resolve()): item["content"] for item in request.get("unsavedFiles", [])}
    if "content" in request:
        unsaved[file_path] = request["content"]
        if str(Path(translation_unit).resolve()) == file_path:
            unsaved[translation_unit] = request["content"]
    try:
        arguments, omitted_arguments = session.compatible_arguments(arguments)
        declaration_entry = session.translation_unit(translation_unit, arguments, unsaved, c.TranslationUnit.PARSE_SKIP_FUNCTION_BODIES)
        tu = declaration_entry['tu']
    except c.TranslationUnitLoadError as error:
        raise ParseError("Clang could not create a translation unit. Check the file path and compiler arguments.") from error

    diagnostics = checked_diagnostics(c, tu)

    triple, pointer_width, version = target_information(c, tu)
    record_kinds = {c.CursorKind.STRUCT_DECL, c.CursorKind.UNION_DECL}
    array_kinds = {c.TypeKind.CONSTANTARRAY, c.TypeKind.INCOMPLETEARRAY, c.TypeKind.VARIABLEARRAY}
    function_kinds = {c.TypeKind.FUNCTIONPROTO, c.TypeKind.FUNCTIONNOPROTO}
    records = {}
    aliases = {}
    queue = []
    functions = []
    source_bytes = {path: content.encode('utf-8') for path, content in unsaved.items()}

    def function_definition(cursor):
        # Skip-function-bodies cursors lose is_definition(). Their extent ends
        # at the signature; an immediately following body is still conclusive.
        if cursor.is_definition():
            return True
        path = canonical_path(cursor.extent.end.file.name)
        if path not in source_bytes:
            source_bytes[path] = Path(path).read_bytes()
        suffix = source_bytes[path][cursor.extent.end.offset:]
        suffix = re.sub(rb'^(?:\s+|/\*.*?\*/|//[^\n]*(?:\n|$))*', b'', suffix, flags=re.S)
        return suffix.startswith(b'{')

    def record_id(cursor):
        usr = cursor.get_usr()
        if usr:
            return usr
        loc = location(cursor)
        if not loc:
            return f"builtin:{cursor.kind.name}:{cursor.type.spelling}"
        return f"record:{loc['file']}:{loc['line']}:{loc['column']}"

    def add_record(cursor):
        if cursor.kind not in record_kinds:
            return None
        definition = cursor if cursor.is_definition() else cursor.get_definition()
        if definition:
            cursor = definition
        key = record_id(cursor)
        if key not in records:
            if len(records) >= 10000:
                raise ParseError("This translation unit contains more than 10,000 record types. Choose a C file with fewer includes.")
            records[key] = cursor
            queue.append(key)
        return key

    # Discover local and user-header definitions; referenced system types are
    # added on demand below. IDs come from Clang USRs rather than type spelling.
    if declaration_entry['catalog'] is None:
        stack = list(tu.cursor.get_children())
        while stack:
            cursor = stack.pop()
            if cursor.location.is_in_system_header and (not cursor.location.file or canonical_path(cursor.location.file.name) != file_path):
                continue
            if cursor.kind in record_kinds:
                add_record(cursor)
            elif cursor.kind == c.CursorKind.FUNCTION_DECL and cursor.location.file and canonical_path(cursor.location.file.name) in (file_path, canonical_path(translation_unit)):
                functions.append({'usr': cursor.get_usr(), 'name': cursor.spelling, 'source': location(cursor), 'definition': function_definition(cursor)})
            elif cursor.kind == c.CursorKind.TYPEDEF_DECL:
                declaration = cursor.underlying_typedef_type.get_canonical().get_declaration()
                if declaration.kind in record_kinds:
                    key = record_id(declaration.get_definition() or declaration)
                    aliases.setdefault(key, []).append(cursor.spelling)
            if cursor.kind in record_kinds or cursor.kind == c.CursorKind.TYPEDEF_DECL:
                stack.extend(cursor.get_children())

    def describe_field(field, field_index):
        canonical = field.type.get_canonical()
        value = canonical
        depth = 0
        array = canonical.kind in array_kinds
        while value.kind in array_kinds or value.kind == c.TypeKind.POINTER:
            if value.kind == c.TypeKind.POINTER:
                depth += 1
                value = value.get_pointee().get_canonical()
            else:
                value = value.element_type.get_canonical()

        target = value.get_declaration() if value.kind == c.TypeKind.RECORD else None
        kind = "scalar"
        if field.is_bitfield():
            kind = "bitfield"
        elif array:
            kind = "array"
        elif depth:
            kind = "function-pointer" if value.kind in function_kinds else "pointer"
        elif target:
            kind = "union" if target.kind == c.CursorKind.UNION_DECL else "embedded"

        name = field.spelling
        if not name or (field.is_anonymous() and "(anonymous" in name):
            name = f"<anonymous {('union' if target and target.kind == c.CursorKind.UNION_DECL else 'field')} {field_index + 1}>"
        result = {"id": f"field:{field_index}:{field.location.offset}", "name": name,
                  "type": field.type.spelling, "kind": kind}
        if canonical.spelling != field.type.spelling:
            result["canonicalType"] = canonical.spelling
        offset = field.get_field_offsetof()
        if offset >= 0:
            result["offsetBits"] = offset
        size = field.get_bitfield_width() if field.is_bitfield() else known_bits(field.type.get_size())
        if canonical.kind == c.TypeKind.INCOMPLETEARRAY:
            size = 0  # C flexible array members contribute no storage to sizeof.
            result["flexibleArray"] = True
        if size is not None and size >= 0:
            result["sizeBits"] = size
        if depth:
            result["pointerDepth"] = depth
        if array:
            count = canonical.get_array_size()
            if count >= 0:
                result["arrayLength"] = count
            element_size = known_bits(canonical.element_type.get_size())
            if element_size is not None:
                result["elementSizeBits"] = element_size
        if target:
            result["targetStructId"] = add_record(target)
            result["relationKind"] = "pointer" if depth else "embedded"
        source = location(field)
        if source:
            result["source"] = source
        return result

    def describe_records():
        output = []
        while queue:
            key = queue.pop(0)
            cursor = records[key]
            name = cursor.spelling
            if not name or "(anonymous" in name or "(unnamed" in name:
                name = (aliases.get(key) or [f"anonymous@{cursor.location.line}:{cursor.location.column}"])[0]
            fields = [describe_field(field, i) for i, field in enumerate(cursor.type.get_fields())] if cursor.is_definition() else []
            record = {"id": key, "name": name, "recordKind": "union" if cursor.kind == c.CursorKind.UNION_DECL else "struct",
                      "layoutSource": "clang", "fields": fields}
            source = location(cursor)
            if source:
                record["source"] = source
            if not cursor.is_definition():
                record["incomplete"] = True
            for name, value in (("sizeBits", known_bits(cursor.type.get_size())), ("alignBits", known_bits(cursor.type.get_align()))):
                if value is not None:
                    record[name] = value
            if aliases.get(key):
                record["aliases"] = sorted(set(aliases[key]))
            output.append(record)

        return output

    if declaration_entry['catalog'] is not None:
        session.catalog_hits += 1
        cached = declaration_entry['catalog']
        records = dict(cached['records'])
        aliases = {key: list(value) for key, value in cached['aliases'].items()}
        queue.clear()
        output = list(cached['output'])
        functions = list(cached['functions'])
    else:
        output = describe_records()
        declaration_entry['catalog'] = {'records': dict(records), 'aliases': {key: list(value) for key, value in aliases.items()}, 'output': list(output), 'functions': list(functions)}

    selection = None
    semantic_tu = None
    if request.get("target") is not None:
        target = request["target"]
        offset = target.get("offsetBytes") if isinstance(target, dict) else None
        source = unsaved.get(file_path)
        if source is None:
            source = Path(file_path).read_text()
        if type(offset) is not int or not 0 <= offset < len(source.encode("utf-8")):
            raise ParseError("The cursor byte offset is outside the current source buffer.")

        def select_type(unit):
            file = unit.get_file(file_path)
            if file is None:
                return {"status": "unresolved", "message": "The current compilation context does not include the target file. Select another compile command."}
            cursor = c.Cursor.from_location(unit, c.SourceLocation.from_offset(unit, file, offset))
            supported = record_kinds | {
                c.CursorKind.TYPE_REF, c.CursorKind.TYPEDEF_DECL, c.CursorKind.VAR_DECL,
                c.CursorKind.PARM_DECL, c.CursorKind.FIELD_DECL, c.CursorKind.DECL_REF_EXPR,
                c.CursorKind.MEMBER_REF_EXPR, c.CursorKind.ARRAY_SUBSCRIPT_EXPR,
                c.CursorKind.UNARY_OPERATOR, c.CursorKind.PAREN_EXPR, c.CursorKind.UNEXPOSED_EXPR,
            }
            if cursor.kind not in supported:
                return {"status": "unresolved", "message": "Cannot resolve a struct type at this location. Place the cursor on a type, variable, or member in active code. For CONFIG-dependent code, use Analyze Current C File to select the appropriate compilation context."}
            value = cursor.type
            selected_aliases = []
            while True:
                canonical = value.get_canonical()
                if value.kind == c.TypeKind.TYPEDEF and canonical.kind == c.TypeKind.RECORD:
                    selected_aliases.append(value.get_declaration().spelling)
                if canonical.kind == c.TypeKind.POINTER:
                    value = (value if value.kind == c.TypeKind.POINTER else canonical).get_pointee()
                elif canonical.kind in array_kinds:
                    value = (value if value.kind in array_kinds else canonical).element_type
                else:
                    value = canonical
                    break
            if value.kind != c.TypeKind.RECORD:
                return {"status": "not-record", "type": cursor.type.spelling,
                        "message": f"The type at this location is {cursor.type.spelling or 'unknown'}, which does not refer to a struct or union."}
            declaration = value.get_declaration()
            definition = declaration.get_definition()
            if not definition:
                return {"status": "incomplete", "type": cursor.type.spelling,
                        "message": f"{cursor.type.spelling} only has a forward declaration; its complete definition is missing from the current compilation context."}
            key = add_record(definition)
            # Preserve a local typedef's name for anonymous records selected
            # inside a function, without walking every other function body.
            aliases.setdefault(key, []).extend(selected_aliases)
            return {"status": "resolved", "structId": key, "spelling": cursor.spelling,
                    "type": cursor.type.spelling, "source": location(cursor)}

        selection = select_type(tu)
        if selection["status"] == "unresolved":
            # The declaration-only TU skips references inside bodies. Reuse the
            # same flags and unsaved buffers, reading bodies only when needed.
            try:
                semantic_entry = session.translation_unit(translation_unit, arguments, unsaved,
                    c.TranslationUnit.PARSE_DETAILED_PROCESSING_RECORD if (request.get('analysis') or {}).get('relationships') else 0)
                semantic_tu = semantic_entry['tu']
            except c.TranslationUnitLoadError as error:
                raise ParseError("Clang could not read the function body to resolve the type at the cursor.") from error
            diagnostics = checked_diagnostics(c, semantic_tu)
            selection = select_type(semantic_tu)

    analysis = None
    if (request.get('analysis') or {}).get('relationships'):
        if semantic_tu is None:
            semantic_entry = session.translation_unit(translation_unit, arguments, unsaved, c.TranslationUnit.PARSE_DETAILED_PROCESSING_RECORD)
            semantic_tu = semantic_entry['tu']
            diagnostics = checked_diagnostics(c, semantic_tu)
        from kernel_analysis import analyze_kernel
        analysis = analyze_kernel(c, semantic_tu, [file_path, canonical_path(translation_unit)], add_record, record_id, location)
    if omitted_arguments:
        diagnostics.append({'severity': 'note', 'message':
            'Omitted compiler options under record-analysis compatibility rules: ' + ', '.join(omitted_arguments)})
    driver_query = (request.get('compilation') or {}).get('driverQuery') or {}
    user_removed = (request.get('compilation') or {}).get('userRemovedArguments') or []
    if user_removed:
        diagnostics.append({'severity': 'warning', 'message':
            'Compiler options removed by user configuration: ' + ', '.join(user_removed)
            + '. Parsing and structure layouts may differ from the build; binary layout equivalence has not been verified.'})
    if driver_query.get('status') == 'queried':
        diagnostics.append({'severity': 'note', 'message':
            'Queried compiler ' + driver_query['compiler'] + ' (default target: ' + driver_query['target']
            + '). Project target/ABI options remain in effect. Compiler-specific extensions and macros are not emulated; '
            'use matching DWARF/BTF to verify binary layouts.'})
    elif driver_query.get('status') == 'not-allowed':
        diagnostics.append({'severity': 'note', 'message':
            'Compiler defaults were not queried: this compiler is not listed in kernelStructGraph.queryDrivers.'})
    output.extend(describe_records())
    records_by_id = {item["id"]: item for item in output}
    output = [{**item, "layoutDigest": compute_layout_digest(item, records_by_id)}
              if not item.get("incomplete") else item for item in output]

    output.sort(key=lambda item: ((item.get("source") or {}).get("file") != file_path,
                                 (item.get("source") or {}).get("file", ""),
                                 (item.get("source") or {}).get("line", 0),
                                 (item.get("source") or {}).get("column", 0)))
    candidates = [item for item in output if (item.get("source") or {}).get("file") == file_path and not item.get("incomplete")]
    if not candidates and str(Path(translation_unit).resolve()) == file_path and file_path.lower().endswith('.c'):
        candidates = [item for item in output if not item.get("incomplete")]
    if not candidates and selection and selection["status"] == "resolved":
        candidates = [item for item in output if item["id"] == selection["structId"] and not item.get("incomplete")]
    if not candidates:
        if selection and selection["status"] != "resolved":
            raise ParseError(selection["message"], diagnostics)
        if str(Path(translation_unit).resolve()) != file_path:
            raise ParseError("The selected translation unit does not include this header, or its complete definitions are unavailable under the current CONFIG. Select another compile command.", diagnostics)
        raise ParseError("No usable struct or union definitions were found in this file. Analyze a C file or header with complete definitions.", diagnostics)

    dependencies = []
    paths = {str(Path(translation_unit).resolve())} | {str(Path(item.include.name).resolve()) for item in tu.get_includes()}
    if semantic_tu is not None:
        paths.update(canonical_path(item.include.name) for item in semantic_tu.get_includes())
    for file in sorted(paths - unsaved.keys()):
        stat = os.stat(file)
        dependencies.append({"file": file, "mtimeNs": str(stat.st_mtime_ns), "size": str(stat.st_size)})
    compilation = dict(request.get("compilation") or {"mode": "manual", "directory": os.getcwd(),
                                                    "translationUnit": translation_unit, "removedArguments": []})
    compilation['removedArguments'] = [*compilation.get('removedArguments', []), *omitted_arguments]
    compilation["configHeaders"] = [{"file": path, "sha256": hashlib.sha256(
        unsaved[path].encode() if path in unsaved else Path(path).read_bytes()).hexdigest()}
        for path in sorted(paths) if path.endswith("/include/generated/autoconf.h")]
    context = {"file": file_path, "translationUnit": translation_unit, "arguments": arguments, "unsaved": unsaved,
               "compilation": compilation,
               "dependencies": dependencies, "target": triple, "version": version, "cwd": os.getcwd(),
               "selectedType": selection.get("structId") if selection else None, 'analysis': request.get('analysis')}
    fingerprint = hashlib.sha256(json.dumps(context, sort_keys=True).encode()).hexdigest()
    dataset = {"id": f"clang:{fingerprint}", "title": Path(file_path).name,
               "description": ("Parsed using the translation unit and configuration from the compilation database. Sizes and offsets apply to this compilation context." if compilation["mode"] == "database"
                               else "Parsed using manual arguments. No compilation database was found; layouts apply to the selected target and explicit arguments."),
               "architecture": f"{triple} · {pointer_width}-bit", "rootId": candidates[0]["id"],
               "structs": output, "initialRelations": [], "dataSource": "clang", "sourceFile": file_path,
               "compileArgs": arguments, "parserVersion": version, "diagnostics": diagnostics, "compilation": compilation}
    dataset['functions'] = functions
    if analysis is not None:
        dataset['analysis'] = analysis
    if selection and selection["status"] == "resolved":
        dataset["rootId"] = selection["structId"]
    watched = dict(declaration_entry['dependencies'])
    if semantic_tu is not None:
        watched.update(semantic_entry['dependencies'])
    cache_inputs = [{'file': path, 'mtimeNs': value[0], 'size': value[1]} if value is not None
                    else {'file': path, 'exists': False} for path, value in watched.items()]
    result = {"ok": True, "dataset": dataset, "dependencies": dependencies, 'cacheInputs': cache_inputs}
    if selection is not None:
        result["selection"] = selection
    return result


def main():
    try:
        request = json.load(sys.stdin)
        if not isinstance(request.get("filePath"), str) or not os.path.isabs(request["filePath"]):
            raise ParseError("An absolute path to a C source file is required.")
        if not all(isinstance(arg, str) for arg in request.get("arguments", [])):
            raise ParseError("Compiler arguments must be an array of strings.")
        result = analyze(request)
        status = 0
    except ParseError as error:
        result = {"ok": False, "error": str(error), "diagnostics": error.diagnostics}
        status = 2
    except Exception as error:
        result = {"ok": False, "error": f"Parser error: {error}", "diagnostics": []}
        status = 2
    print(json.dumps(result, ensure_ascii=False))
    return status


if __name__ == "__main__":
    sys.exit(main())
