import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The installer resolves this relative URL before copying the launcher.
const script = new URL('../../../scripts/open.mjs', import.meta.url);
const { error, status } = spawnSync(process.execPath, [fileURLToPath(script), ...process.argv.slice(2)], {
  stdio: 'inherit',
  windowsHide: true,
});
if (error) throw error;
process.exitCode = status ?? 1;
