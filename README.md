# Kernel Struct Graph

[English](README.md) | [简体中文](README.zh-CN.md)

Explore C structures in Linux kernel, driver and other C projects. Right-click a
structure name, variable or member expression and choose **View Struct Map** to
open an interactive graph in VS Code's secondary sidebar.

**MIT licensed · VS Code 1.106+**

![PCI driver structure map](media/struct-map-preview.png)

The example shows a Linux kernel PCI driver model. Sizes and offsets depend on
the selected architecture, generated headers and kernel configuration.

## Features

- Expand embedded structures inside their parent and follow pointer types with
  arrows. Shared pointer targets and cycles reuse type cards.
- Filter members by name and kind: structures, pointers, callbacks, values,
  arrays, bitfields and unions.
- Inspect Clang-derived sizes, alignment, bit offsets and padding.
- Restore recent reading sessions with their expanded nodes, filters and layout.
- Build a persistent, configuration-aware type and reverse-reference index.
- Follow forward declarations across indexed translation units and compare
  conflicting layouts.
- Inspect source evidence for `container_of`, list ownership, callback bindings,
  member accesses and bounded argument forwarding across indexed files.
- Export the current expanded graph as PNG or SVG, or **copy it as a PNG image**
  to paste into a document or conversation.

The extension interface, commands, built-in diagnostics, and exported graph
labels are in English. This README is also available in [Simplified Chinese](README.zh-CN.md).

## Install and open your first map

1. Install the extension from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=TATAROSE.kernel-struct-graph)
   in the environment that contains your source workspace.
   For a downloaded VSIX, run **Extensions: Install from VSIX...** and choose the
   package matching that environment's operating system and CPU.
2. Provide **Python 3.9+** and a **Clang driver**. The extension bundles libclang
   18.1.1 and its Python bindings. Installing from VSIX does not require Node.js,
   npm, a project virtual environment or a separate pip installation.
3. Run **Kernel Struct Graph: Check Parser Environment** to verify the selected
   Python, native library, Clang headers and a small parsing probe.
4. Open a `.c` or `.h` file. Place the cursor on a structure type, variable or
   member expression, then right-click **View Struct Map**.
5. Use **▸ / ▾** to expand or fold embedded members inside their parent. Use a
   pointer member's **→** button to show its target type. Switch between **Fields** and
   **Memory Layout**. Use **Export Image** to save an image or **Copy Image** to copy it.

**Open Demo Graph** provides a clearly labeled, simplified sample without local
parsing dependencies. Local source parsing requires a trusted workspace.

Embedded members have independent view, filter and page state for each member
path, even when their types match. **Filter members** opens their compact filter
controls. Folding a member, filtering it out or moving it off the current page
hides its subtree and internal pointer links while preserving its state for
reopening. A pointer target stays visible while another visible link reaches it.
**Expand embedded** opens one level; **Expand pointers** follows the matching
pointer members without recursively opening further links.

In **Memory Layout**, inline members show local offsets and offsets within the
outer type. Arrays display one record-element template; flexible array counts
and storage remain unknown. Unions retain overlapping offsets. Expansion does
not change a parent's size or padding. Reading history, SVG/PNG export and image
copy preserve the same visible member tree and pointer links.

## Resolve types and compare layouts

With a `compile_commands.json` for your C project, open **Index** in the graph
toolbar or select **Incomplete (Build Index to resolve)** next to a pointer.
Choose a scope and analysis depth, build the index, then use the pointer arrow
to follow the indexed definition. A resolved card links to its source. Open
**Layout Variants** on a conflicting card to switch layouts or compare fields,
or use **List Conflicting Struct Definitions** in the **Index** panel.

## Platform packages

| Source workspace / extension host | Package target |
| --- | --- |
| Linux or WSL, Intel / AMD 64-bit | `linux-x64` |
| Linux, ARM64 | `linux-arm64` |
| macOS, Intel | `darwin-x64` |
| macOS, Apple Silicon | `darwin-arm64` |

Linux packages target glibc distributions. Windows users can use **WSL** or a
Linux workspace through **Remote SSH**. When connecting from a Mac or Windows PC
to Linux, install the extension in the Linux workspace. A native Windows or
Alpine/musl package is not included in this release.

On Ubuntu / Debian / WSL, install `python3` and `clang` using your package manager.
On macOS, install Python 3.9+ and Xcode Command Line Tools. Homebrew Python and
LLVM paths are detected automatically; LLVM 18 can be selected when matching
builtin headers are needed. Python and the bundled native library must use the
same CPU architecture. The environment check explains architecture mismatches.

Package architecture follows the extension host, independently of the C target:
a Linux x64 host can analyze a 32-bit ARM project. The environment check probes
the host defaults; it does not validate the project's compilation database.

Public platform packages are gated on native CI and packaged-worker checks.
An archive or library-format check alone is not evidence of native execution.

## Reading Linux kernel source

Use a configured kernel tree with generated headers and a current
`compile_commands.json`. After building the relevant objects, the kernel's
`scripts/clang-tools/gen_compile_commands.py` can generate the database:

```bash
python3 scripts/clang-tools/gen_compile_commands.py -o compile_commands.json
```

For a header, select a C translation unit and build configuration that includes
it. Kbuild dependency records narrow the choices when available. The selected
translation unit and CONFIG fingerprint are shown in the graph.

Set `kernelStructGraph.compilationDatabasePath` when the build database is
outside the workspace. Source and include paths must be valid on the machine
running the parser. Copying an absolute-path database from another machine does
not automatically remap those paths.

An explicit target, cross-compiler name or unambiguous x86 / ARM64 Kbuild context
determines the kernel target ABI. If it cannot be determined, set a suitable
`--target` in `kernelStructGraph.clangArgs`. The extension does not silently use
the host Mac ABI for a Linux kernel request.

The database reader and parser share reviewed compiler-argument rules. They omit
GCC code-generation options such as `-mapcs`, `-mapcs-frame`, `-mno-apcs-frame`,
`-mno-sched-prolog`, `-fno-ipa-sra` and `-mno-thumb-interwork`, and record them in
the compilation context's removed options. This also applies to manual parsing
arguments. CPU, ABI, floating-point, endianness, preprocessing and structure-layout
options are preserved. Unknown options are not automatically discarded.

Compilation databases may come from a newer Clang than the bundled libclang 18.
The parser checks the loaded library in the selected target and language context
and, when unsupported, omits
`-fexperimental-late-parse-attributes` (and its negative form),
`-Wno-default-const-init-unsafe`, and `-Wno-unterminated-string-initialization`.
Omitted options appear in the compilation context and diagnostics; other unknown
options still produce errors. `kernelStructGraph.clangPath` locates builtin headers
and does not change the libclang library used for parsing. Adding a filter rule
requires checking its effect on analysis; capability detection alone cannot
establish that an option is safe to omit.

## Analysis and layout boundaries

Compiler errors stop the analysis; warnings remain visible. Incomplete types
keep unknown sizes. A layout belongs to its recorded architecture and build
configuration, rather than every kernel version or CONFIG.

Relationship reports retain source positions and confidence labels. Callback
bindings describe static assignments. Composed argument-flow paths are
**candidates**, limited to direct forwarding and at most eight levels. General
pointer aliasing, arbitrary macro internals and complete path-sensitive analysis
are outside the analysis coverage. An empty query is not proof of no accesses.

**Verify Layout with DWARF or BTF** optionally uses `pahole` to compare an existing
matching build artifact. Independent object-symbol checks require a compiler
that produces ELF objects and GNU-style `nm`. Missing tools or debug information are reported as
unavailable, rather than a successful verification. These checks are optional
and do not prevent core structure browsing.

Image export and copying preserve the current expansion, filtering, pagination
and folded views, including nodes outside the viewport. Other pages and unopened
types are not automatically included.

## Reports and contributions

For an issue, include the extension version, extension-host OS / CPU, the
environment check result, relevant diagnostics and a minimal reproducer where
possible. Remove private source and machine-specific information before posting.

See [the development guide](docs/DEVELOPMENT.zh-CN.md) for commands, settings and
local tests, and [the changelog](CHANGELOG.md) for release notes.

## License

Project code is licensed under [MIT](LICENSE). Bundled dependencies retain their
licenses; see [third-party notices](THIRD_PARTY_NOTICES.md), including libclang's
Apache 2.0 license with LLVM Exceptions.

## Querying a GCC cross-toolchain

In VS Code **User / Remote Settings (JSON)** on the extension host, explicitly
allow the compiler used by your compilation database:

```json
{
  "kernelStructGraph.queryDrivers": [
    "/opt/toolchain/bin/arm-none-linux-gnueabi-gcc"
  ]
}
```

This machine setting accepts absolute paths, not globs. It defaults to an empty
list and requires a trusted workspace. With Remote SSH, the executable must be
on the remote machine. Then open a project C/H file and run **View Struct Map**
or **Build Workspace Struct Index**. The parser environment check remains a host
probe; it does not select a project's compile command.

The extension queries the permitted compiler for its default target and system
include paths, preserving sysroot, CPU, ABI, floating-point, endian and multilib
probe settings. Explicit target arguments take precedence. `-nostdinc` remains
in effect. Implicit GCC builtin headers are excluded in favor of Clang resource
headers; queried system paths replace Clang's default system search paths.
Explicit project include paths and macros remain unchanged. This does not
rewrite explicitly supplied GCC builtin include paths or import GCC's predefined
macros. Use a Clang-compatible context if those headers require GCC intrinsics.

Queries reject `-B`, specs files and GCC-toolchain overrides rather than silently
querying a different search configuration or executing replacement subtools.
Queries use no shell, have a five-second timeout per invocation and a bounded
output size. Results are cached for up to one minute, keyed by executable
identity, command directory, probe flags and environment. A failed permitted
query stops analysis; a compiler outside the list is not executed and continues
with the existing compile-command interpretation. The **Kernel Struct Graph**
Output channel records the query result and requested arguments, including when
source parsing fails. Successful datasets also contain the effective arguments.

This improves compatibility, not proof of GCC/Clang equivalence. Compiler-specific
extensions, implicit macro differences and GCC plugins can still prevent matching
analysis. Unknown options remain errors. **Verify Layout with DWARF or BTF** can
compare against a matching build artifact using `pahole`; it requires retained
type information and currently checks type size and unambiguous member offsets
and sizes, not alignment or ambiguous/bitfield layouts.

## Filter an unsupported compiler option

When source analysis reports an unknown compiler option, choose **Filter and
Retry** to save that exact option in `kernelStructGraph.removeArgs` for the
source file's workspace folder and retry the original source selection.
Dismiss the notification to keep the option. Further unknown options require
separate choices. The list is editable in workspace settings and also applies
to subsequent workspace indexing.

Filters apply only to parsing. The compilation database and build commands are
unchanged. Matching is exact: no wildcards, separate option values, or compiler
plugin bypasses. Inline `--option=value` forms are supported. Macro/include
operands are preserved. Options with separate values require an explicit Clang
context instead. User removals are recorded in the compilation context and
produce a warning that parsing/layouts may differ from the build. Filtering an
option does not verify binary layout equivalence.
