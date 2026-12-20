# Model installation (build time)

The two supplied packages in `docs/model/` (git-ignored, never deployed as ZIPs) are installed into
`public/models/` (also git-ignored) by `npm run models:install`. `npm run build` runs this automatically through
`scripts/prepare-assets.mjs`, and the build fails if a package is missing or does not verify.

| Package | ZIP bytes | ZIP SHA-256 | Installed to | Model bytes | Chunks |
|---|---|---|---|---|---|
| Whisper-small-WebGPU-FP16-Cloudflare-v1.zip | 454 797 538 | `9cc0fe24…8e05` | `/models/whisper-small/webgpu-fp16/v1/` | 489 590 483 | 24 ONNX (+11 config files) |
| SMaLL100-Cloudflare-v2.zip | 168 188 048 | `413401e5…177e` | `/models/small100-fr-zh-en/v2/` (the archive's `…/v1/` directory) | 249 552 530 | 19 |

Recommended bundle: **739 143 013 bytes** (739.1 MB / 704.9 MiB).

SMaLL-100 release 2 replaces release 1 (`SMaLL100-Cloudflare-v1.zip`, 249 556 801 bytes). Its archive keeps the `v1` directory and manifest version for drop-in use. This site serves it from `v2/` instead, so the year-long immutable cache of the old URLs and the service worker's runtime cache can never mix v1 and v2 files. `models.config.mjs` maps the archive directory (`zip.root`) to the served path.

## Scripts

| Command | What it does |
|---|---|
| `npm run models:install` | For each package: checks the ZIP size and SHA-256 and lists its members (rejecting absolute paths, `..`, backslashes). Runs `unzip -t`, extracts only `public/<path>/` into a temporary directory and verifies it there, then copies it into `public/`. Writes `public/models/catalog.json`. Already-verified installs are kept. |
| `npm run models:verify` | Verifies `public/models/`: manifest SHA-256 and identity, every chunk's size and SHA-256, each reconstructed file's SHA-256, pinned logical files (Whisper encoder/decoder), SMaLL-100 vocabulary size, runtime files (WASM magic), 25 MiB per-file limit, and the catalog. |
| `node scripts/verify-models.mjs --dist` | The same checks on `dist/` (last step of `npm run build`). |
| `npm run verify:production` | The same checks over HTTPS against the live site. Also checks content types, that no SPA HTML fallback is served for model paths, `immutable` caching on chunks, no content-encoding on chunks, CORP, and the test pages' CSP. |
| `npm run models:test` | Unit tests for the manager/store and SMaLL-100. |

Every script exits non-zero on the first failure. The supplied ONNX graphs, weights, vocabulary and shards are
used unchanged: nothing is re-quantized, re-split or replaced.
