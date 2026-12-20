// Model card for SMaLL-100 FR/ZH/EN in Local AI → Models (the shared self-hosted model card plus a test field).
import { Languages, Loader2 } from 'lucide-react';
import { useState } from 'react';
import type { ModelInstallState } from '../../ai/models/manager';
import { SMALL100 } from '../../ai/models/registry';
import { small100Provider } from '../../ai/small100/provider';
import { t } from '../../i18n';
import { Select } from '../primitives';
import { ModelCard, useModel } from './ModelCard';

export { exactSize } from './ModelCard';

export const useSmall100 = (readManifest = false): ModelInstallState => useModel(SMALL100, readManifest);

export function Small100Card({ badge = true }: { badge?: boolean }) {
  return (
    <ModelCard
      d={SMALL100} tid="small100"
      title={t('SMaLL-100 · Direct FR / ZH / EN Translation')}
      badge={badge ? t('Recommended for French → Chinese') : undefined}
      description={t('Direct translation between French, Chinese and English. Optimized for French subtitles. Runs entirely on your device.')}
      languages={t('French, Chinese, English · 6 direct directions')}
      runtime={t('ONNX Runtime Web · WebAssembly (CPU, 1 thread) · INT8')}
      memoryMB={400}
      dispose={() => small100Provider().dispose()}
      test={<TestTranslation />}
    />
  );
}

function TestTranslation() {
  const [text, setText] = useState('Je suis arrivé à Paris hier.');
  const [target, setTarget] = useState<'zh' | 'fr' | 'en'>('zh');
  const [out, setOut] = useState<{ text: string; ms: number; note: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true); setOut(null);
    const started = performance.now();
    try {
      const p = small100Provider();
      const src = /[\u3400-\u9fff]/u.test(text) ? 'zh' : /\b(the|and|is|you|please)\b/i.test(text) ? 'en' : 'fr';
      const r = await p.translate(text.trim(), src, target === src ? (src === 'zh' ? 'fr' : 'zh') : target);
      setOut({ text: r.text, ms: performance.now() - started, note: [r.unknown ? t('{0} unknown tokens', r.unknown) : '', r.truncated ? t('output reached the length limit') : ''].filter(Boolean).join(' · ') });
    } catch (e) {
      setOut({ text: '', ms: performance.now() - started, note: (e as Error).message });
    } finally { setBusy(false); }
  };
  return (
    <div className="mt-2 rounded border border-grid p-2" data-testid="small100-test">
      <div className="flex items-center gap-2">
        <Languages size={13} className="text-muted" />
        <input className="field flex-1" value={text} maxLength={256} onChange={(e) => setText(e.target.value)} data-testid="small100-test-input" aria-label={t('Test translation')} />
        <Select value={target} onChange={(v) => setTarget(v)} testId="small100-test-target" options={[{ value: 'zh', label: '中文' }, { value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]} />
        <button className="btn !py-0.5" onClick={() => void run()} disabled={busy || !text.trim()} data-testid="small100-test-run">{busy ? <Loader2 size={13} className="animate-spin" /> : null}{t('Test translation')}</button>
      </div>
      {out && <p className="mt-1 text-[12px]"><span data-testid="small100-test-output">{out.text}</span> <span className="text-[11px] text-muted">{(out.ms / 1000).toFixed(2)} s{out.note ? ` · ${out.note}` : ''}</span></p>}
    </div>
  );
}
