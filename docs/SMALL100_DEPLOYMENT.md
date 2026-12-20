# SMaLL-100: deployment (Cloudflare Workers Free, static assets)

> **Release 2 (2026-12-20):** the site now serves `SMaLL100-Cloudflare-v2.zip` from `/models/small100-fr-zh-en/v2/`. This page describes release 1; see [SMALL100_TRANSLATION.md](SMALL100_TRANSLATION.md).

## Production

| | |
|---|---|
| Worker | `video-editeur` (assets only: no Worker script, no bindings, no R2/KV/D1/DO/AI) |
| Domain | https://video-editor.xyufr.com (Custom Domain, now declared in `wrangler.jsonc`), plus https://video-editeur.vanves.workers.dev |
| Deployed version | `34a7ee75-93e3-46cb-ae75-15c64b671f3a`, build `b128689d3b7f` (same build as `23392d51-…`, redeployed after commit `0318720`) (2026-12-20) |
| Previous version (rollback target) | `7b38dbed-a2f7-4b52-8971-e4d6a70eddfa`, build `9d28a4e3d9d3` |
| Intermediate versions the same day | `3f45fa01-…` (first SMaLL-100 deploy), `ef3b951b-…` (service worker offline fix) |
| Manifest | https://video-editor.xyufr.com/models/small100-fr-zh-en/v1/manifest.json |
| Test page | https://video-editor.xyufr.com/models/small100-fr-zh-en/v1/index.html (307 → `…/v1/`) |
| Worker module | https://video-editor.xyufr.com/models/small100-fr-zh-en/v1/worker.mjs |

## Deploy

```bash
npm run build          # prepare-assets (+ small100:install), tsc, vite, check-dist, verify:small100 --dist
npx wrangler deploy    # same Worker, same domain; only changed files are uploaded
npm run verify:small100 -- --base-url https://video-editor.xyufr.com
E2E_BASE_URL=https://video-editor.xyufr.com npx playwright test tests/e2e/small100.spec.ts tests/e2e/offline-privacy.spec.ts
```

The build fails if the model is missing or altered, if a file is over 25 MiB, or if the security headers are
missing. The ZIP (`docs/model/`) and `public/models/` are not in Git, so do not publish them to a public
repository without deciding to. A Workers Builds / CI deploy would need the assets supplied separately.

## Free plan fit (checked against developers.cloudflare.com, 2026-12-20)

* 25 MiB per asset: the largest file is 20 MiB. There are 305 files; the limit is 20,000.
* Requests that match a static asset do not invoke a Worker. Cloudflare's billing page says they are free and
  unlimited. Model downloads go straight to the asset layer, with no proxy and no Worker CPU.
* No inference, reconstruction or translation happens on Cloudflare.

## Headers (`public/_headers`, merged with the existing rules)

* `/models/*`: `Cache-Control: public, max-age=604800` and `X-Robots-Tag: noindex`. CORP `same-origin`,
  COOP/COEP, nosniff and the site CSP come from `/*` (CORP is not repeated: two values would be joined into an
  invalid header).
* `/models/small100-fr-zh-en/v1/index.html` and `…/v1/`: `! Content-Security-Policy`, then the same policy with
  the SHA-256 of the page's single inline module script added (no `'unsafe-inline'`).
* Measured in production: `.mjs` is `text/javascript`, `.wasm` is `application/wasm`, `.json` is
  `application/json`. `.partNNN` has no Content-Type and no Content-Encoding, and the bytes are identical
  (verified by SHA-256).
* A missing path returns the SPA fallback (`index.html`, 200). The app and `verify-small100` treat `text/html`
  as missing.

## Rollback

```bash
npx wrangler deployments list
npx wrangler rollback 7b38dbed-a2f7-4b52-8971-e4d6a70eddfa   # version before SMaLL-100
# or Dashboard → Workers → video-editeur → Deployments → Rollback
```

A rollback does not touch user data. Installed SMaLL-100 chunks stay in OPFS (the old build ignores them), and
projects stay in IndexedDB. Open clients get the version through the service worker's update prompt. To remove
the model assets for good, delete `public/models/` (or skip `small100:install`), rebuild and redeploy.

## Not changed

Billing plan, DNS records, other Workers, zone settings. Note: the zone injects a bot-detection script
(`/cdn-cgi/challenge-platform`) into HTML pages. The site CSP blocks it on every page; this was already the
case before this change, and nothing depends on it.
