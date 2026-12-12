# Kernel Struct Graph

[English](README.md) | [简体中文](README.zh-CN.md)

An interactive VS Code visualizer for exploring C structs, nested ownership, pointer chains, and exact memory layouts across **general C projects** — from user-space libraries and embedded firmware to drivers and the Linux kernel.

**MIT Licensed · VS Code 1.106+ · Bundled libclang 18**

![Kernel Struct Graph — Dark Theme](media/struct-map-preview.png)

## What Problem It Solves

Reading large C codebases (Linux kernel, drivers, RTOS/embedded firmware, databases, networking stacks, and system libraries) usually requires jumping across dozens of headers and mentally reconstructing:

- **Nested structure & pointer graphs** — distinguishing inline embedded structs from external pointer references, shared targets, and cycles.
- **Real ABI memory layouts** — struct sizes, alignment, bit offsets, and internal padding depend on target architecture and `CONFIG_*` macros, not raw header text.
- **Cross-file definitions & variants** — forward declarations and `#ifdef`-guarded structs can have different layouts across translation units.

Right-click any structure type, variable, or member expression in a `.c` / `.h` file and choose **View Struct Map** to inspect everything visually in VS Code's secondary sidebar.

## How It Works

```text
C / H source + compile_commands.json
        │
        ▼  (1) Compile-context resolution (target ABI, includes, CONFIG_* macros)
Bundled libclang 18 Python Worker
        │
        ▼  (2) AST & ABI layout extraction + optional SQLite workspace index
VS Code Webview (React Flow)
        │
        └─► Inline embedded structs · Pointer graph · Memory layout · PNG/SVG export
```

1. **Compilation context**: Reads `compile_commands.json` (with Kbuild dependency hints and optional trusted GCC driver queries) to match the exact target ABI, include paths, and macros of the active translation unit.
2. **Real Clang parsing**: Runs a local Python worker powered by the bundled **libclang 18** library to extract accurate AST fields, sizes, alignment, bit offsets, and padding—never regex guesswork.
3. **Configuration-aware index**: Optionally builds a local SQLite index across translation units to resolve forward declarations, compare conflicting layout variants, and collect source evidence for `container_of`, list ownership, and callback bindings.
4. **Interactive visualization & export**: Expands embedded members inline, connects pointer targets with crossing-minimized orthogonal arrows, automatically adapts to VS Code Light / Dark / High Contrast themes, and exports or copies the exact visible graph as PNG or SVG.

![Kernel Struct Graph — Light Theme](media/struct-map-light.png)

## Quick Start

1. **Install** from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=TATAROSE.kernel-struct-graph) (or via VSIX) in the environment hosting your C workspace.
2. **Prerequisites**: **Python 3.9+** and a **Clang driver** (`clang`) on the extension host. libclang 18 and its Python bindings are bundled—no `pip` or Node.js setup required.
3. **Verify**: Run **Kernel Struct Graph: Check Parser Environment** from the Command Palette.
4. **Explore**:
   - In a C/H file, right-click a struct type, variable, or member and select **View Struct Map**.
   - Use **▸ / ▾** to expand embedded structs inline, **→** to follow pointer targets, and switch between **Fields** and **Memory Layout**.
   - Click **Export Image** or **Copy Image** to share the current graph, or run **Open Demo Graph** to try it without local parsing dependencies.
   - Generate `compile_commands.json` for accurate cross-file includes, macros, and target ABI (optional for simple self-contained files, which can use `kernelStructGraph.clangArgs`):
     ```bash
     # General Make / autotools / custom build projects (using Bear)
     bear -- make

     # CMake projects
     cmake -B build -DCMAKE_EXPORT_COMPILE_COMMANDS=ON

     # Linux kernel trees (after building relevant objects)
     python3 scripts/clang-tools/gen_compile_commands.py -o compile_commands.json
     ```

## Scope & Boundaries

Despite its name, **Kernel Struct Graph is designed for most C projects, not only the Linux kernel**:

- **Broad C project support**: Works on Linux kernel, device drivers, embedded/RTOS firmware, system libraries, and user-space C applications—either backed by `compile_commands.json` or standalone manual arguments (`kernelStructGraph.clangArgs`).
- **C language focus**: Targets C (`.c` / `.h`) structs, unions, bitfields, arrays, and function pointers; C++-specific constructs (classes, templates, inheritance) are out of scope.
- **Context-bound accuracy**: Sizes, alignment, bit offsets, and padding reflect the active translation unit, target ABI, and preprocessor macros (`-D` / `CONFIG_*`). Incomplete forward declarations remain unknown until resolved via the workspace index; header files are parsed through a translation unit that includes them.
- **Compiler & GCC compatibility**: Powered by bundled **libclang 18**. GCC and cross-compilation builds are supported (with optional `kernelStructGraph.queryDrivers` for trusted toolchain headers/targets and `kernelStructGraph.removeArgs` to filter unsupported flags), though GCC plugins or Clang-incompatible compiler extensions may still fail to parse. Optional DWARF/BTF verification (`pahole`) can cross-check layouts against an actual build artifact.
- **Static relationship evidence**: `container_of`, list ownership, callback bindings, and member-flow queries are bounded static analyses with source locations—they do not perform full runtime pointer-aliasing or path-sensitive analysis.

## Supported Platforms

| Extension host | Package target |
| --- | --- |
| Linux / WSL (x64, glibc) | `linux-x64` |
| Linux (ARM64, glibc) | `linux-arm64` |
| macOS (Intel / Apple Silicon) | `darwin-x64` / `darwin-arm64` |

> Windows users can analyze Linux workspaces via **WSL** or **Remote SSH**. Host architecture is independent of the C target architecture (e.g. an x64 host can analyze 32-bit ARM code).

## Documentation & License

- [Development Guide (中文)](docs/DEVELOPMENT.zh-CN.md) · [Changelog](CHANGELOG.md) · [Third-Party Notices](THIRD_PARTY_NOTICES.md)
- Licensed under [MIT](LICENSE). Bundled libclang remains under Apache 2.0 with LLVM Exceptions.
