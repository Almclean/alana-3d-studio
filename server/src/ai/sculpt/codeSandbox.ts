import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toolkitSource } from './codeToolkit.js';
import { sanitizeProcedure } from './schema.js';

const childPath = fileURLToPath(new URL(import.meta.url.endsWith('.ts')
  ? '../../../sculpt-sandbox/child.cjs' : '../../../../../sculpt-sandbox/child.cjs', import.meta.url));
let active = 0;

/** Only a bounded JSON string can come back from the isolated child. */
export async function runSculptCode(source: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (process.platform !== 'linux' || !['arm64', 'x64'].includes(process.arch)) {
    throw new Error('The Linux sculpt sandbox is unavailable.');
  }
  if (!source || source.length > 64 * 1024 || /\bimport\b/.test(source)) throw new Error('Invalid sculpt source.');
  if (active >= 2) throw new Error('The sculpt sandbox is busy.');
  active++;
  let cwd: string | undefined;
  try {
    cwd = await mkdtemp(join(tmpdir(), 'alana-sculpt-'));
    signal?.throwIfAborted();
    const result = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [
        '--jitless', '--max-old-space-size=64', '--disable-proto=throw', childPath,
      ], { cwd, env: {}, stdio: ['pipe', 'pipe', 'ignore'] });
      let bytes = 0, timedOut = false;
      const output: Buffer[] = [];
      const kill = () => { child.kill('SIGKILL'); };
      const timer = setTimeout(() => { timedOut = true; kill(); }, 1500);
      signal?.addEventListener('abort', kill, { once: true });
      child.once('error', () => reject(new Error('Could not start the sculpt sandbox.')));
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.byteLength;
        if (bytes > 512 * 1024) kill();
        else output.push(chunk);
      });
      child.once('close', (code, reason) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', kill);
        if (signal?.aborted) return reject(signal.reason);
        if (timedOut || reason === 'SIGKILL') return reject(new Error('Sculpt code timed out.'));
        if (code !== 0 || !bytes || bytes > 512 * 1024) return reject(new Error('Sculpt sandbox rejected the program.'));
        resolve(Buffer.concat(output).toString('utf8'));
      });
      child.stdin.on('error', kill);
      child.stdin.end(JSON.stringify({ source, factory: toolkitSource }));
    });
    let raw: unknown;
    try { raw = JSON.parse(result); } catch { throw new Error('Invalid sculpt output.'); }
    return sanitizeProcedure(raw);
  } finally {
    active--;
    if (cwd) await rm(cwd, { recursive: true, force: true });
  }
}
