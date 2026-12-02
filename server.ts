/**
 * Full-stack Express + Vite entry point for Slate AI (port 3000).
 *
 * Supports:
 * - Local / AI Studio dev: `npm run dev` (`tsx server.ts`) with Vite middleware
 * - Production Node.js hosts (Hostinger, Cloud Run, etc.): `npm run build` -> `npm start` (`node server.mjs`)
 */

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createApiApp } from './server/app';

const PORT = Number(process.env.PORT ?? 3000);
const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));

function resolveDistDir(): string {
  const candidates = [
    path.resolve(process.cwd(), 'dist'),
    path.resolve(SERVER_DIR, 'dist'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return candidates[0];
}

const IS_BUNDLED_PROD_ENTRY =
  typeof import.meta.url === 'string' && import.meta.url.endsWith('.mjs');
const IS_PRODUCTION =
  process.env.NODE_ENV === 'production' ||
  (process.env.NODE_ENV !== 'development' && IS_BUNDLED_PROD_ENTRY);

async function startServer(): Promise<void> {
  const app = createApiApp();

  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    let distDir = resolveDistDir();
    if (!fs.existsSync(path.join(distDir, 'index.html'))) {
      const rootDir = fs.existsSync(path.join(process.cwd(), 'index.html'))
        ? process.cwd()
        : SERVER_DIR;
      if (fs.existsSync(path.join(rootDir, 'index.html'))) {
        console.log('dist/index.html not found — building production frontend bundle via Vite...');
        try {
          const { build: viteBuild } = await import('vite');
          await viteBuild({ root: rootDir });
          distDir = resolveDistDir();
        } catch (buildErr) {
          console.error('Automatic Vite production build failed:', buildErr);
        }
      }
    }

    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({
          error: {
            code: 'NOT_FOUND',
            message: `API route not found: ${req.method} ${req.path}`,
          },
        });
        return;
      }
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Production bundle not built. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Slate AI server (${IS_PRODUCTION ? 'production' : 'development'}) listening on http://0.0.0.0:${PORT}`,
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start Slate AI server:', err);
  process.exit(1);
});
