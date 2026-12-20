# Deployment (Cloudflare Workers Static Assets, Free plan)

The app is a static site. `wrangler.jsonc` defines a Worker with **assets only**: no Worker script, no bindings,
no KV/R2/D1, and no paid service. Cloudflare serves `dist/` directly, with SPA fallback to `index.html`.

> **Current deployment** (2026-12-20): https://video-editor.xyufr.com (Custom Domain, declared in
> `wrangler.jsonc` under `routes`) and https://video-editeur.vanves.workers.dev, version
> `34a7ee75-93e3-46cb-ae75-15c64b671f3a`, build `b128689d3b7f` (same build as `23392d51-…`, redeployed after commit `0318720`) (SMaLL-100 integration). Previous version:
> `7b38dbed-a2f7-4b52-8971-e4d6a70eddfa`. See [SMALL100_DEPLOYMENT.md](SMALL100_DEPLOYMENT.md) for the model
> assets, their headers and the rollback.
>
> Checked on the live URL: security headers (CSP, COOP/COEP, nosniff, no-referrer), `crossOriginIsolated`,
> SPA fallback for navigations, cache headers, service worker registration, and an import + MP4 export
> (H.264 + AAC, verified with ffprobe) with zero requests leaving the origin.

## Local development

```bash
npm ci
npm run dev            # http://localhost:5173 (COOP/COEP headers set by Vite)
npm run typecheck && npm run lint && npm test
npm run test:e2e       # builds fixtures with ffmpeg, runs Playwright against `vite preview`
E2E_AI=1 npx playwright test tests/e2e/ai.spec.ts   # optional, downloads ~150 MB of models
```

Requirements: Node ≥ 20.19, Google Chrome (Playwright uses `channel: 'chrome'`), and ffmpeg/ffprobe for E2E.

## Build

```bash
npm run build          # copies assets, tsc -b, vite build, then scripts/check-dist.mjs
npm run preview        # http://localhost:4173, serves dist/ with the production headers
```

`check-dist` fails the build if any file exceeds 25 MiB (the Workers asset limit), if there are ≥ 20 000 files, if
the security headers or required files are missing, if inline scripts or AI code end up in the startup bundle, or
if anything looks like a secret. Current output: about 280 files, about 50 MiB in total, largest file 20 MiB (one
part of the ONNX Runtime wasm), about 1.3 MB of startup JS + CSS.

## Wrangler authentication

```bash
npx wrangler login          # opens the browser (OAuth); or, for CI:
export CLOUDFLARE_API_TOKEN=…   # token with "Workers Scripts: Edit" (+ "Workers Routes: Edit" for custom domains)
export CLOUDFLARE_ACCOUNT_ID=…
```

Never commit tokens. The frontend contains no secrets.

## Deploy

```bash
npm run deploy:dry     # build + wrangler deploy --dry-run (no upload)
npm run deploy         # build + wrangler deploy → https://video-editeur.<account-subdomain>.workers.dev
```

## Custom domain

The production domain `video-editor.xyufr.com` is configured (see above). The procedure for adding another one:

### Example: `video.xyufr.com`

Prerequisite: the zone `xyufr.com` is active on the same Cloudflare account.

1. In `wrangler.jsonc`, uncomment:
   ```jsonc
   "routes": [{ "pattern": "video.xyufr.com", "custom_domain": true }]
   ```
2. Run `npm run deploy`. Wrangler creates the Custom Domain, which adds a proxied DNS record and certificate for
   `video.xyufr.com`. Check first that no existing record for `video` would be replaced.
3. Keep `workers_dev: true` if the workers.dev URL should stay reachable, or set it to `false`.

## GitHub auto-deploy

Option A, **Workers Builds** (Cloudflare dashboard → Workers → video-editeur → Settings → Builds → connect the
repository): build command `npm ci && npm run build`, deploy command `npx wrangler deploy`, production branch
`main`.

Option B, a GitHub Actions workflow (not committed; add it when ready):

```yaml
name: deploy
on: { push: { branches: [main] } }
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: npm }
      - run: npm ci && npm run typecheck && npm run lint && npm test && npm run build
      - run: npx wrangler deploy
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
```

## Rollback

```bash
npx wrangler deployments list
npx wrangler rollback <version-id>     # or Dashboard → Workers → video-editeur → Deployments → Rollback
```

Clients pick up the rolled-back version through the service worker's update prompt. The SW is versioned by
build hash, and `sw.js`/`index.html` are served with `Cache-Control: no-cache`.

## Caching

| Path | Cache-Control |
|---|---|
| `/assets/*` (hashed) | `public, max-age=31536000, immutable` |
| `/fonts/*` | 30 days |
| `/ai-runtime/*` | 7 days |
| `/`, `/index.html`, `/sw.js`, `/manifest.webmanifest` | `no-cache` |

## Cost

Workers Free plan. Requests for static assets are free and unlimited, and do not count against the
100 000 Worker requests per day, because no Worker script runs. Storage of assets is included. There is no
backend, no database, no R2/KV and no egress charge, so the expected cost is **$0/month**. Model files come
from Hugging Face, not from Cloudflare.

Limits that matter: 25 MiB per asset file and 20 000 files per version, both enforced by `check-dist`.
