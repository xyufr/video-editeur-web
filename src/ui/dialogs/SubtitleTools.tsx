// Subtitle batch tools: shift timing, search and replace, duplicate a language into a restylable text track.
import { create } from 'zustand';
import { useState } from 'react';
import type { Language } from '../../core/types';
import { t } from '../../i18n';
import { duplicateLanguageToTrack, offsetCues, searchReplace } from '../../state/actions';
import { useEditor } from '../../state/store';
import { Modal, NumberField, Row, Select, Toggle } from '../primitives';

type Tool = 'offset' | 'replace' | 'duplicate';
const useTools = create<{ tool: Tool | null; set: (t: Tool | null) => void }>((set) => ({ tool: null, set: (tool) => set({ tool }) }));
export const openSubtitleTools = (tool: Tool) => useTools.getState().set(tool);

const LANG_OPTIONS = () => [{ value: 'fr', label: t('French') }, { value: 'zh', label: t('Chinese') }, { value: 'en', label: t('English') }];

export function SubtitleTools() {
  const { tool, set } = useTools();
  const selection = useEditor((s) => s.selection);
  const [lang, setLang] = useState<Language>('fr');
  const [scope, setScope] = useState<'language' | 'selection'>('language');
  const [offset, setOffset] = useState(0);
  const [find, setFind] = useState('');
  const [replace, setReplace] = useState('');
  const [regex, setRegex] = useState(false);
  const [all, setAll] = useState(false);
  const [name, setName] = useState('');
  const close = () => set(null);
  if (!tool) return null;
  if (tool === 'offset') return (
    <Modal open onClose={close} title={t('Shift subtitle timing')} width="w-[420px]" footer={<>
      <button className="btn" onClick={close}>{t('Cancel')}</button>
      <button className="btn btn-primary" data-testid="apply-offset" onClick={() => { offsetCues(scope === 'selection' && selection.kind === 'cue' ? selection.ids : 'all', scope === 'language' ? lang : undefined, Math.round(offset * 1000)); close(); }}>{t('Apply')}</button>
    </>}>
      <Row label={t('Apply to')}><Select value={scope} onChange={setScope} options={[{ value: 'language', label: t('One language') }, { value: 'selection', label: t('Selected subtitles'), disabled: selection.kind !== 'cue' }]} /></Row>
      {scope === 'language' && <Row label={t('Language')}><Select value={lang} onChange={(v) => setLang(v as Language)} options={LANG_OPTIONS()} /></Row>}
      <Row label={t('Offset')}><NumberField value={offset} step={0.1} suffix="s" testId="offset-seconds" onChange={setOffset} /></Row>
      <p className="mt-2 text-[12px] text-muted">{t('Positive values delay the subtitles. Subtitles pushed outside the video are trimmed.')}</p>
    </Modal>
  );
  if (tool === 'replace') return (
    <Modal open onClose={close} title={t('Search and replace')} width="w-[460px]" footer={<>
      <button className="btn" onClick={close}>{t('Close')}</button>
      <button className="btn btn-primary" disabled={!find} data-testid="apply-replace" onClick={() => { const n = searchReplace(find, replace, all ? undefined : lang, regex); useEditor.getState().toast(t('{0} replacements', n), 'success'); }}>{t('Replace all')}</button>
    </>}>
      <Row label={t('Find')}><input className="field flex-1" value={find} onChange={(e) => setFind(e.target.value)} data-testid="find" onKeyDown={(e) => e.stopPropagation()} /></Row>
      <Row label={t('Replace with')}><input className="field flex-1" value={replace} onChange={(e) => setReplace(e.target.value)} data-testid="replace" onKeyDown={(e) => e.stopPropagation()} /></Row>
      <Row label={t('Language')}><Select value={lang} onChange={(v) => setLang(v as Language)} options={LANG_OPTIONS()} /></Row>
      <Toggle label={t('All languages')} checked={all} onChange={setAll} />
      <Toggle label={t('Regular expression')} checked={regex} onChange={setRegex} />
    </Modal>
  );
  return (
    <Modal open onClose={close} title={t('Duplicate subtitles to a text track')} width="w-[420px]" footer={<>
      <button className="btn" onClick={close}>{t('Cancel')}</button>
      <button className="btn btn-primary" onClick={() => { duplicateLanguageToTrack(lang, name || t('Copy of {0}', lang.toUpperCase())); close(); }}>{t('Duplicate')}</button>
    </>}>
      <Row label={t('Language')}><Select value={lang} onChange={(v) => setLang(v as Language)} options={LANG_OPTIONS()} /></Row>
      <Row label={t('Track name')}><input className="field flex-1" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.stopPropagation()} /></Row>
      <p className="mt-2 text-[12px] text-muted">{t('The copy keeps the same times and can be styled and positioned independently.')}</p>
    </Modal>
  );
}
