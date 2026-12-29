import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from './config/settingsStore.js';
import { seedStarterLibraryIfEmpty } from './library/libraryStore.js';
import { getLanUrls } from './printer/tinaWifiClient.js';
import { createApiRouter, type ApiRouterOptions } from './routes/api.js';

export function createApp(
  portRef: { value: number },
  boundHosts?: ReadonlySet<string>,
  options?: ApiRouterOptions,
) {
  seedStarterLibraryIfEmpty();
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '15mb' }));

  app.use('/api', createApiRouter(() => portRef.value, boundHosts ? () => boundHosts : undefined, options));

  // Ensure JSON parser errors on /api/* always return clean JSON instead of HTML
  app.use('/api', (err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) { next(err); return; }
    const maybeErr = err as { type?: string; status?: number } | null;
    if (maybeErr?.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request payload is too large.' });
      return;
    }
    if (err instanceof SyntaxError && typeof maybeErr?.status === 'number' && maybeErr.status >= 400 && maybeErr.status < 500) {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unexpected server error' });
  });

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

export function parseHosts(rawHost: string | undefined): string[] {
  if (rawHost === undefined) return ['0.0.0.0'];
  const hosts = [...new Set(rawHost.split(',').map((h) => h.trim()).filter(Boolean))];
  if (hosts.length === 0) {
    throw new Error('HOST is set but contains no valid addresses. Refusing to fall back to 0.0.0.0.');
  }
  return hosts;
}

export interface BindHostsOptions {
  retryDelayMs?: number;
  onAllInitialFailed?: () => void;
  listenFn?: (port: number, host: string, cb: () => void) => http.Server;
}

export function bindHosts(
  app: express.Express,
  portRef: { value: number },
  hosts: string[],
  boundHosts: Set<string>,
  opts: BindHostsOptions = {},
): { servers: http.Server[]; closeAll: () => void } {
  const retryDelayMs = opts.retryDelayMs ?? 5000;
  const listenFn = opts.listenFn ?? ((port, host, cb) => app.listen(port, host, cb));
  const servers: http.Server[] = [];
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const pendingRetry = new Set<string>();
  let closed = false;
  let initialSettled = 0;
  let initialFailed = 0;

  const formatUrlHost = (h: string) => (h.includes(':') && !h.startsWith('[') ? `[${h}]` : h);

  const scheduleRetry = (host: string) => {
    if (closed || retryTimers.has(host)) return;
    const timer = setTimeout(() => {
      retryTimers.delete(host);
      attemptListen(host, false);
    }, retryDelayMs);
    timer.unref();
    retryTimers.set(host, timer);
  };

  const onInitialSettled = () => {
    initialSettled += 1;
    if (initialSettled !== hosts.length) return;
    if (initialFailed === hosts.length) {
      closeAll();
      (opts.onAllInitialFailed ?? (() => process.exit(1)))();
      return;
    }
    console.log(`   iPad / Wi-Fi: ${getLanUrls(portRef.value, boundHosts).join(', ')}`);
    for (const host of pendingRetry) {
      console.warn(`   Will retry ${host}:${portRef.value} every ${Math.max(1, Math.round(retryDelayMs / 1000))}s until available.`);
      scheduleRetry(host);
    }
    pendingRetry.clear();
  };

  const attemptListen = (host: string, isInitial: boolean) => {
    if (closed) return;
    let settled = false;
    const server = listenFn(portRef.value, host, () => {
      if (settled) return;
      settled = true;
      if (closed) {
        server.close();
        return;
      }
      servers.push(server);
      boundHosts.add(host);
      server.on('close', () => {
        boundHosts.delete(host);
      });
      const addr = server.address();
      if (addr && typeof addr !== 'string') portRef.value = addr.port;
      console.log(`Alana's 3D Studio listening on http://${formatUrlHost(host)}:${portRef.value}`);
      if (isInitial) {
        onInitialSettled();
      } else {
        console.log(`   iPad / Wi-Fi: ${getLanUrls(portRef.value, boundHosts).join(', ')}`);
      }
    });

    server.on('error', (err) => {
      if (settled) {
        console.error(`Server error on ${host}:${portRef.value}: ${(err as Error).message}`);
        return;
      }
      settled = true;
      const code = (err as NodeJS.ErrnoException).code;
      if (isInitial) {
        initialFailed += 1;
        console.error(`Could not listen on ${host}:${portRef.value}: ${(err as Error).message}`);
        if (code === 'EADDRNOTAVAIL') pendingRetry.add(host);
        onInitialSettled();
      } else if (code === 'EADDRNOTAVAIL' && !closed) {
        scheduleRetry(host);
      } else {
        console.error(`Stopped retrying ${host}:${portRef.value}: ${(err as Error).message}`);
      }
    });
  };

  function closeAll() {
    closed = true;
    for (const timer of retryTimers.values()) clearTimeout(timer);
    retryTimers.clear();
    pendingRetry.clear();
    for (const s of servers) {
      try { s.close(); } catch {}
    }
  }

  for (const host of hosts) {
    attemptListen(host, true);
  }

  return { servers, closeAll };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let hosts: string[];
  try {
    hosts = parseHosts(process.env.HOST);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
  const portRef = { value: Number(process.env.PORT || 3000) };
  const boundHosts = new Set<string>();
  const app = createApp(portRef, boundHosts);
  // HOST may be a comma-separated list (e.g. "127.0.0.1,192.168.4.25") to keep the studio off other links.
  bindHosts(app, portRef, hosts, boundHosts);
}
