# Changelog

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
