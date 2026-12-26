import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from './config/settingsStore.js';
import { seedStarterLibraryIfEmpty } from './library/libraryStore.js';
import { getLanUrls } from './printer/tinaWifiClient.js';
import { createApiRouter } from './routes/api.js';

export function createApp(portRef: { value: number }) {
  seedStarterLibraryIfEmpty();
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '15mb' }));

  app.use('/api', createApiRouter(() => portRef.value));

  // Serve built React client in production (Express 5 safe fallback — no app.get('*')!)
  const clientDist = path.join(REPO_ROOT, 'client/dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api')) {
        next();
        return;
      }
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  } else {
    app.use((req, res, next) => {
      if (req.path.startsWith('/api')) { next(); return; }
      res.type('text/plain').send("Alana's 3D Studio API is running. Run `npm run build` or `npm run dev` to open the studio.");
    });
  }

  return app;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const portRef = { value: Number(process.env.PORT || 3000) };
  const app = createApp(portRef);
  const server = app.listen(portRef.value, '0.0.0.0', () => {
    const addr = server.address();
    if (addr && typeof addr !== 'string') portRef.value = addr.port;
    const urls = getLanUrls(portRef.value);
    console.log(`\n✨ Alana's 3D Studio is ready!`);
    console.log(`   Local:   http://localhost:${portRef.value}`);
    console.log(`   iPad / Wi-Fi: ${urls.join(', ')}\n`);
  });
}
