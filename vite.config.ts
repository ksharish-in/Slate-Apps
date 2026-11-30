import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    envPrefix: ['VITE_', 'NEXT_PUBLIC_'],
    plugins: [
      react(),
      tailwindcss(),
      // Hard build-time guard preventing server-only Supabase admin client and Gemini AI Core from entering browser bundles.
      {
        name: 'block-server-only-modules-in-client-bundle',
        enforce: 'pre',
        resolveId(source, importer, options) {
          if (options?.ssr) {
            return null;
          }
          const normalized = source.replace(/\\/g, '/');
          const blocked =
            normalized === '@google/genai' ||
            normalized.startsWith('@google/genai/') ||
            normalized === 'unpdf' ||
            normalized === 'mammoth' ||
            normalized === 'jszip' ||
            normalized.includes('lib/supabase/admin') ||
            normalized.includes('lib/ai/providers') ||
            normalized.includes('lib/ai/core') ||
            normalized.includes('lib/ai/context-retrieval') ||
            normalized.includes('lib/ai/conversations') ||
            normalized.includes('lib/vault/extractors') ||
            normalized.includes('lib/vault/storage') ||
            normalized.includes('lib/vault/processor') ||
            normalized.includes('lib/vault/service') ||
            normalized.includes('lib/verify/extractor') ||
            normalized.includes('lib/verify/service') ||
            normalized.includes('lib/agents/executor') ||
            normalized.includes('lib/agents/service') ||
            normalized.includes('lib/flow/worker') ||
            normalized.includes('lib/flow/service') ||
            normalized.includes('lib/bi/usage') ||
            normalized.includes('lib/scout/providers') ||
            normalized.includes('lib/scout/service') ||
            normalized.includes('lib/signal/evaluator') ||
            normalized.includes('lib/signal/service') ||
            normalized.includes('lib/pulse/service') ||
            normalized.includes('lib/billing/providers') ||
            normalized.includes('lib/billing/service') ||
            normalized.includes('lib/admin/platform-auth') ||
            normalized.includes('lib/admin/org-admin-service') ||
            normalized.includes('lib/admin/platform-admin-service') ||
            normalized.includes('server/review-mode') ||
            normalized.includes('server/review-bi-sandbox') ||
            normalized.includes('server/review-commercial-sandbox') ||
            (normalized.endsWith('/admin') && importer?.replace(/\\/g, '/').includes('lib/supabase/'));
          if (blocked) {
            throw new Error(
              `[Security Violation] Server-only module "${source}" cannot be imported from browser code (${importer ?? 'unknown'}).`,
            );
          }
          return null;
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
          const builtIndex = path.resolve(distDir, 'index.html');
          const built404 = path.resolve(distDir, '404.html');
          if (fs.existsSync(builtIndex)) {
            fs.copyFileSync(builtIndex, built404);
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
