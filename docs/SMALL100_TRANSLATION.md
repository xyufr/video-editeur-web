# SMaLL-100 FR/ZH/EN translation

Supplied package `SMaLL100-Cloudflare-v1` (INT8 ONNX, 19 chunks, 249 556 801 bytes), served from
`/models/small100-fr-zh-en/v1/`, running in `src/workers/small100.worker.ts` with the package's `translator.mjs`
on ONNX Runtime Web (WASM, 1 thread).

* **Direct translation** in all six directions between French, Chinese and English. There is no English pivot and
  no prompt: only the subtitle text goes to the model, with the target language token.
* **Long subtitles**: split at sentence, clause or word boundaries (at most 256 characters, 256 tokens, 48 decode
  steps). Truncated output is retried by halving. Flags (`numbers`, `unknown`, `truncated`, `repeated`, `empty`)
  mark cues to review. The raw text is kept.
* **Workflow**: *AI → Bilingual* (or the AI menu's one-click action). Options: transcription only, translation
  only, or both; whole timeline, selected clip, or in/out range. It shows progress, elapsed time and ETA, cancels,
  retries missing translations, keeps partial results, and never overwrites manually edited translations.

Details and the original validation: [SMALL100_INTEGRATION.md](SMALL100_INTEGRATION.md),
[SMALL100_VALIDATION.md](SMALL100_VALIDATION.md). The 8 regression sentences run through the real worker in
`tests/e2e/small100.spec.ts`.
