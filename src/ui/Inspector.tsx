// Context-sensitive properties: subtitle text/timing/style, clip transform/colour/speed/audio/transition/erase,
// music, and project settings when nothing is selected.
import { ArrowUpDown, RotateCcw, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { clipDuration, presetPoints, SPEED_RAMP_PRESETS, SPEED_RAMP_TITLE_KEYS, withRamp, withSpeed } from '../core/clipSpeed';
import { replacingClips, updatingMainClip } from '../core/editing';
import { replacingLayer } from '../core/layers';
import { BUILT_IN_LOOKS, LOOK_TITLE_KEYS } from '../core/lut';
import { replacingMusic } from '../core/music';
import { applyStyleForCue, swapBilingualOrder, clips, layers, music, styleFor, speed as projectSpeed } from '../core/project';
import { settingCanvas } from '../core/splitScreen';
import { EFFECT_TITLE_KEYS, SUBTITLE_EFFECTS, effectDefaultColor, standardStyle } from '../core/style';
import type { CanvasAspect, ClipEffects, Cue, Project, SubtitleStyle, TransitionKind, VideoClip, BackgroundMusic, EraseFill } from '../core/types';
import { newId } from '../core/util';
import { validate } from '../core/validate';
import { FONT_CHOICES } from '../engine/fonts';
import { formatTime, t, tc } from '../i18n';
import { splitCue, updateCue } from '../state/actions';
import { useEditor } from '../state/store';
import { detectBeats, normalizeGain, peakOf } from '../media/analysis';
import { currentPlayheadMs, previewProject, subscribePlayhead } from './playerBridge';
import { ColorField, IconButton, NumberField, Row, Section, Select, SliderField, Toggle } from './primitives';

const reviewLabel = (code: string) => ({
  unknown: t('unknown words (check names and rare terms)'),
  truncated: t('output reached the length limit'),
  empty: t('empty translation'),
  repeated: t('repeated words'),
  numbers: t('a number from the source is missing'),
} as Record<string, string>)[code] ?? code;

const sec = (ms: number) => Math.round(ms) / 1000;

export function Inspector() {
  const selection = useEditor((s) => s.selection);
  const project = useEditor((s) => s.project);
  const id = selection.ids[0];
  let body: ReactNode;
  if (selection.kind === 'cue' && id) {
    const cue = project.cues.find((c) => c.id === id);
    body = cue ? <CueInspector cue={cue} project={project} /> : null;
  } else if (selection.kind === 'clip' && id) {
    const layer = layers(project).find((l) => l.clip.id === id);
    const clip = layer?.clip ?? clips(project).find((c) => c.id === id);
    body = clip ? <ClipInspector clip={clip} isLayer={!!layer} isFirst={clips(project)[0]?.id === id} /> : null;
  } else if (selection.kind === 'music' && id) {
    const m = music(project).find((x) => x.id === id);
    body = m ? <MusicInspector m={m} /> : null;
  }
  return <div className="h-full overflow-y-auto" data-testid="inspector">{body ?? <ProjectInspector project={project} />}</div>;
}

// ---------------------------------------------------------------- subtitles

function CueInspector({ cue, project }: { cue: Cue; project: Project }) {
  const apply = useEditor((s) => s.apply);
  const [canSplit, setCanSplit] = useState(() => { const t0 = currentPlayheadMs(); return t0 > cue.start && t0 < cue.end; });
  useEffect(() => {
    const check = (ms: number) => setCanSplit((prev) => { const next = ms > cue.start && ms < cue.end; return prev === next ? prev : next; });
    check(currentPlayheadMs());
    return subscribePlayhead(check);
  }, [cue.start, cue.end]);
  const [text, setText] = useState(cue.text);
  const [retranslating, setRetranslating] = useState(false);
  useEffect(() => setText(cue.text), [cue.id, cue.text]);
  const style = styleFor(project, cue);
  const setStyle = (patch: Partial<SubtitleStyle>) => apply((p) => applyStyleForCue(p, { ...styleFor(p, cue), ...patch }, cue));
  const previewStyle = (patch: Partial<SubtitleStyle>) => {
    const p = useEditor.getState().project;
    previewProject(applyStyleForCue(p, { ...styleFor(p, cue), ...patch }, cue));
  };
  const lang = { fr: t('French'), zh: t('Chinese'), en: t('English') }[cue.language];
  const commitText = () => { const v = text.replace(/\r/g, ''); if (v.trim() && v !== cue.text) updateCue(cue.id, { text: v }); else setText(cue.text); };
  return (
    <>
      <Section title={cue.trackID ? t('Text') : t('Subtitle · {0}', lang)}>
        <textarea id="cue-text" data-testid="cue-text" className="field min-h-20 w-full resize-y" value={text} onChange={(e) => setText(e.target.value)} onBlur={commitText}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); commitText(); } e.stopPropagation(); }} spellCheck />
        <Row label={t('Start')}><NumberField value={sec(cue.start)} step={0.01} min={0} suffix="s" testId="cue-start" onChange={(v) => updateCue(cue.id, { start: Math.round(v * 1000) })} /></Row>
        <Row label={t('End')}><NumberField value={sec(cue.end)} step={0.01} min={0} suffix="s" testId="cue-end" onChange={(v) => updateCue(cue.id, { end: Math.round(v * 1000) })} /></Row>
        <div className="flex gap-2 pt-1">
          <button className="btn" onClick={() => splitCue(cue.id, Math.round(currentPlayheadMs()))} disabled={!canSplit}>{t('Split at playhead')}</button>
        </div>
        {cue.sourceID && <p className="text-[11px] text-muted">{t('Translated from subtitle {0}', cue.sourceID.slice(0, 8))}{cue.mt !== undefined && cue.text !== cue.mt ? ` · ${t('edited by hand')}` : ''}</p>}
        {cue.review?.length ? (
          <div className="mt-1 rounded border border-warn/60 p-1.5 text-[11px] text-warn" data-testid="cue-review">
            {t('To review: {0}', cue.review.map(reviewLabel).join(', '))}
            <button className="btn ml-2 !py-0" onClick={() => updateCue(cue.id, { review: undefined })} data-testid="cue-review-done">{t('Mark as reviewed')}</button>
          </div>
        ) : null}
        {cue.sourceID && project.cues.some((c) => c.id === cue.sourceID) && (
          <button className="btn mt-1" disabled={retranslating} data-testid="cue-retranslate" onClick={() => {
            setRetranslating(true);
            void import('./dialogs/aiShared')
              .then(({ retranslateCue }) => retranslateCue(cue.id))
              .catch((e: Error) => useEditor.getState().toast(e.message, 'error'))
              .finally(() => setRetranslating(false));
          }}>{retranslating ? t('Translating…') : t('Retranslate from source')}</button>
        )}
      </Section>
      <StyleEditor style={style} onChange={setStyle} onPreview={previewStyle} onReset={() => apply((p) => applyStyleForCue(p, cue.trackID ? { ...standardStyle('en'), y: 0.8 } : standardStyle(cue.language), cue))}
        note={cue.trackID ? t('Applies to every clip of this text track.') : t('Applies to every {0} subtitle.', lang)} />
      {!cue.trackID && (cue.language === 'fr' || cue.language === 'zh') && (
        <div className="px-3 pb-2">
          <button className="btn w-full" data-testid="swap-bilingual" title={t('French and Chinese subtitles exchange their positions; fonts and colours stay')}
            onClick={() => apply((p) => swapBilingualOrder(p))}><ArrowUpDown size={13} />{t('Swap French / Chinese positions')}</button>
        </div>
      )}
    </>
  );
}

export function StyleEditor({ style: s, onChange, onPreview, onReset, note }: { style: SubtitleStyle; onChange: (p: Partial<SubtitleStyle>) => void; onPreview?: (p: Partial<SubtitleStyle>) => void; onReset: () => void; note: string }) {
  return (
    <Section title={t('Style')} actions={<IconButton label={t('Reset style')} onClick={onReset}><RotateCcw size={14} /></IconButton>}>
      <p className="mb-1 text-[11px] text-muted">{note}</p>
      <Row label={t('Font')}>
        <Select value={FONT_CHOICES.some((f) => f.value === s.font) ? s.font : '__other'} testId="style-font" onChange={(v) => v !== '__other' && onChange({ font: v })}
          options={[...FONT_CHOICES, ...(FONT_CHOICES.some((f) => f.value === s.font) ? [] : [{ value: '__other', label: `${s.font} → ${t('bundled font')}` }])]} />
      </Row>
      <Row label={t('Size')}><SliderField value={s.size} min={10} max={200} step={1} format={(v) => `${Math.round(v)}`} testId="style-size" onChange={(v) => onChange({ size: Math.round(v) })} onPreview={onPreview ? (v) => onPreview({ size: Math.round(v) }) : undefined} /></Row>
      <Row label={t('Weight')}>
        <Toggle label={t('Bold')} checked={s.bold ?? false} onChange={(v) => onChange({ bold: v || undefined })} />
        <Toggle label={t('Italic')} checked={s.italic ?? false} onChange={(v) => onChange({ italic: v || undefined })} />
      </Row>
      <Row label={t('Color')}><ColorField value={s.color} testId="style-color" onChange={(c) => onChange({ color: c })} /></Row>
      <Row label={t('Outline')}><ColorField value={s.outline} onChange={(c) => onChange({ outline: c })} /></Row>
      <Row label={t('Outline width')}><SliderField value={s.outlineWidth} min={0} max={20} step={0.5} format={(v) => v.toFixed(1)} onChange={(v) => onChange({ outlineWidth: v })} onPreview={onPreview ? (v) => onPreview({ outlineWidth: v }) : undefined} /></Row>
      <Row label={t('Background')}><ColorField value={s.background} onChange={(c) => onChange({ background: c })} /></Row>
      <Row label={t('Readability')} hint={t('Adds a contrasting outline and shadow to light text without a background')}>
        <Toggle label={t('Automatic outline and shadow')} checked={s.readability ?? true} onChange={(v) => onChange({ readability: v ? undefined : false })} />
      </Row>
      <Row label={t('Shadow')}><SliderField value={s.shadow ?? 0} min={0} max={1} onChange={(v) => onChange({ shadow: v || undefined })} onPreview={onPreview ? (v) => onPreview({ shadow: v || undefined }) : undefined} /></Row>
      <Row label={t('Opacity')}><SliderField value={s.opacity ?? 1} min={0} max={1} onChange={(v) => onChange({ opacity: v >= 0.999 ? undefined : v })} onPreview={onPreview ? (v) => onPreview({ opacity: v >= 0.999 ? undefined : v }) : undefined} /></Row>
      <Row label={t('Alignment')}>
        <Select value={s.alignment ?? 'center'} onChange={(v) => onChange({ alignment: v === 'center' ? undefined : v })} options={[{ value: 'left', label: t('Left') }, { value: 'center', label: t('Center') }, { value: 'right', label: t('Right') }]} />
      </Row>
      <Row label={t('Horizontal')}><SliderField value={s.x} min={0} max={1} onChange={(v) => onChange({ x: v })} onPreview={onPreview ? (v) => onPreview({ x: v }) : undefined} /></Row>
      <Row label={t('Vertical')}><SliderField value={s.y} min={0} max={1} testId="style-y" onChange={(v) => onChange({ y: v })} onPreview={onPreview ? (v) => onPreview({ y: v }) : undefined} /></Row>
      <Row label={t('Box width')}>
        <Toggle label={t('Auto')} checked={s.width === undefined} onChange={(v) => onChange({ width: v ? undefined : 0.9 })} />
        {s.width !== undefined && <SliderField value={s.width} min={0.1} max={1} onChange={(v) => onChange({ width: v })} onPreview={onPreview ? (v) => onPreview({ width: v }) : undefined} />}
      </Row>
      <Row label={t('Line spacing')}><SliderField value={s.lineSpacing ?? 0} min={-0.3} max={1.5} onChange={(v) => onChange({ lineSpacing: v || undefined })} onPreview={onPreview ? (v) => onPreview({ lineSpacing: v || undefined }) : undefined} /></Row>
      <Row label={t('Letter spacing')}><SliderField value={s.letterSpacing ?? 0} min={-5} max={30} step={0.5} format={(v) => v.toFixed(1)} onChange={(v) => onChange({ letterSpacing: v || undefined })} onPreview={onPreview ? (v) => onPreview({ letterSpacing: v || undefined }) : undefined} /></Row>
      <Row label={t('Safe margin')}><SliderField value={s.safeMargin ?? 0} min={0} max={0.2} onChange={(v) => onChange({ safeMargin: v || undefined })} onPreview={onPreview ? (v) => onPreview({ safeMargin: v || undefined }) : undefined} /></Row>
      <Row label={t('Effect')}>
        <Select value={s.effect ?? 'none'} testId="style-effect" onChange={(v) => onChange(v === 'none' ? { effect: undefined, effectColor: undefined } : { effect: v as SubtitleStyle['effect'], effectColor: s.effectColor ?? effectDefaultColor(v as NonNullable<SubtitleStyle['effect']>) })}
          options={[{ value: 'none', label: t('None') }, ...SUBTITLE_EFFECTS.map((e) => ({ value: e, label: tc(EFFECT_TITLE_KEYS[e]) }))]} />
      </Row>
      {s.effect && <Row label={t('Effect color')}><ColorField value={s.effectColor ?? effectDefaultColor(s.effect)} onChange={(c) => onChange({ effectColor: c })} /></Row>}
      {s.effect === 'typewriter' && <Row label={t('Cursor')}><Toggle label={t('Show typing cursor')} checked={s.showTypewriterCursor ?? true} onChange={(v) => onChange({ showTypewriterCursor: v ? undefined : false })} /></Row>}
    </Section>
  );
}

// ---------------------------------------------------------------- clips

function ClipInspector({ clip, isLayer, isFirst }: { clip: VideoClip; isLayer: boolean; isFirst: boolean }) {
  const apply = useEditor((s) => s.apply);
  const update = (next: VideoClip) => apply((p) => {
    if (isLayer) {
      const l = layers(p).find((x) => x.clip.id === clip.id)!;
      return replacingLayer(p, { ...l, clip: next });
    }
    return updatingMainClip(p, next);
  });
  const fx = (patch: Partial<ClipEffects>) => update({ ...clip, effects: { ...clip.effects, ...patch } });
  const e = clip.effects;
  const tr = clip.transform ?? { x: 0, y: 0, scale: 1, rotation: 0 };
  const setTr = (patch: Partial<typeof tr>) => {
    const next = { ...tr, ...patch };
    const identity = next.x === 0 && next.y === 0 && next.scale === 1 && next.rotation === 0 && !next.flipH && !next.flipV && (next.opacity ?? 1) === 1;
    update({ ...clip, transform: identity ? undefined : next });
  };
  const crop = clip.crop ?? { top: 0, bottom: 0, left: 0, right: 0 };
  const setCrop = (patch: Partial<typeof crop>) => { const next = { ...crop, ...patch }; update({ ...clip, crop: Object.values(next).every((v) => v === 0) ? undefined : next }); };
  const name = clip.path.split(/[\\/]/).pop();
  const allMedia = useEditor((s) => s.media);
  const luts = useMemo(() => allMedia.filter((m) => m.kind === 'lut'), [allMedia]);
  return (
    <>
      <Section title={t('Clip')}>
        <p className="truncate text-[12px]" title={name}>{name}</p>
        <p className="text-[11px] text-muted">{t('Source {0} – {1} · on timeline {2}', formatTime(clip.sourceStart), formatTime(clip.sourceEnd), formatTime(clipDuration(clip)))}</p>
      </Section>
      <Section title={t('Transform')} actions={<IconButton label={t('Reset transform')} onClick={() => update({ ...clip, transform: undefined, crop: undefined })}><RotateCcw size={14} /></IconButton>}>
        <Row label={t('Position X')}><SliderField value={tr.x} min={-1} max={1} onChange={(v) => setTr({ x: v })} /></Row>
        <Row label={t('Position Y')}><SliderField value={tr.y} min={-1} max={1} onChange={(v) => setTr({ y: v })} /></Row>
        <Row label={t('Scale')}><SliderField value={tr.scale} min={0.1} max={4} testId="clip-scale" onChange={(v) => setTr({ scale: v })} /></Row>
        <Row label={t('Rotation')}><SliderField value={tr.rotation} min={-180} max={180} step={1} format={(v) => `${Math.round(v)}°`} onChange={(v) => setTr({ rotation: v })} /></Row>
        <Row label={t('Flip')}>
          <Toggle label={t('Horizontal')} checked={tr.flipH ?? false} onChange={(v) => setTr({ flipH: v || undefined })} />
          <Toggle label={t('Vertical')} checked={tr.flipV ?? false} onChange={(v) => setTr({ flipV: v || undefined })} />
        </Row>
        <Row label={t('Opacity')}><SliderField value={tr.opacity ?? 1} min={0} max={1} onChange={(v) => setTr({ opacity: v >= 0.999 ? undefined : v })} /></Row>
        <Row label={t('Crop top')}><SliderField value={crop.top} min={0} max={0.45} onChange={(v) => setCrop({ top: v })} /></Row>
        <Row label={t('Crop bottom')}><SliderField value={crop.bottom} min={0} max={0.45} onChange={(v) => setCrop({ bottom: v })} /></Row>
        <Row label={t('Crop left')}><SliderField value={crop.left} min={0} max={0.45} onChange={(v) => setCrop({ left: v })} /></Row>
        <Row label={t('Crop right')}><SliderField value={crop.right} min={0} max={0.45} onChange={(v) => setCrop({ right: v })} /></Row>
      </Section>
      <Section title={t('Color')} actions={<IconButton label={t('Reset color')} onClick={() => update({ ...clip, look: undefined, effects: { brightness: 0, contrast: 1, saturation: 1, fadeIn: e.fadeIn, fadeOut: e.fadeOut } })}><RotateCcw size={14} /></IconButton>}>
        <Row label={t('Brightness')}><SliderField value={e.brightness} min={-1} max={1} testId="fx-brightness" onChange={(v) => fx({ brightness: v })} /></Row>
        <Row label={t('Contrast')}><SliderField value={e.contrast} min={0} max={4} onChange={(v) => fx({ contrast: v })} /></Row>
        <Row label={t('Saturation')}><SliderField value={e.saturation} min={0} max={4} testId="fx-saturation" onChange={(v) => fx({ saturation: v })} /></Row>
        <Row label={t('Exposure')}><SliderField value={e.exposure ?? 0} min={-2} max={2} onChange={(v) => fx({ exposure: v || undefined })} /></Row>
        <Row label={t('Gamma')}><SliderField value={e.gamma ?? 1} min={0.2} max={3} onChange={(v) => fx({ gamma: v === 1 ? undefined : v })} /></Row>
        <Row label={t('Temperature')}><SliderField value={e.temperature ?? 0} min={-1} max={1} onChange={(v) => fx({ temperature: v || undefined })} /></Row>
        <Row label={t('Tint')}><SliderField value={e.tint ?? 0} min={-1} max={1} onChange={(v) => fx({ tint: v || undefined })} /></Row>
        <Row label={t('Highlights')}><SliderField value={e.highlights ?? 0} min={-1} max={1} onChange={(v) => fx({ highlights: v || undefined })} /></Row>
        <Row label={t('Shadows')}><SliderField value={e.shadows ?? 0} min={-1} max={1} onChange={(v) => fx({ shadows: v || undefined })} /></Row>
        <Row label={t('Grayscale')}><SliderField value={e.grayscale ?? 0} min={0} max={1} onChange={(v) => fx({ grayscale: v || undefined })} /></Row>
        <Row label={t('Sepia')}><SliderField value={e.sepia ?? 0} min={0} max={1} onChange={(v) => fx({ sepia: v || undefined })} /></Row>
        <Row label={t('Blur')}><SliderField value={e.blur ?? 0} min={0} max={1} onChange={(v) => fx({ blur: v || undefined })} /></Row>
        <Row label={t('Sharpen')}><SliderField value={e.sharpen ?? 0} min={0} max={1} onChange={(v) => fx({ sharpen: v || undefined })} /></Row>
        <Row label={t('Vignette')}><SliderField value={e.vignette ?? 0} min={0} max={1} onChange={(v) => fx({ vignette: v || undefined })} /></Row>
        <Row label={t('Look (LUT)')}>
          <Select value={clip.look?.builtIn ?? clip.look?.path ?? 'none'} testId="clip-look" onChange={(v) => update({ ...clip, look: v === 'none' ? undefined : BUILT_IN_LOOKS.includes(v as never) ? { builtIn: v as never, intensity: clip.look?.intensity ?? 1 } : { path: v, intensity: clip.look?.intensity ?? 1 } })}
            options={[{ value: 'none', label: t('None') }, ...BUILT_IN_LOOKS.map((l) => ({ value: l, label: tc(LOOK_TITLE_KEYS[l]) })), ...luts.map((m) => ({ value: m.path, label: `${m.name}${m.status !== 'ready' ? ` (${t('unavailable')})` : ''}` }))]} />
        </Row>
        {clip.look && <Row label={t('Intensity')}><SliderField value={clip.look.intensity} min={0} max={1} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => update({ ...clip, look: { ...clip.look!, intensity: v } })} /></Row>}
        <p className="text-[11px] text-muted">{t('Import a .cube file in the media panel to use your own LUT.')}</p>
      </Section>
      <Section title={t('Speed')}>
        <Row label={t('Constant')}><SliderField value={clip.speed ?? 1} min={0.1} max={10} step={0.05} format={(v) => `${v.toFixed(2)}×`} testId="clip-speed" onChange={(v) => update(withSpeed(clip, Math.round(v * 100) / 100))} /></Row>
        <Row label={t('Curve')}>
          <Select value={clip.speedRamp ? 'custom' : 'none'} onChange={(v) => { if (v === 'none') update(withRamp(clip, undefined)); else update(withRamp(clip, presetPoints(v as never, clip.sourceStart, clip.sourceEnd))); }}
            options={[{ value: 'none', label: t('None') }, ...SPEED_RAMP_PRESETS.map((r) => ({ value: r, label: tc(SPEED_RAMP_TITLE_KEYS[r]) })), ...(clip.speedRamp ? [{ value: 'custom', label: t('Current curve') }] : [])]} />
        </Row>
        <Row label={t('Reverse')}><Toggle label={t('Play backwards')} checked={clip.reverse ?? false} onChange={(v) => update({ ...clip, reverse: v || undefined })} /></Row>
        <Row label={t('Freeze')}>
          <button className="btn" onClick={() => freezeFrame(clip, currentPlayheadMs())}>{t('Freeze frame at playhead (2 s)')}</button>
        </Row>
        <p className="text-[11px] text-muted">{t('Audio keeps its pitch when the speed changes. Reverse playback decodes backwards and is slower to preview.')}</p>
      </Section>
      <Section title={t('Audio')}>
        <Row label={t('Volume')}><SliderField value={clip.volume ?? 1} min={0} max={2} format={(v) => `${Math.round(v * 100)}%`} testId="clip-volume" onChange={(v) => update({ ...clip, volume: v === 1 ? undefined : v })} /></Row>
        <Row label=""><NormalizeButton max={2} path={clip.path} start={clip.sourceStart} end={clip.sourceEnd} onGain={(g) => update({ ...clip, volume: g === 1 ? undefined : g })} /></Row>
        <Row label={t('Fade in')}><NumberField value={sec(e.fadeIn)} step={0.1} min={0} suffix="s" onChange={(v) => fx({ fadeIn: Math.round(v * 1000) })} /></Row>
        <Row label={t('Fade out')}><NumberField value={sec(e.fadeOut)} step={0.1} min={0} suffix="s" onChange={(v) => fx({ fadeOut: Math.round(v * 1000) })} /></Row>
        <p className="text-[11px] text-muted">{t('Fades apply to picture and sound, like the native app.')}</p>
      </Section>
      {!isLayer && !isFirst && (
        <Section title={t('Transition from previous clip')}>
          <Row label={t('Type')}>
            <Select<TransitionKind> value={clip.transitionKind ?? 'dissolve'} testId="transition-kind" onChange={(v) => update({ ...clip, transitionKind: v === 'dissolve' ? undefined : v })} options={[
              { value: 'dissolve', label: t('Cross dissolve') }, { value: 'fadeBlack', label: t('Fade through black') }, { value: 'fadeWhite', label: t('Fade through white') },
              { value: 'slide', label: t('Slide') }, { value: 'zoom', label: t('Zoom') }]} />
          </Row>
          <Row label={t('Duration')}><NumberField value={sec(clip.transition)} step={0.1} min={0} suffix="s" testId="transition-duration" onChange={(v) => update({ ...clip, transition: Math.round(v * 1000) })} /></Row>
        </Section>
      )}
      <EraseEditor clip={clip} update={update} />
    </>
  );
}

function freezeFrame(clip: VideoClip, playhead: number) {
  const s = useEditor.getState();
  const pl = s.project;
  const index = clips(pl).findIndex((c) => c.id === clip.id);
  if (index < 0) { s.toast(t('Freeze frames are available on the main track'), 'info'); return; }
  s.apply((p) => {
    const list = clips(p).slice();
    let start = 0;
    for (let i = 0; i < index; i++) start += clipDuration(list[i]) + (list[i].timelineGap ?? 0) - (i ? list[i].transition : 0);
    // Insert a 2 s still made from a 1 frame source range slowed down to 0.1×… limited by the speed range,
    // so use the slowest speed on a short range.
    const offset = Math.max(0, Math.min(clipDuration(clip) - 1, playhead - (start + (clip.timelineGap ?? 0) - (index ? clip.transition : 0))));
    const src = Math.round(clip.sourceStart + offset);
    const still: VideoClip = { ...structuredClone(clip), id: newId(), sourceStart: src, sourceEnd: Math.min(clip.sourceEnd, src + 200), speed: 0.1, transition: 0 };
    delete still.speedRamp; delete still.timelineGap; delete still.reverse;
    still.effects = { ...still.effects, fadeIn: 0, fadeOut: 0 };
    list.splice(index + 1, 0, still);
    return replacingClips(p, list);
  });
}

function EraseEditor({ clip, update }: { clip: VideoClip; update: (c: VideoClip) => void }) {
  const regions = clip.eraseRegions ?? [];
  const set = (list: typeof regions) => update({ ...clip, eraseRegions: list.length ? list : undefined });
  return (
    <Section title={t('Remove text in a region')} actions={<IconButton label={t('Add region')} testId="add-erase" onClick={() => set([...regions, { id: newId(), x: 0.1, y: 0.05, width: 0.8, height: 0.15, sourceStart: clip.sourceStart, sourceEnd: clip.sourceEnd, fill: 'blur' }])}><Plus size={14} /></IconButton>}>
      <p className="text-[11px] text-muted">{t('Covers burned-in text with blur, pixelation, a solid colour or a patch rebuilt from surrounding pixels. This is interpolation, not AI inpainting.')}</p>
      {regions.map((r, i) => (
        <div key={r.id} className="mt-1 rounded-md border border-grid p-2">
          <div className="flex items-center justify-between"><span className="text-[12px]">{t('Region {0}', i + 1)}</span>
            <IconButton label={t('Delete region')} onClick={() => set(regions.filter((x) => x.id !== r.id))}><Trash2 size={14} /></IconButton></div>
          <Row label={t('Fill')}>
            <Select<EraseFill> value={r.fill ?? 'smart'} onChange={(v) => set(regions.map((x) => (x.id === r.id ? { ...x, fill: v } : x)))} options={[
              { value: 'blur', label: t('Blur') }, { value: 'pixelate', label: t('Pixelate') }, { value: 'solid', label: t('Solid color') }, { value: 'patch', label: t('Patch (rebuild background)') }, { value: 'smart', label: t('Strokes only (rebuild under text)') }]} />
          </Row>
          {(['x', 'y', 'width', 'height'] as const).map((k) => (
            <Row key={k} label={{ x: t('Left'), y: t('Bottom'), width: t('Width'), height: t('Height') }[k]}>
              <SliderField value={r[k]} min={k === 'width' || k === 'height' ? 0.01 : 0} max={1} onChange={(v) => {
                const next = { ...r, [k]: v };
                next.width = Math.min(next.width, 1 - next.x); next.height = Math.min(next.height, 1 - next.y);
                set(regions.map((x) => (x.id === r.id ? next : x)));
              }} />
            </Row>
          ))}
          {r.fill === 'solid' && <Row label={t('Color')}><ColorField alpha={false} value={r.color ?? { r: 0, g: 0, b: 0, a: 1 }} onChange={(c) => set(regions.map((x) => (x.id === r.id ? { ...x, color: { ...c, a: 1 } } : x)))} /></Row>}
        </div>
      ))}
    </Section>
  );
}

// ---------------------------------------------------------------- music

function MusicInspector({ m }: { m: BackgroundMusic }) {
  const apply = useEditor((s) => s.apply);
  const update = (patch: Partial<BackgroundMusic>) => apply((p) => replacingMusic(p, music(p).map((x) => (x.id === m.id ? { ...x, ...patch } : x))));
  const dur = m.sourceEnd - m.sourceStart;
  return (
    <>
      <Section title={t('Music')}>
        <p className="truncate text-[12px]">{m.path.split(/[\\/]/).pop()}</p>
        <Row label={t('Volume')}><SliderField value={m.volume} min={0} max={1} format={(v) => `${Math.round(v * 100)}%`} testId="music-volume" onChange={(v) => update({ volume: v })} /></Row>
        <Row label=""><NormalizeButton max={1} path={m.path} start={m.sourceStart} end={m.sourceEnd} onGain={(g) => update({ volume: g })} /></Row>
        <Row label={t('Start')}><NumberField value={sec(m.start)} step={0.1} min={0} suffix="s" onChange={(v) => update({ start: Math.round(v * 1000) })} /></Row>
        <Row label={t('Source in')}><NumberField value={sec(m.sourceStart)} step={0.1} min={0} suffix="s" onChange={(v) => update({ sourceStart: Math.round(v * 1000) })} /></Row>
        <Row label={t('Source out')}><NumberField value={sec(m.sourceEnd)} step={0.1} min={0} suffix="s" onChange={(v) => update({ sourceEnd: Math.round(v * 1000) })} /></Row>
        <Row label={t('Fade in')}><NumberField value={sec(m.fadeIn ?? 0)} step={0.1} min={0} max={dur / 1000} suffix="s" onChange={(v) => update({ fadeIn: Math.round(v * 1000) || undefined })} /></Row>
        <Row label={t('Fade out')}><NumberField value={sec(m.fadeOut ?? 0)} step={0.1} min={0} max={dur / 1000} suffix="s" onChange={(v) => update({ fadeOut: Math.round(v * 1000) || undefined })} /></Row>
      </Section>
      <BeatTools m={m} />
    </>
  );
}

/** Peak normalization to −1 dBFS over the clip's source range (sample peak, not loudness/LUFS). */
function NormalizeButton({ path, start, end, max, onGain }: { path: string; start: number; end: number; max: number; onGain: (gain: number) => void }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    const s = useEditor.getState();
    const item = s.media.find((x) => x.path === path) ?? s.media.find((x) => x.name === path.split(/[\\/]/).pop());
    if (!item?.file) { s.toast(t('The media file is offline'), 'error'); return; }
    setBusy(true);
    try {
      const gain = normalizeGain(await peakOf(item.file, start / 1000, end / 1000), max);
      if (gain === undefined) s.toast(t('No audio signal to normalize'), 'warning');
      else { onGain(gain); s.toast(t('Volume set to {0} (peak −1 dBFS)', `${Math.round(gain * 100)}%`), 'success'); }
    } catch { s.toast(t('No audio signal to normalize'), 'warning'); }
    finally { setBusy(false); }
  };
  return <button className="btn" disabled={busy} data-testid="normalize" onClick={run}>{busy ? t('Analyzing…') : t('Normalize peak')}</button>;
}

function BeatTools({ m }: { m: BackgroundMusic }) {
  const [state, setState] = useState<{ bpm: number; beats: number[] } | null | 'busy' | 'none'>(null);
  const [every, setEvery] = useState(2);
  const run = async () => {
    const s = useEditor.getState();
    const item = s.media.find((x) => x.path === m.path) ?? s.media.find((x) => x.name === m.path.split(/[\\/]/).pop());
    if (!item?.file) { s.toast(t('The music file is offline'), 'error'); return; }
    setState('busy');
    const result = await detectBeats(item.file, m.sourceStart / 1000, m.sourceEnd / 1000).catch(() => null);
    setState(result ? { bpm: result.bpm, beats: result.beats.map((b) => b + m.start) } : 'none');
  };
  const cut = async () => {
    if (!state || typeof state === 'string') return;
    const { cutPoints, cuttingToBeat } = await import('../core/beat');
    const s = useEditor.getState();
    s.apply((p) => {
      const r = cuttingToBeat(p, cutPoints(state.beats, every));
      s.toast(t('{0} cuts aligned to the beat', r.aligned), 'success');
      return r.project;
    });
  };
  return (
    <Section title={t('Beat sync')}>
      <button className="btn" onClick={run} disabled={state === 'busy'} data-testid="detect-beats">{state === 'busy' ? t('Analyzing…') : t('Detect beats')}</button>
      {state === 'none' && <p className="text-[12px] text-warn">{tc('没有检测到节拍')}</p>}
      {state && typeof state === 'object' && <>
        <p className="text-[12px]" data-testid="bpm">{t('{0} BPM · {1} beats', state.bpm, state.beats.length)}</p>
        <Row label={t('Cut every')}><Select value={String(every)} onChange={(v) => setEvery(Number(v))} options={[1, 2, 4, 8].map((n) => ({ value: String(n), label: t('{0} beats', n) }))} /></Row>
        <button className="btn btn-primary" onClick={cut} data-testid="cut-to-beat">{t('Cut main video to the beat')}</button>
      </>}
    </Section>
  );
}

// ---------------------------------------------------------------- project

const ASPECTS: { value: string; label: string; size?: [number, number] }[] = [
  { value: 'source', label: 'Source' }, { value: 'landscape', label: '16:9' }, { value: 'portrait', label: '9:16' }, { value: 'square', label: '1:1' },
  { value: '4:3', label: '4:3', size: [1440, 1080] }, { value: '21:9', label: '21:9', size: [2520, 1080] }, { value: 'fitVideos', label: 'Fit videos' },
];

function ProjectInspector({ project }: { project: Project }) {
  const apply = useEditor((s) => s.apply);
  const name = useEditor((s) => s.projectName);
  const setName = useEditor((s) => s.setProjectName);
  const custom = project.web?.canvasSize;
  const aspectValue = custom ? (ASPECTS.find((a) => a.size && Math.abs(a.size[0] / a.size[1] - custom.width / custom.height) < 0.01)?.value ?? 'source') : project.canvasAspect ?? 'source';
  const fr = project.web?.frameRate ?? { num: 30, den: 1 };
  const frKey = `${fr.num}/${fr.den}`;
  return (
    <>
      <Section title={t('Project')}>
        <Row label={t('Name')}><input className="field flex-1" value={name} placeholder={t('Untitled project')} data-testid="project-name" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.stopPropagation()} /></Row>
        <Row label={t('Canvas')}>
          <Select value={aspectValue} testId="canvas-aspect" onChange={(v) => {
            const a = ASPECTS.find((x) => x.value === v)!;
            apply((p) => {
              if (a.size) { const next = { ...p, web: { ...p.web, canvasSize: { width: a.size[0], height: a.size[1] } } }; validate(next); return next; }
              const base = { ...p, web: { ...p.web, canvasSize: undefined } };
              return settingCanvas(base, v as CanvasAspect);
            });
          }} options={ASPECTS.map((a) => ({ value: a.value, label: a.value === 'source' ? t('Source') : a.value === 'fitVideos' ? t('Fit videos') : a.label }))} />
        </Row>
        <Row label={t('Frame rate')}>
          <Select value={frKey} testId="frame-rate" onChange={(v) => { const [num, den] = v.split('/').map(Number); apply((p) => ({ ...p, web: { ...p.web, frameRate: { num, den } } })); }}
            options={[['24/1', '24'], ['25/1', '25'], ['30000/1001', '29.97'], ['30/1', '30'], ['50/1', '50'], ['60000/1001', '59.94'], ['60/1', '60']].map(([v, l]) => ({ value: v, label: `${l} fps` }))} />
        </Row>
        <Row label={t('Project speed')} hint={t('Applies to the whole export (0.25–2×), pitch preserved')}>
          <SliderField value={projectSpeed(project)} min={0.25} max={2} step={0.05} format={(v) => `${v.toFixed(2)}×`} onChange={(v) => apply((p) => { const next = { ...p, playbackRate: Math.abs(v - 1) < 0.001 ? undefined : v }; validate(next); return next; })} />
        </Row>
        <p className="text-[11px] text-muted">{t('Duration {0}', formatTime(project.duration))}</p>
      </Section>
      <Section title={t('Subtitles')}>
        <Toggle label={t('Show French')} checked={project.showFrench} onChange={(v) => apply((p) => ({ ...p, showFrench: v }))} />
        <Toggle label={t('Show Chinese')} checked={project.showChinese} onChange={(v) => apply((p) => ({ ...p, showChinese: v }))} />
        <Toggle label={t('Show English')} checked={project.showEnglish ?? true} onChange={(v) => apply((p) => ({ ...p, showEnglish: v }))} />
      </Section>
    </>
  );
}
