# SMaLL-100: validation report (2026-12-20)

Environment: Mac mini M2 Pro, 16 GB, macOS 26, Chrome 159 (Playwright `channel: chrome`, isolated profiles),
Node 22. Production: https://video-editor.xyufr.com, version `23392d51-fa53-4600-962b-77534b0e8f26`.

## Passed

### Package integrity
| Check | Result |
|---|---|
| ZIP | 168,323,061 bytes, SHA-256 `edec8294…` matches |
| `manifest.json` SHA-256 | `03c1aa8d…` matches (pinned in the app) |
| Chunks | 19, total 249,556,801 bytes, largest 20 MiB, every SHA-256 matches |
| Package `node test.mjs` | 8/8 |
| `npm run verify:small100` (source, `--dist`, `--base-url` production) | PASSED (production: 9.6 s) |

### Automated tests
| Suite | Result |
|---|---|
| Unit (Vitest), whole project | 121 passed |
| Real model in Node (ORT) | raw 8/8 exact, pipeline formatting only, 10 cues 2.7 s |
| Typecheck, ESLint, i18n (533 keys, 0 missing) | clean |
| Local E2E, `E2E_AI=1` (22 existing + OPUS-MT + bilingual + 6 SMaLL-100) | 30/30 |
| Production E2E, final version: `small100.spec` (6) + `offline-privacy.spec` (2) | 8/8 |
| Production E2E, previous version `ef3b951b` (same app code apart from the storage counter): editor, export, offline, privacy | 22/22; `ai.spec` + `bilingual.spec` passed |
| Standalone test page under the production CSP | 8/8 |

### Browser regression (8 fixed cases, real browser, fresh install)
All 8 outputs were identical to the package's reference, at 316–1343 ms per sentence (the first includes the
model load).

### Translations in the app (fr → zh unless noted)
| Source | Output |
|---|---|
| Bonjour à tous. | 大家好。 |
| Aujourd'hui, nous allons visiter le musée. | 今天我们去参观博物馆。 |
| Il ouvre à neuf heures. | 九点开门。 |
| Les billets coûtent douze euros. | 票价为12欧元。 |
| - Tu viens ?<br>- Oui, j'arrive. | - 你来吗？<br>- 是的，我来。 |
| GUIDE : Suivez-moi, s'il vous plaît. | GUIDE : 请跟着我。 |
| Merci et bonne journée ! (Node, raw) | 谢谢你,好日子! |
| Bilingual: « Bonjour à tous. Aujourd'hui, nous allons parler de la vie de Paris. » | 大家好，今天我们要讲巴黎生活。 |
| Bilingual: « C'est une très belle ville. » | 这是一个非常漂亮的城市。 |

A long sentence was split, translated in pieces and joined, with no `truncated` flag left.

### E2E scenarios
* **A (first download)**: consent dialog, real byte progress, all 19 chunks stored in OPFS, verification,
  status *Installed*. A reload keeps it installed, with 0 chunk requests.
* **B (subtitle translation)**: FR track → ZH track with the same timing, links, and dialogue and speaker labels
  kept.
* **C (bilingual one-click)**: Whisper tiny (WASM) + SMaLL-100. The source cues were committed first. One ZH cue
  edited by hand stayed edited after a retranslation. The style was changed, the project saved and reloaded,
  and MP4 (H.264 + AAC, burned FR above ZH, checked visually) and ZH SRT exported.
* **D (offline)**: network cut, reload, translation still works, 0 requests leave the origin.
* **E (interruption / repair)**: pause and resume fetch only missing chunks. Cancel deletes. One chunk corrupted
  in storage → detected at load → *Repair (1 chunk)* fetched only that chunk.
* **F (privacy)**: during download and translation, no request goes to a host other than the site; no
  subtitle text is sent anywhere.
* **G (regression)**: the 8 cases above.

### Benchmarks (Chrome 159, M2 Pro, `scripts/bench-small100.mjs`, local `wrangler dev`)
| Measure | Value |
|---|---|
| Download + verify (local server) | 6.5 s |
| First translation, cold (load + 1 sentence) | 969 ms |
| Warm sentence | 244–373 ms |
| First translation after a reload | 878 ms |
| 10 / 100 / 500 cues | 4.0 s / 41.5 s / 208 s (~0.40 s per cue) |
| UI during the batches | 0 long tasks, largest frame gap 17 ms |
| Memory (UA-specific) | 14 MB before → 403 MB loaded → 406 MB after the batches |
| Workers | 1, reused |

Production download time depends on the user's connection. It was not measured as a benchmark: about 250 MB
at 50 Mbit/s is roughly 40 s.

### Deployment checks (production)
Content types (`.mjs` text/javascript, `.wasm` application/wasm, `.json` application/json), no compression
on chunks, `Cache-Control: public, max-age=604800`, CORP same-origin, COOP/COEP (`crossOriginIsolated`), test
page CSP with the script hash, `version.json` = build `b128689d3b7f`, custom domain unchanged.

## Not verified

* Safari and Firefox, mobile browsers, Windows/Linux.
* The IndexedDB fallback in a real browser (unit-tested only).
* Whisper small (WebGPU) in the bilingual pipeline: E2E uses Whisper tiny on WASM.
* A real `QuotaExceededError` (code path unit-tested; not triggered in a browser).
* Bilingual layouts at 9:16 / 1:1 and dedicated bilingual styles (reverse order, separate colours): the
  existing per-track styling is used, with no specific feature or test added.
* Real-world download speed and resume after a network drop on a slow production link (tested locally with
  forced interruptions).
* Translation quality beyond the fixed cases: no human evaluation.

## Bugs found by this validation and fixed

1. A dialogue cue lost its line structure when merged into a sentence group.
2. *Test translation* did not report a corrupted chunk to the card.
3. Offline import of the runtime failed because `vite preview` sends `Vary: Origin` (the SW now ignores Vary).
4. Pre-existing, production only: an offline reload failed (`ERR_FAILED`) because Cloudflare redirects
   `/index.html` → `/` and the cached response was a redirect. The SW fallback was fixed and verified live.
5. The Models tab's storage total did not include SMaLL-100.

## Console messages seen (harmless)
* CSP blocks `/cdn-cgi/challenge-platform/…`, the zone's injected bot-detection script (zone setting, not
  changed).
* ORT: "Unknown CPU vendor" warning.
