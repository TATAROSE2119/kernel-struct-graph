"""Export only project source and public release material for a GitHub tree."""
import base64
import json
from pathlib import Path

root_files = ['package.json', 'package-lock.json', 'README.md', 'README.zh-CN.md', 'CHANGELOG.md', 'LICENSE',
              'THIRD_PARTY_NOTICES.md', 'tsconfig.json', 'vitest.config.ts', 'playwright.config.ts', '.gitignore', '.vscodeignore']
folders = ['src', 'shared', 'webview', 'parser', 'scripts', 'tests', 'examples', 'media', 'docs', '.github', '.vscode']
files = [Path(name) for name in root_files]
for folder in folders:
    files.extend(path for path in Path(folder).rglob('*') if path.is_file() and not path.is_symlink()
                 and not any(part in path.parts for part in ['node_modules', 'dist', '__pycache__']) and path.suffix not in ('.pyc', '.log'))
entries = []
for file in sorted(set(files)):
    entry = {'path': file.as_posix(), 'mode': '100644', 'type': 'blob'}
    if file.suffix == '.png': entry['binary'] = base64.b64encode(file.read_bytes()).decode()
    else: entry['content'] = file.read_text()
    entries.append(entry)
output = Path('artifacts/source-tree.json'); output.parent.mkdir(exist_ok=True)
output.write_text(json.dumps(entries, ensure_ascii=False))
print(json.dumps({'files': len(entries), 'bytes': output.stat().st_size, 'output': str(output)}))
