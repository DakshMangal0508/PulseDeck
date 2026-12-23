import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..', '..');
const candidates = [
  resolve(repoRoot, '.venv314', 'Scripts', 'python.exe'),
  resolve(repoRoot, '.venv', 'Scripts', 'python.exe'),
  resolve(repoRoot, '.venv314', 'bin', 'python'),
  resolve(repoRoot, '.venv', 'bin', 'python'),
  process.platform === 'win32' ? 'python' : 'python3',
];

const pythonBin = candidates.find((candidate) => !candidate.includes(repoRoot) || existsSync(candidate));
const result = spawnSync(pythonBin, ['-m', 'unittest', 'discover', '-s', resolve(repoRoot, 'backend', 'tests'), '-v'], {
  stdio: 'inherit',
  cwd: repoRoot,
});

if (result.error) {
  console.error(`Failed to run backend tests with ${pythonBin}: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
