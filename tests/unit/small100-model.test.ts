// Real-model regression (Node + ONNX Runtime WASM, the supplied runtime and translator). Skipped when the
// model assets are not installed (npm run small100:install).
// 1. Raw inference must reproduce the reference outputs exactly (no formatting applied). References are the v1
//    package's verified outputs; release 2 (SMaLL100-Cloudflare-v2.zip, new weights) changed one of them:
//    "See you tomorrow!" → « Je te vois demain ! » (v1: « On te reverra demain ! »).
// 2. The app's subtitle pipeline (translateText) on top of the same model: only the optional Chinese
//    punctuation formatting may differ from the raw output.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { TranslationProvider } from '../../src/ai/small100/provider';
import { adaptResult, type TranslatorResult } from '../../src/ai/small100/result';
import { normalizeChinesePunctuation } from '../../src/ai/small100/segment';
import { translateText } from '../../src/ai/small100/translate';
import type { Language } from '../../src/core/types';

const DIR = join(import.meta.dirname, '../../public/models/small100-fr-zh-en/v2');
const have = existsSync(join(DIR, 'manifest.json'));

export const REGRESSION: { text: string; target: Language; source: Language; expected: string }[] = [
  { text: 'Attention, une voiture arrive !', source: 'fr', target: 'zh', expected: '注意,车来了!' },
  { text: 'Je suis arrivé à Paris hier.', source: 'fr', target: 'zh', expected: '我昨天到巴黎了。' },
  { text: 'Le train part à huit heures.', source: 'fr', target: 'zh', expected: '火车8点开车。' },
  { text: 'Où est la gare ?', source: 'fr', target: 'en', expected: 'Where is the station?' },
  { text: '我想喝一杯咖啡。', source: 'zh', target: 'fr', expected: 'Je veux boire un café.' },
  { text: '今天天气很好。', source: 'zh', target: 'en', expected: 'The weather is good today.' },
  { text: 'See you tomorrow!', source: 'en', target: 'fr', expected: 'Je te vois demain !' },
  { text: 'Please close the door.', source: 'en', target: 'zh', expected: '请关门。' },
];

interface Model { translate(t: string, lang: string): Promise<TranslatorResult> }

describe.skipIf(!have)('SMaLL-100 real model (Node WASM)', () => {
  let model: Model;
  let loadMs = 0;
  beforeAll(async () => {
    const started = performance.now();
    const ort = await import(join(DIR, 'runtime/ort.wasm.min.mjs'));
    ort.env.wasm.numThreads = 1;
    const { create } = await import(join(DIR, 'translator.mjs'));
    const manifest = JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8'));
    // Same reconstruction and checks as the app's worker, from local files.
    const load = async (name: string) => {
      const f = manifest.files[name];
      const buf = Buffer.concat(f.parts.map((p: { path: string }) => readFileSync(join(DIR, p.path))));
      if (buf.length !== f.bytes || createHash('sha256').update(buf).digest('hex') !== f.sha256) throw new Error(`${name} failed verification`);
      return new Uint8Array(buf);
    };
    model = await create(ort, load);
    loadMs = performance.now() - started;
  }, 120_000);

  it('raw inference reproduces the 8 verified reference outputs', async () => {
    const rows = [];
    for (const c of REGRESSION) {
      const t0 = performance.now();
      const r = await model.translate(c.text, c.target);
      rows.push({ input: c.text, target: c.target, output: r.text, ms: Math.round(performance.now() - t0) });
      expect(r).toEqual({ text: c.expected, unknown: 0, truncated: false, needsReview: false });
    }
    console.log(`model load ${Math.round(loadMs)} ms\n` + rows.map((r) => `${r.ms} ms  ${r.target}  ${r.input} → ${r.output}`).join('\n'));
  }, 120_000);

  it('the subtitle pipeline adds only optional punctuation formatting', async () => {
    const provider: TranslationProvider = {
      id: 'node', async initialize() {}, async dispose() {},
      async translate(text, _s, target) { return { id: '1', ms: 0, ...adaptResult(await model.translate(text, target)) }; },
    };
    for (const c of REGRESSION) {
      const raw = await translateText(provider, c.text, c.source, c.target, { chinesePunctuation: false });
      expect(raw.text).toBe(c.expected);
      expect(raw.flags).toEqual([]);
      const formatted = await translateText(provider, c.text, c.source, c.target);
      expect(formatted.text).toBe(c.target === 'zh' ? normalizeChinesePunctuation(c.expected) : c.expected);
    }
  }, 120_000);

  it('release 2: a repetition loop is flagged and never pasted as a translation (v1 looped to the length cap)', async () => {
    const provider: TranslationProvider = {
      id: 'node', async initialize() {}, async dispose() {},
      async translate(text, _s, target) { return { id: '1', ms: 0, ...adaptResult(await model.translate(text, target)) }; },
    };
    for (const [text, expected] of [['Merci, merci, merci beaucoup !', '谢谢你！'], ['Non non non non, ce n\'est pas possible.', '不，这是不可能的。']]) {
      const raw = await model.translate(text, 'zh');
      expect(raw).toMatchObject({ needsReview: true, fallback: 'source', reason: 'repetition' });
      const r = await translateText(provider, text, 'fr', 'zh');
      expect(r.text).toBe(expected);
      expect(r.text).not.toContain('Merci');
      expect(r.flags).toContain('repeated');
    }
  }, 120_000);

  it('benchmarks warmed-up subtitle translation (10 cues)', async () => {
    const cues = ['Bonjour à tous.', 'Aujourd\'hui, nous allons visiter le musée.', 'Il ouvre à neuf heures.', 'Les billets coûtent douze euros.', 'Suivez-moi, s\'il vous plaît.',
      'Attention à la marche.', 'Voici la salle principale.', 'Ce tableau date du XVIIe siècle.', 'Vous pouvez prendre des photos.', 'Merci et bonne journée !'];
    const t0 = performance.now();
    const out: string[] = [];
    for (const c of cues) out.push((await model.translate(c, 'zh')).text);
    const ms = performance.now() - t0;
    console.log(`10 cues fr→zh in ${Math.round(ms)} ms (${Math.round(ms / 10)} ms/cue)\n${cues.map((c, i) => `${c} → ${out[i]}`).join('\n')}`);
    expect(out.every((t) => t.length > 0)).toBe(true);
  }, 120_000);
});
