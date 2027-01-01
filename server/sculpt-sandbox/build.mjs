import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const output = resolve(here, '../dist/lock.node');
mkdirSync(dirname(output), { recursive: true });
rmSync(output, { force: true });
if (process.platform === 'linux' && ['arm64', 'x64'].includes(process.arch)) {
  const include = [resolve(dirname(process.execPath), '../include/node'), '/usr/include/node']
    .find(d => existsSync(resolve(d, 'node_api.h')));
  if (!include) throw new Error('Install the Node.js development headers for the sculpt sandbox.');
  const result = spawnSync('cc', ['-std=gnu11', '-Wall', '-O2', '-shared', '-fPIC', '-I', include,
    resolve(here, 'lock.c'), '-o', output], { stdio: 'inherit' });
  if (result.status !== 0) throw new Error('Could not build the Linux sculpt sandbox. Install a C compiler and Linux headers.');
}
