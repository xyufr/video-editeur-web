// SMaLL-100 integration: text segmentation, review flags, translation orchestration, project merge rules,
// engine selection, the worker adapter (fake worker) and the download manager (fake network, memory store,
// real model chunks when public/models is installed).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Small100Manager, type StorageDeps } from '../../src/ai/small100/download';
import { allParts, parseManifest, SMALL100_MANIFEST_SHA256, SMALL100_VERSION, type Small100Manifest } from '../../src/ai/small100/meta';
import { ProviderError, Small100Provider, type TranslationProvider } from '../../src/ai/small100/provider';
import { halve, hasRepetition, joinPieces, normalizeChinesePunctuation, reviewFlags, SAFE_CHARS, splitForModel, unitsFor } from '../../src/ai/small100/segment';
import type { ChunkStore, InstallRecord } from '../../src/ai/models/store';
import { translateCuesSmall100, translateText } from '../../src/ai/small100/translate';
import { newProject } from '../../src/core/project';
import type { Cue, Project } from '../../src/core/types';
import { isEditedTranslation, mergeTranslations, planTranslation, resolveEngine } from '../../src/state/translation';

describe('segmentation', () => {
  it('keeps short text whole and splits long text at sentence, clause and word boundaries', () => {
    expect(splitForModel('Je suis arrivé à Paris hier.')).toEqual(['Je suis arrivé à Paris hier.']);
    const long = 'Nous sommes partis tôt le matin. Le train était plein, il faisait chaud, et personne ne parlait. Arrivés à Lyon, nous avons cherché un hôtel près de la gare, mais tout était complet jusqu\'au lendemain soir.';
    const parts = splitForModel(long, 80);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect([...p].length).toBeLessThanOrEqual(80);
    expect(parts.join(' ').replace(/\s+/g, ' ')).toBe(long);
    const words = splitForModel('mot '.repeat(100).trim(), 50);
    for (const p of words) expect([...p].length).toBeLessThanOrEqual(50);
    const han = splitForModel('长'.repeat(400));
    for (const p of han) expect([...p].length).toBeLessThanOrEqual(SAFE_CHARS);
    expect(han.join('')).toBe('长'.repeat(400));
  });

  it('keeps dialogue dashes and speaker labels, joins wrapped lines', () => {
    expect(unitsFor('Je suis arrivé\nà Paris hier.')).toEqual({ units: [{ prefix: '', text: 'Je suis arrivé à Paris hier.' }], joiner: '\n' });
    expect(unitsFor('- Oui ?\n- Non.').units).toEqual([{ prefix: '- ', text: 'Oui ?' }, { prefix: '- ', text: 'Non.' }]);
    expect(unitsFor('MARIE : Bonjour.').units).toEqual([{ prefix: 'MARIE : ', text: 'Bonjour.' }]);
    expect(unitsFor('[Narrateur] Il était une fois.').units[0].prefix).toBe('[Narrateur] ');
    expect(unitsFor('Attention : une voiture arrive !').units).toEqual([{ prefix: '', text: 'Attention : une voiture arrive !' }]);
    expect(unitsFor('我们\n到了。').units[0].text).toBe('我们到了。');
  });

  it('halves at the best boundary and joins pieces per language', () => {
    expect(halve('Il pleut beaucoup, nous restons à la maison.')).toEqual(['Il pleut beaucoup,', 'nous restons à la maison.']);
    expect(halve('court')).toBeNull();
    expect(joinPieces(['我昨天到了。', '火车很满。'], 'zh')).toBe('我昨天到了。火车很满。');
    expect(joinPieces(['Hello.', 'World.'], 'en')).toBe('Hello. World.');
  });

  it('normalizes Chinese punctuation conservatively and flags problems', () => {
    expect(normalizeChinesePunctuation('注意,车来了!')).toBe('注意，车来了！');
    expect(normalizeChinesePunctuation('火车8点开车。')).toBe('火车8点开车。');
    expect(normalizeChinesePunctuation('Paris, France')).toBe('Paris, France');
    expect(reviewFlags('Le train part à 8 h.', '火车8点开车。', { unknown: 0, truncated: false })).toEqual([]);
    expect(reviewFlags('Il a 25 ans.', '他岁了。', { unknown: 0, truncated: false })).toEqual(['numbers']);
    expect(reviewFlags('x', '', { unknown: 1, truncated: true })).toEqual(['unknown', 'truncated', 'empty']);
    expect(hasRepetition('病毒病毒病毒病毒')).toBe(true);
    expect(hasRepetition('我昨天到巴黎了。')).toBe(false);
    expect(reviewFlags('Bonjour', '你好你好你好', { unknown: 0, truncated: false })).toEqual(['repeated']);
  });
});

/** A provider answering from a function, recording what the model received. */
function fakeProvider(answer: (text: string, target: string) => { text: string; unknown?: number; truncated?: boolean }): TranslationProvider & { calls: { text: string; source: string; target: string }[] } {
  const calls: { text: string; source: string; target: string }[] = [];
  return {
    id: 'fake', calls,
    async initialize() {},
    async dispose() {},
    async translate(text, source, target, signal) {
      if (signal?.aborted) throw new ProviderError('cancelled', 'cancelled');
      calls.push({ text, source, target });
      const a = answer(text, target);
      if (signal?.aborted) throw new ProviderError('cancelled', 'cancelled');
      return { id: String(calls.length), text: a.text, unknown: a.unknown ?? 0, truncated: a.truncated ?? false, ms: 1 };
    },
  };
}

describe('translateText / translateCuesSmall100', () => {
  it('sends only the subtitle text (no prompt), directly to the target language', async () => {
    const p = fakeProvider(() => ({ text: '我昨天到巴黎了。' }));
    const r = await translateText(p, 'Je suis arrivé à Paris hier.', 'fr', 'zh');
    expect(p.calls).toEqual([{ text: 'Je suis arrivé à Paris hier.', source: 'fr', target: 'zh' }]);
    expect(r).toEqual({ text: '我昨天到巴黎了。', flags: [], raw: ['我昨天到巴黎了。'] });
  });

  it('retries truncated output on shorter pieces with a bounded depth', async () => {
    const p = fakeProvider((text) => ({ text: `<${text.length}>`, truncated: text.length > 20 }));
    const r = await translateText(p, 'Une phrase assez longue, avec une virgule au milieu.', 'fr', 'en');
    expect(p.calls.length).toBeGreaterThan(1);
    expect(p.calls.length).toBeLessThanOrEqual(1 + 2 + 4);
    expect(r.text).not.toBe('');
    const always = fakeProvider(() => ({ text: 'x', truncated: true }));
    const r2 = await translateText(always, 'Une phrase assez longue, avec une virgule au milieu.', 'fr', 'en');
    expect(always.calls.length).toBeLessThanOrEqual(7);
    expect(r2.flags).toContain('truncated');
  });

  it('keeps dialogue structure and flags unknown tokens', async () => {
    const p = fakeProvider((text) => ({ text: text === 'Oui ?' ? '是吗？' : '不。', unknown: text === 'Non.' ? 1 : 0 }));
    const r = await translateText(p, '- Oui ?\n- Non.', 'fr', 'zh');
    expect(r.text).toBe('- 是吗？\n- 不。');
    expect(r.flags).toEqual(['unknown']);
  });

  it('creates linked target cues with the same timing, machine text and review flags; partial on cancel', async () => {
    const src: Cue[] = [
      { id: 'a', language: 'fr', start: 0, end: 1000, text: 'Je suis arrivé' },
      { id: 'b', language: 'fr', start: 1000, end: 2000, text: 'à Paris hier.' },
      { id: 'c', language: 'fr', start: 3000, end: 4000, text: 'Où est la gare ?' },
    ];
    const p = fakeProvider((text) => ({ text: text.startsWith('Je') ? '我昨天到了巴黎。' : '车站在哪里？' }));
    const r = await translateCuesSmall100(p, src, 'fr', 'zh', () => {});
    expect(p.calls.map((c) => c.text)).toEqual(['Je suis arrivé à Paris hier.', 'Où est la gare ?']);
    expect(r.cues.map((c) => [c.sourceID, c.start, c.end, c.language])).toEqual([['a', 0, 1000, 'zh'], ['b', 1000, 2000, 'zh'], ['c', 3000, 4000, 'zh']]);
    expect(r.cues.every((c) => c.mt === c.text)).toBe(true);
    expect(r.cues.map((c) => c.text).join('')).toBe('我昨天到了巴黎。车站在哪里？');

    // A dialogue cue keeps one line per speaker, even after a cue that does not end a sentence.
    const dlg = fakeProvider((text) => ({ text: text === 'Tu viens ?' ? '你来吗？' : text === "Oui, j'arrive." ? '是的，我来。' : '那么' }));
    const r2 = await translateCuesSmall100(dlg, [{ id: 'x', language: 'fr', start: 0, end: 900, text: 'Alors' }, { id: 'y', language: 'fr', start: 1000, end: 2000, text: "- Tu viens ?\n- Oui, j'arrive." }], 'fr', 'zh', () => {});
    expect(r2.cues.find((c) => c.sourceID === 'y')!.text).toBe('- 你来吗？\n- 是的，我来。');

    const ctrl = new AbortController();
    const slow = fakeProvider((text) => { if (text.startsWith('Où')) ctrl.abort(); return { text: '好' }; });
    const partial = await translateCuesSmall100(slow, src, 'fr', 'zh', () => {}, { signal: ctrl.signal });
    expect(partial.cancelled).toBe(true);
    expect([...partial.translated]).toEqual(['a', 'b']);
  });
});

describe('project merge rules and engine choice', () => {
  const project = (cues: Cue[]): Project => ({ ...newProject(), cues });
  const fr = (id: string, start: number): Cue => ({ id, language: 'fr', start, end: start + 900, text: `fr ${id}` });

  it('protects hand-edited translations and resumes only untranslated cues', () => {
    const p = project([fr('a', 0), fr('b', 1000), fr('c', 2000),
      { id: 'za', language: 'zh', start: 0, end: 900, text: '改过', mt: '原来', sourceID: 'a' },
      { id: 'zb', language: 'zh', start: 1000, end: 1900, text: '机器', mt: '机器', sourceID: 'b' }]);
    expect(isEditedTranslation(p.cues[3])).toBe(true);
    expect(planTranslation(p, 'fr', 'zh', { onlyUntranslated: false, overwriteEdited: false })).toMatchObject({ protectedCount: 1 });
    expect(planTranslation(p, 'fr', 'zh', { onlyUntranslated: false, overwriteEdited: false }).source.map((c) => c.id)).toEqual(['b', 'c']);
    expect(planTranslation(p, 'fr', 'zh', { onlyUntranslated: true, overwriteEdited: false }).source.map((c) => c.id)).toEqual(['c']);
    expect(planTranslation(p, 'fr', 'zh', { onlyUntranslated: false, overwriteEdited: true }).source.map((c) => c.id)).toEqual(['a', 'b', 'c']);

    const fresh: Cue[] = [{ id: 'nb', language: 'zh', start: 1000, end: 1900, text: '新', mt: '新', sourceID: 'b' }];
    const merged = mergeTranslations(p, 'zh', fresh, new Set(['b']), { replaceAll: true, keepEdited: true });
    expect(merged.cues.filter((c) => c.language === 'zh').map((c) => c.id)).toEqual(['za', 'nb']);
    expect(merged.showChinese).toBe(true);
    // A cancelled run removes only what it replaced.
    const withImported = project([...p.cues, { id: 'imp', language: 'zh', start: 5000, end: 6000, text: '导入' }]);
    const cancelled = mergeTranslations(withImported, 'zh', fresh, new Set(['b']), { replaceAll: false, keepEdited: true });
    expect(cancelled.cues.filter((c) => c.language === 'zh').map((c) => c.id).sort()).toEqual(['imp', 'nb', 'za']);
  });

  it('never silently switches an explicit SMaLL-100 choice', () => {
    expect(resolveEngine('small100', false, true)).toBe('small100');
    expect(resolveEngine('auto', true, true)).toBe('small100');
    expect(resolveEngine('auto', false, true)).toBe('opus');
    expect(resolveEngine('auto', false, false)).toBeNull();
    expect(resolveEngine('opus', true, false)).toBe('opus');
  });
});

describe('Small100Provider (fake worker)', () => {
  type Msg = { type: string; id: string; text?: string; lang?: string };
  function fakeWorker(handler: (m: Msg, reply: (r: object) => void) => void) {
    const created: { terminated: boolean }[] = [];
    const factory = () => {
      const w = { onmessage: null as null | ((e: { data: object }) => void), onerror: null, onmessageerror: null, terminated: false,
        postMessage(m: Msg) { setTimeout(() => handler(m, (r) => { if (!w.terminated) w.onmessage?.({ data: r }); }), 1); },
        terminate() { w.terminated = true; } };
      created.push(w);
      return w as unknown as Worker;
    };
    return { factory, created };
  }

  it('maps results to requests, reuses one worker, recovers after a timeout and honours cancel', async () => {
    let hang = false;
    const fw = fakeWorker((m, reply) => {
      if (m.type === 'init') return reply({ type: 'ready', id: m.id, ms: 5 });
      if (hang) return;
      reply({ type: 'result', id: m.id, text: `${m.lang}:${m.text}`, unknown: 0, truncated: false, ms: 1 });
    });
    const p = new Small100Provider({ createWorker: fw.factory, timeoutMs: 50, loadTimeoutMs: 50, idleMs: 0, base: 'http://x/' });
    await p.initialize();
    const [a, b] = await Promise.all([p.translate('un', 'fr', 'zh'), p.translate('deux', 'fr', 'en')]);
    expect([a.text, b.text]).toEqual(['zh:un', 'en:deux']);
    expect(a.id).not.toBe(b.id);
    expect(fw.created.length).toBe(1);
    hang = true;
    await expect(p.translate('trois', 'fr', 'zh')).rejects.toMatchObject({ code: 'timeout' });
    expect(fw.created[0].terminated).toBe(true);
    hang = false;
    expect((await p.translate('quatre', 'fr', 'zh')).text).toBe('zh:quatre');
    expect(fw.created.length).toBe(2);
    // A dialogue cue keeps one line per speaker, even after a cue that does not end a sentence.
    const dlg = fakeProvider((text) => ({ text: text === 'Tu viens ?' ? '你来吗？' : text === "Oui, j'arrive." ? '是的，我来。' : '那么' }));
    const r2 = await translateCuesSmall100(dlg, [{ id: 'x', language: 'fr', start: 0, end: 900, text: 'Alors' }, { id: 'y', language: 'fr', start: 1000, end: 2000, text: "- Tu viens ?\n- Oui, j'arrive." }], 'fr', 'zh', () => {});
    expect(r2.cues.find((c) => c.sourceID === 'y')!.text).toBe('- 你来吗？\n- 是的，我来。');

    const ctrl = new AbortController();
    hang = true;
    const pending = p.translate('cinq', 'fr', 'zh', ctrl.signal);
    ctrl.abort();
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    await expect(p.translate('x', 'de', 'zh')).rejects.toBeInstanceOf(ProviderError);
    await p.dispose();
  });

  it('reports corrupted chunks and not-installed errors', async () => {
    const fw = fakeWorker((m, reply) => reply({ type: 'error', id: m.id, error: 'corrupted: encoder.onnx.part003', code: 'corrupted', parts: ['encoder.onnx.part003'] }));
    const p = new Small100Provider({ createWorker: fw.factory, idleMs: 0, base: 'http://x/' });
    const seen = vi.fn();
    p.onCorrupted = seen;
    await expect(p.translate('a', 'fr', 'zh')).rejects.toMatchObject({ code: 'corrupted', parts: ['encoder.onnx.part003'] });
    expect(seen).toHaveBeenCalledWith(['encoder.onnx.part003']);
  });

  it('honours AbortSignal even on cached translations and clears cache on dispose', async () => {
    let calls = 0;
    const fw = fakeWorker((m, reply) => {
      if (m.type === 'init') return reply({ type: 'ready', id: m.id, ms: 1 });
      calls++;
      reply({ type: 'result', id: m.id, text: `v${calls}:${m.text}`, unknown: 0, truncated: false, ms: 2 });
    });
    const p = new Small100Provider({ createWorker: fw.factory, idleMs: 0, base: 'http://x/' });
    expect((await p.translate('bonjour', 'fr', 'zh')).text).toBe('v1:bonjour');
    expect((await p.translate('bonjour', 'fr', 'zh')).text).toBe('v1:bonjour');
    expect(calls).toBe(1);

    const aborted = new AbortController();
    aborted.abort();
    await expect(p.translate('bonjour', 'fr', 'zh', aborted.signal)).rejects.toMatchObject({ code: 'cancelled' });

    await p.dispose();
    expect((await p.translate('bonjour', 'fr', 'zh')).text).toBe('v2:bonjour');
    expect(calls).toBe(2);
    await p.dispose();
  });
});

// ------------------------------------------------------------------ download manager

class MemoryStore implements ChunkStore {
  readonly kind = 'opfs' as const;
  files = new Map<string, Uint8Array<ArrayBuffer>>();
  record: InstallRecord | null = null;
  async read(p: string) { return this.files.get(p) ?? null; }
  async write(p: string, d: Uint8Array<ArrayBuffer>) { this.files.set(p, d.slice()); }
  async remove(p: string) { this.files.delete(p); }
  async list() { return [...this.files].map(([path, d]) => ({ path, size: d.byteLength })); }
  async readRecord() { return this.record ? structuredClone(this.record) : null; }
  async writeRecord(r: InstallRecord) { this.record = structuredClone(r); }
  async clear() { this.files.clear(); this.record = null; }
}

const MODEL_DIR = join(import.meta.dirname, '../../public/models/small100-fr-zh-en/v2');
const haveModel = existsSync(join(MODEL_DIR, 'manifest.json'));

describe.skipIf(!haveModel)('Small100Manager (real chunks, fake network)', () => {
  const files = new Map<string, Buffer>();
  const read = (p: string) => { if (!files.has(p)) files.set(p, readFileSync(join(MODEL_DIR, p))); return files.get(p)!; };

  function server(opts: { corruptOnce?: string; html?: string; delayMs?: number } = {}) {
    let active = 0;
    const stats = { maxActive: 0, requests: [] as string[] };
    const corrupted = new Set<string>();
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const name = new URL(String(input)).pathname.split('/').pop()!;
      if (/\.part\d+$/.test(name)) stats.requests.push(name);
      if (opts.html === name) return new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } });
      active++; stats.maxActive = Math.max(stats.maxActive, active);
      try {
        if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
        if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
        let body = read(name);
        if (opts.corruptOnce === name && !corrupted.has(name)) { corrupted.add(name); body = Buffer.from(body); body[100] ^= 0xff; }
        return new Response(new Uint8Array(body), { headers: { 'content-type': name.endsWith('.json') ? 'application/json' : 'application/octet-stream' } });
      } finally { active--; }
    }) as typeof fetch;
    return { fetcher, stats };
  }
  const deps = (store: MemoryStore): StorageDeps => ({ store: async () => store, purge: async () => store.clear(), versions: async () => (store.record ? [SMALL100_VERSION] : []) });

  it('downloads all 19 chunks with at most 3 in flight, verifies, and marks installed', async () => {
    const store = new MemoryStore();
    const { fetcher, stats } = server({ delayMs: 2 });
    const m = new Small100Manager('http://site/models/small100-fr-zh-en/v2/', fetcher, deps(store));
    const seen: number[] = [];
    m.subscribe((s) => seen.push(s.loaded));
    await m.download();
    expect(m.state.status).toBe('installed');
    expect(store.record?.installed).toBe(true);
    expect(store.record?.manifestSha).toBe(SMALL100_MANIFEST_SHA256);
    const manifest = store.record!.manifest;
    expect(allParts(manifest).length).toBe(19);
    expect(store.files.size).toBe(19);
    expect(stats.maxActive).toBeLessThanOrEqual(3);
    expect(m.state.loaded).toBe(manifest.totalBytes);
    expect(Math.max(...seen)).toBe(manifest.totalBytes);
  });

  it('skips verified chunks, repairs only a corrupted chunk, rejects HTML fallbacks, retries bad transfers', async () => {
    const store = new MemoryStore();
    const first = server();
    const m = new Small100Manager('http://site/v1/', first.fetcher, deps(store));
    await m.download();
    // Corrupt one stored chunk behind the record's back: final verification finds it; Retry fetches only it.
    const victim = 'encoder.onnx.part003';
    const bad = store.files.get(victim)!; bad[10] ^= 0xff;
    const second = server();
    const m2 = new Small100Manager('http://site/v1/', second.fetcher, deps(store));
    await expect(m2.download()).rejects.toThrow(/Verification failed/);
    expect(m2.state.corrupted).toEqual([victim]);
    expect(store.record?.installed).toBe(false);
    const third = server();
    await new Small100Manager('http://site/v1/', third.fetcher, deps(store)).download();
    expect(third.stats.requests).toEqual([victim]);
    expect(store.record?.installed).toBe(true);

    // A transfer corrupted in flight is fetched again (SHA-256 mismatch → retry).
    const s2 = new MemoryStore();
    const flaky = server({ corruptOnce: 'decoder.onnx.part002' });
    await new Small100Manager('http://site/v1/', flaky.fetcher, deps(s2)).download();
    expect(flaky.stats.requests.filter((r) => r === 'decoder.onnx.part002').length).toBe(2);
    expect(s2.record?.installed).toBe(true);

    // SPA fallback (index.html) is never taken for a chunk.
    const s3 = new MemoryStore();
    const html = server({ html: 'bpe.json.part001' });
    const m3 = new Small100Manager('http://site/v1/', html.fetcher, deps(s3));
    await expect(m3.download()).rejects.toThrow(/not found/);
    expect(m3.state.status).toBe('error');
    expect(s3.record?.installed).toBe(false);
  }, 60_000);

  it('pauses keeping verified chunks and resumes from there; cancel deletes', async () => {
    const store = new MemoryStore();
    const slow = server({ delayMs: 30 });
    const m = new Small100Manager('http://site/v1/', slow.fetcher, deps(store));
    const run = m.download();
    await vi.waitFor(() => expect(m.state.partsDone).toBeGreaterThanOrEqual(4), { timeout: 10_000 });
    m.pause();
    await run;
    expect(m.state.status).toBe('paused');
    const kept = Object.keys(store.record!.verified).length;
    expect(kept).toBeGreaterThanOrEqual(4);
    expect(kept).toBeLessThan(19);
    const resume = server();
    const m2 = new Small100Manager('http://site/v1/', resume.fetcher, deps(store));
    await m2.download();
    expect(resume.stats.requests.length).toBe(19 - kept);
    expect(m2.state.status).toBe('installed');
    await m2.cancel();
    expect(store.files.size).toBe(0);
    expect(m2.state.status).toBe('not-installed');
  }, 60_000);

  it('rejects a manifest that does not match the pinned SHA-256', async () => {
    const real = read('manifest.json');
    const m: Small100Manifest = await parseManifest(new Uint8Array(real));
    expect(m.totalBytes).toBe(249552530);
    const tampered = Buffer.from(real.toString('utf8').replace('"v1"', '"v1" '));
    await expect(parseManifest(new Uint8Array(tampered))).rejects.toThrow(/SHA-256/);
  });
});
