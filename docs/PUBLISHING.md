# Publishing releases

Release identity:

- Publisher: `TATAROSE`
- Repository: `TATAROSE2119/kernel-struct-graph`
- Version: `package.json`
- License: MIT
- Channel: `package.json` (`"preview": false` for stable, `"preview": true` for preview)

## One-time Marketplace account setup

In the publisher management page, open **TATAROSE → Trusted Publishing → Create**:

| Field | Value |
| --- | --- |
| Policy name | `kernel-struct-graph-preview` |
| Repository owner | `TATAROSE2119` |
| Repository | `kernel-struct-graph` |
| Workflow | `publish.yml` |
| Environment | `marketplace-preview` |

The publisher owner must complete this in their Microsoft account. Do not put
passwords, PATs or access tokens in the repository or chat. The workflow requests
an OIDC token using `id-token: write` and uses fixed `@vscode/vsce@4.1.1` on
Node 22. Local packaging remains compatible with the project's development Node
version and does not need a publishing credential.

See the [official Trusted Publishing instructions](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#publish-with-github-actions-and-trusted-publishing).

## Release trigger and gates

The **Validate and publish** workflow validates every main-branch push.
Publishing is enabled only for a main-branch commit whose message starts with
`Release `, or an explicit **Run workflow** invocation on the chosen revision.

Ordinary runs remain serialized. A release commit with `[replace-queued]` in its
message cancels the previous run for that branch. Use this only to replace a
stalled validation run before uploads start. Apple Silicon validation uses the
supported macOS 26 ARM64 runner; Intel validation continues on macOS 15.

Every platform must first pass unit/parser tests, packaging, the real packaged
worker, a real VS Code Extension Host check, and Webview regression tests.
The publishing job rechecks archive identity, the release channel, licenses and
native worker evidence before uploading any platform package. Preview versions
use a VSIX prerelease marker and the Marketplace `--pre-release` flag.
It also checks publisher-side records after uploading and fails if any platform
is missing. Upload retries use `--skip-duplicate`, so platforms already
registered are kept. Registration and Marketplace validation are separate:
`flags = 1` means that platform version has passed server-side validation.

After Marketplace upload succeeds, the workflow creates the matching `v<version>`
GitHub release in the same channel, with the same VSIX files and SHA256 checksums.
Add `docs/releases/<version>.md` before triggering a new release.

## Inspect Marketplace validation

Run the same workflow with **operation = status** to read publisher-side version
and target-platform validation records. It uses the existing Trusted Publishing
identity, does not upload packages, and saves `marketplace-status.json` without
credentials. A main-branch commit starting with `Inspect Marketplace` also runs
this inspection without rebuilding the native packages.

The **repair** operation is specific to the first `0.11.0` preview. It checks the
original successful native validation run against the public release tag,
downloads those exact artifacts, rechecks all four platform proofs, and retries
publishing with `--skip-duplicate`. It does not rebuild or replace the GitHub
release assets. A commit starting with `Repair Marketplace` triggers the same
recovery. Update the pinned run and tag before reusing it for another release.

## Local preparation

```bash
npm ci
python3 -m venv .venv
.venv/bin/python -m pip install -r parser/requirements.txt
npm run build
npm run release:check
npm run package -- --all --release
```

Local cross-packaging validates archive/library formats. It does not satisfy the
native runtime gates for foreign platforms. Inspect CI results before treating
a platform as verified.
