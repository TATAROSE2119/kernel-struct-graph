# Changelog

## 1.0.2 — General C project documentation and boundaries

- Clarify in both `README.md` and `README.zh-CN.md` that Kernel Struct Graph
  supports general C projects (embedded/RTOS firmware, drivers, system libraries,
  and user-space C applications), not only the Linux kernel.
- Document generating `compile_commands.json` with Bear (`bear -- make`) and
  CMake (`-DCMAKE_EXPORT_COMPILE_COMMANDS=ON`) alongside the Linux kernel helper,
  as well as manual `kernelStructGraph.clangArgs` usage for standalone files.
- Add an explicit **Scope & Boundaries** section covering C language focus,
  compilation-context accuracy, GCC/Clang compatibility, optional `pahole`
  verification, and static relationship analysis boundaries.

## 1.0.1 — Theme adaptation, export parity, and edge layout polish

- Adapt the graph UI, React Flow color mode, semantic field colors, MiniMap, and
  exported images automatically to VS Code Light, Dark, and High Contrast themes
  with WCAG AA contrast.
- Redesign SVG/PNG export and image copy to match the live canvas: card headers,
  badges, `Fields / Memory Layout` tabs, proportional storage strips, hatched
  padding rows, `LOCAL / ROOT` offset tables, semantic field colors, dot-grid
  background, and smooth orthogonal pointer arrows with pill labels.
- Order target cards by source field handle order during auto-layout, widen
  column spacing to `200 px`, stagger parallel pointer edge lanes, and prevent
  edge label overlap on both the canvas and exported images.
- Fix narrow-sidebar (`≤ 680 px`) header select overflow, orphan toolbar wrapping,
  status-bar legend truncation, and VS Code default `<code>` styling interference.
- Refresh the bilingual READMEs (`README.md` and `README.zh-CN.md`) with concise
  overviews and updated dark/light preview screenshots.

## 1.0.0 — First stable release

- Resolve pointer targets that are only forward-declared by searching indexed C
  translation units. See where the definition came from and jump to its source.
- Detect conflicting layouts across compilation contexts. Switch variants in
  place and compare field additions, removals, type changes and offsets.
  Anonymous records in different files are grouped separately.
- Build the workspace index directly from the graph and choose the scope and
  analysis depth. Browse conflicts from the same panel.
- Make more room for the graph with compact cards and toolbars, on-demand
  context and diagnostics, a minimap toggle, and Zen mode.

## 0.11.7 — Filter unsupported options on request

- Run Apple Silicon native validation on the supported macOS 26 ARM64 runner.

- Offer **Filter and Retry** for standalone unknown compiler options. Save exact
  user-approved filters per workspace folder, preserve the original source and
  cursor during retries, apply filters to subsequent parsing/indexing, and record
  user removals with layout warnings. Support cancellation and settings failures
  without enabling a filter; preserve option operands and reject plugin bypasses.

## 0.11.6 — Query GCC toolchain defaults

- Add `kernelStructGraph.queryDrivers`: an explicit list of absolute, trusted
  compiler paths on the extension host. Query target and system headers using
  the selected command's sysroot, CPU, ABI, multilib and include restrictions.
- Apply queried defaults to both source analysis and workspace indexing. Keep
  explicit targets, macros and layout flags; use Clang builtin headers and the
  queried system search path without adding host system directories.
- Bound and cache probes by compiler identity and context. Record query evidence
  and effective arguments, and stop on failed permitted queries or unknown
  parsing options. No compiler is executed by this feature until configured.
- Add subprocess and real libclang regression tests for trusted paths, query
  failures, caching, ARM pointer layouts, system headers and `-nostdinc`.

## 0.11.5 — ARM GCC argument compatibility

- Fix ARM GCC kernel and driver parsing with `-mno-sched-prolog`, `-fno-ipa-sra`
  and `-mno-thumb-interwork`. Share reviewed parameter rules between compilation
  databases and manual parser requests, and record omitted code-generation flags.
- Probe optional flags against the loaded libclang using the selected target,
  CPU, ABI and language settings; cache capabilities separately for each context.
  Preserve option operands, preprocessing and layout flags, and keep unreviewed
  unknown options fatal.
- Extend real parser-service regression coverage for GCC argument arrays,
  command strings and response files, including ARM ABI alignment, packed
  layouts, semantic selection and member access analysis.

## 0.11.4 — Legacy ARM GCC compiler option compatibility

- Fix [#1](https://github.com/TATAROSE2119/kernel-struct-graph/issues/1): omit
  legacy ARM GCC `-mapcs`, `-mapcs-frame` and `-mno-apcs-frame` code-generation
  options from compilation-database arguments and record them as removed options.
  Preserve the cross target and layout-affecting options; verify 32-bit ARM
  pointers, ABI alignment, packed records and semantic selection through the
  parser service for command strings, argument arrays and response files.
- Clarify that package architecture and the environment-check probe describe the
  extension host, independently of the C project's cross-compilation target.

## 0.11.3 — Inline embedded records

- Expand embedded structs, unions and record-array templates inside their parent;
  reserve arrows and external type cards for pointer targets.
- Save expansion, view, filter and page state independently for each member path,
  retain hidden branch state, and migrate previous shared-type graph state.
- Separate one-level embedded expansion from pointer expansion; reuse shared
  pointer target cards and bound circular references.
- Show local and outer-type offsets without changing parent size or padding,
  preserve overlapping unions and unknown flexible-array storage, and support
  source navigation from inline fields and layout rows.
- Update pointer handles and avoid overlapping cards after inline growth; include
  member paths in focus navigation, reading history, image export and copying.
- Keep the canvas and SVG/PNG renderer on the same visible member projection.

## 0.11.2 — Newer kernel compiler option compatibility

- Adapt newer kernel compiler options to the loaded libclang: omit unsupported
  experimental late attribute parsing and two newer warning suppressions, while
  retaining options supported by a custom library. Record omitted arguments in
  the compilation context and keep source errors and other unknown options fatal.

## 0.11.1 — English interface and bilingual documentation

- Use English throughout the graph interface, accessible labels, parser messages,
  environment checks, index reports, and image export and clipboard feedback.
- Provide English and Simplified Chinese READMEs with language-switching links.
- Include the Chinese README in platform packages and source exports.
- Keep exported English labels aligned and wrap the image legend to fit small graphs.

## 0.11.0 — First public preview

- Open C structures from the editor context menu in the secondary sidebar.
- Follow embedded and pointer member types; filter fields by name and kind.
- Inspect Clang-derived field sizes, bit offsets, alignment and padding.
- Navigate to source definitions and restore recent graph reading sessions.
- Build a persistent, configuration-aware type and reverse-reference index.
- Inspect source evidence for container ownership, callback bindings, member
  access and bounded argument forwarding across indexed translation units.
- Export the current expanded graph as PNG or SVG, or copy it as a PNG image.
- Package native libclang for Linux and macOS on x64 and ARM64, with an
  environment check command and platform-specific validation workflows.

This is a preview release. Composed data-flow paths are static candidates,
not proofs of runtime behavior. Platform execution coverage is reported by
the corresponding native CI job; successful archive checks alone do not
establish native compatibility. Windows users should use a Linux workspace
through WSL or Remote SSH.
