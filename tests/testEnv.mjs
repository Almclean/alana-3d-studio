import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolate tests from live data/settings.json, data/library/*, live AI keys, and physical Wi-Fi printers.
if (!process.env.ALANA_DATA_DIR) {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'alana-test-data-'));
  process.env.ALANA_DATA_DIR = tmpData;
  process.on('exit', () => {
    try {
      fs.rmSync(tmpData, { recursive: true, force: true });
    } catch {}
  });
}

delete process.env.GEMINI_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.MESHY_API_KEY;
delete process.env.TRIPO_API_KEY;
