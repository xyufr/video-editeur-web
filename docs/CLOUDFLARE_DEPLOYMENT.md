# Cloudflare deployment (Workers Free)

* **Worker**: `video-editeur`. Static assets only: no Worker script, no bindings, no paid services.
  `wrangler.jsonc` serves `./dist` with SPA fallback and keeps the custom domain `video-editor.xyufr.com`
  (`routes[].custom_domain`). `workers_dev` stays on; `preview_urls` is off.
* **Limits** (Free): at most 20 000 files and 25 MiB per file. `scripts/check-dist.mjs` and `verify-models --dist`
  enforce them. The largest model chunk is 20 MiB, and the build holds about 350 files.
* **Model URLs** (same origin; the source holds relative paths only):
  * catalog `/models/catalog.json`
  * Whisper `/models/whisper-small/webgpu-fp16/v1/{manifest.json, worker.mjs, index.html}`
  * SMaLL-100 `/models/small100-fr-zh-en/v1/{manifest.json, worker.mjs, index.html}`
* **Caching** (`public/_headers`): versioned model directories get
  `public, max-age=31536000, immutable` (a new release uses a new `vN/` path). `catalog.json` is `no-cache`.
  `/models/*` gets `X-Robots-Tag: noindex`. Hashed `/assets/*` are immutable. HTML and `sw.js` are revalidated.
* **Security headers**: COOP `same-origin`, COEP `require-corp`, CORP `same-origin`, and a CSP whose
  `connect-src` is `'self' blob: data:` (no third-party host). The SMaLL-100 test page has its own CSP with
  the hash of its inline script.
* **SPA fallback detection**: a missing model file returns `index.html` with status 200. The download manager
  and `verify:production` refuse `text/html` for any non-HTML model path.

## Deploy

```bash
npm run build            # installs/verifies models, builds, checks dist (fails on any mismatch)
npx wrangler deploy      # uploads only changed assets
npm run verify:production
E2E_BASE_URL=https://video-editor.xyufr.com npx playwright test tests/e2e/small100.spec.ts tests/e2e/whisper.spec.ts
```

## Rollback

```bash
npx wrangler deployments list
npx wrangler rollback <version-id>
```

Version history and the versions verified at each step are in [PRODUCTION_VALIDATION.md](PRODUCTION_VALIDATION.md).
