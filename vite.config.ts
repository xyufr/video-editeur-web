import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import { defaultClientConditions, type Plugin } from 'vite';

/** Writes dist/sw.js with the list of app-shell files of this build and a version derived from their content. */
function serviceWorker(): Plugin {
  return {
    name: 'vew-service-worker',
    apply: 'build',
    closeBundle() {
      const dist = join(import.meta.dirname, 'dist');
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
          const full = join(dir, name);
          if (statSync(full).isDirectory()) walk(full); else files.push('/' + relative(dist, full).split('\\').join('/'));
        }
      };
      walk(dist);
      const shell = files.filter((f) => (f.startsWith('/assets/') && !f.includes('ai-runtime')) || ['/index.html', '/manifest.webmanifest'].includes(f) || f.startsWith('/icons/'));
      const hash = createHash('sha256');
      for (const f of shell.sort()) hash.update(f).update(readFileSync(join(dist, f)));
      const version = hash.digest('hex').slice(0, 12);
      const template = readFileSync(join(import.meta.dirname, 'src/pwa/sw-template.js'), 'utf8');
      writeFileSync(join(dist, 'sw.js'), template.replace('__VERSION__', version).replace('__PRECACHE__', JSON.stringify(['/', ...shell])));
      writeFileSync(join(dist, 'version.json'), JSON.stringify({ version, builtAt: new Date().toISOString() }));
    },
  };
}

// Cross-origin isolation enables SharedArrayBuffer (multi-threaded WASM for local AI).
// The same headers are served in production by public/_headers.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorker()],
  server: { headers: isolation },
  preview: { headers: isolation },
  // ONNX Runtime: use the build that loads its WebAssembly from wasmPaths (served from /ai-runtime in parts)
  // instead of the bundle that makes Vite emit a 25.6 MiB .wasm asset (over the Cloudflare per-file limit).
  resolve: { conditions: ['onnxruntime-web-use-extern-wasm', ...defaultClientConditions] },
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes('node_modules/@huggingface') || id.includes('node_modules/onnxruntime')) return 'ai-runtime';
          if (id.includes('node_modules/mediabunny')) return 'mediabunny';
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler')) return 'react';
          return undefined;
        },
      },
    },
  },
  optimizeDeps: { exclude: ['@huggingface/transformers'] },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
});
