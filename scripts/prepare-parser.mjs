import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveTarget } from './platforms.mjs';

const localPython = process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python';
const python = process.env.KSG_PYTHON || (existsSync(localPython) ? localPython : 'python3');
const { stdout, stderr } = await promisify(execFile)(python, [
  fileURLToPath(new URL('./prepare_runtime.py', import.meta.url)), '--target', resolveTarget(),
], { timeout: 180_000, maxBuffer: 1024 * 1024 });
if (stdout) process.stdout.write(stdout);
if (stderr) process.stderr.write(stderr);
