# SMaLL-100 FR/ZH/EN translation

Supplied package `SMaLL100-Cloudflare-v2` (release 2: repaired weights, repetition guard; INT8 ONNX, 19 chunks,
249 552 530 bytes), served from `/models/small100-fr-zh-en/v2/`, running in `src/workers/small100.worker.ts` with the package's `translator.mjs`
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

## Release 2 (SMaLL100-Cloudflare-v2.zip)

* Same API (`create(ort, load)`). Results gain `needsReview`, `fallback`, `suggestedText` and `reason`. When the
  model loops, truncates or answers nothing, it retries once with a repetition guard. If that fails too, it answers
  with the **source** text (`fallback: "source"`). The app never stores that as a translation
  (`src/ai/small100/result.ts`): it uses the suggestion when there is one, or nothing otherwise, flags the cue
  *repeated* for review, and turns a length fallback into a split-and-retry.
* Regression: 7 of the 8 reference sentences are unchanged. "See you tomorrow!" → « Je te vois demain ! » (v1: « On te
  reverra demain ! »).
* Repetition: "Merci, merci, merci beaucoup !" → 谢谢你！ (flagged); v1 produced 谢谢 repeated up to the length
  limit (3.1 s). "Non non non non, ce n'est pas possible." → 不，这是不可能的。 (v1: 不 不 不 不 …).
* Upgrade: a browser with release 1 stored sees *Update available*. Release 2 downloads beside it (249.6 MB, explicit
  click), and release 1 is deleted only after release 2 verifies. Release 1 is no longer served.
