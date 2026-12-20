// Top toolbar with menus. Every command is also reachable from a menu item (and many from shortcuts).
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Check, Copy, Download, Film, Languages, Loader2, Magnet, Pencil, Plus, Redo2, Scissors, Sparkles, Trash2, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { t } from '../i18n';
import { addSubtitle, deleteSelection, duplicateSelection, newEmptyProject, projectJson, splitAtPlayhead, subtitleExport, importSubtitleFile, autosave } from '../state/actions';
import { isDirty, useEditor } from '../state/store';
import { useShallow } from 'zustand/react/shallow';
import { pickAndImport } from './MediaPanel';
import { currentPlayheadMs } from './playerBridge';
import { IconButton, downloadBlob } from './primitives';
import { openAiDialog, openSubtitleTools } from './dialogs/dialogTriggers';
import { addingText } from '../core/project';

function MenuButton({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <Menu.Root>
      <Menu.Trigger className="rounded-md px-2 py-1 text-[13px] hover:bg-panel2 data-[state=open]:bg-panel2" data-testid={testId}>{label}</Menu.Trigger>
      <Menu.Portal><Menu.Content className="menu" sideOffset={4} align="start">{children}</Menu.Content></Menu.Portal>
    </Menu.Root>
  );
}
function Item({ children, onSelect, shortcut, disabled, testId }: { children: ReactNode; onSelect: () => void; shortcut?: string; disabled?: boolean; testId?: string }) {
  return <Menu.Item className="menu-item" onSelect={onSelect} disabled={disabled} data-testid={testId}>{children}{shortcut && <span className="kbd ml-auto">{shortcut}</span>}</Menu.Item>;
}
const Sep = () => <Menu.Separator className="menu-sep" />;
const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';

export async function saveProject() {
  const s = useEditor.getState();
  const ok = await autosave();
  if (ok) {
    s.toast(t('Project saved in this browser'), 'success');
  } else if (useEditor.getState().saveStatus === 'error') {
    s.toast(t('Auto-save failed: {0}', useEditor.getState().saveError ?? ''), 'error');
  } else {
    s.markSaved();
    s.toast(t('Project saved in this browser'), 'success');
  }
}

export async function saveProjectFile() {
  const s = useEditor.getState();
  const name = `${(s.projectName || 'project').replace(/[\\/:*?"<>|]+/g, '_')}.frzh`;
  const blob = new Blob([projectJson()], { type: 'application/json' });
  const w = window as Window & { showSaveFilePicker?: (o: object) => Promise<FileSystemFileHandle> };
  if (w.showSaveFilePicker) {
    try {
      const handle = await w.showSaveFilePicker({ suggestedName: name, types: [{ description: 'Video Éditeur project', accept: { 'application/json': ['.frzh'] } }] });
      const writable = await handle.createWritable();
      await writable.write(blob); await writable.close();
    } catch (e) { if ((e as DOMException).name !== 'AbortError') s.toast(String(e), 'error'); return; }
  } else downloadBlob(blob, name);
  s.markSaved();
  await autosave();
}

function pickSubtitleFile(language: 'fr' | 'zh' | 'en') {
  const input = document.createElement('input');
  input.type = 'file'; input.accept = '.srt,.vtt';
  input.onchange = () => { const f = input.files?.[0]; if (f) void importSubtitleFile(f, language); };
  input.click();
}

function ProjectTitleInput({ value, onChange }: { value: string; onChange: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (!editing) setDraft(value); }, [value, editing]);
  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed !== value) onChange(trimmed);
    setEditing(false);
  };

  if (editing) {
    return (
      <input
        ref={inputRef}
        type="text"
        value={draft}
        placeholder={t('Untitled project')}
        aria-label={t('Project name')}
        data-testid="project-title-input"
        className="field h-7 w-48 max-w-full px-2 text-center text-[12px] text-ink"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') { e.preventDefault(); commit(); }
          else if (e.key === 'Escape') { e.preventDefault(); setDraft(value); setEditing(false); }
        }}
      />
    );
  }

  return (
    <button
      type="button"
      onClick={() => { setDraft(value); setEditing(true); }}
      title={t('Click to rename project')}
      className="group inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md px-2 py-1 text-[12px] text-ink/90 transition-colors hover:bg-panel2 hover:text-ink"
    >
      <span className="truncate" data-testid="project-title">{value || t('Untitled project')}</span>
      <Pencil size={11} aria-hidden="true" className="shrink-0 text-muted opacity-50 transition-opacity group-hover:opacity-100" />
    </button>
  );
}

export function Toolbar() {
  const view = useEditor(useShallow((x) => ({
    project: x.project, past: x.past, future: x.future, selection: x.selection, prefs: x.prefs,
    projectName: x.projectName, savedProject: x.savedProject, savedProjectName: x.savedProjectName,
    saveStatus: x.saveStatus, lastSavedAt: x.lastSavedAt, saveError: x.saveError,
  })));
  const s = { ...useEditor.getState(), ...view, get playhead() { return currentPlayheadMs(); } };
  const dirty = isDirty(s);
  const savedTime = s.lastSavedAt ? new Date(s.lastSavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  const exportSubs = (format: 'srt' | 'vtt', lang: 'fr' | 'zh' | 'en', second?: 'fr' | 'zh' | 'en') => {
    const { name, text } = subtitleExport(format, lang, second);
    downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), name);
  };
  const hasLang = (l: string) => s.project.cues.some((c) => c.language === l && !c.trackID);
  return (
    <header className="flex h-11 shrink-0 items-center gap-1 border-b border-grid bg-panel px-2" data-testid="toolbar">
      <Film size={18} className="ml-1 text-accent" />
      <span className="mr-2 font-semibold">Video Éditeur</span>
      <MenuButton label={t('File')} testId="menu-file">
        <Item onSelect={() => { if (!dirty || confirm(t('Discard unsaved changes?'))) newEmptyProject(); }}>{t('New project')}</Item>
        <Item onSelect={() => s.setDialog('projects')} testId="menu-projects">{t('Projects…')}</Item>
        <Item onSelect={() => void pickAndImport()} shortcut={`${mod}I`}>{t('Import media…')}</Item>
        <Sep />
        <Item onSelect={() => void saveProject()} shortcut={`${mod}S`}>{t('Save')}</Item>
        <Item onSelect={() => void saveProjectFile()} testId="menu-save-file">{t('Save project file (.frzh)…')}</Item>
        <Sep />
        <Item onSelect={() => s.setDialog('export')} shortcut={`${mod}E`}>{t('Export video…')}</Item>
        <Menu.Sub>
          <Menu.SubTrigger className="menu-item">{t('Export subtitles')}</Menu.SubTrigger>
          <Menu.Portal><Menu.SubContent className="menu">
            {(['fr', 'zh', 'en'] as const).map((l) => <Item key={l} disabled={!hasLang(l)} onSelect={() => exportSubs('srt', l)} testId={`export-srt-${l}`}>{t('{0} SRT', l.toUpperCase())}</Item>)}
            {(['fr', 'zh', 'en'] as const).map((l) => <Item key={`v${l}`} disabled={!hasLang(l)} onSelect={() => exportSubs('vtt', l)}>{t('{0} WebVTT', l.toUpperCase())}</Item>)}
            <Sep />
            <Item disabled={!hasLang('fr') || !hasLang('zh')} onSelect={() => exportSubs('srt', 'fr', 'zh')} testId="export-srt-bilingual">{t('Bilingual SRT (FR + 中文)')}</Item>
            <Item disabled={!hasLang('en') || !hasLang('zh')} onSelect={() => exportSubs('srt', 'en', 'zh')}>{t('Bilingual SRT (EN + 中文)')}</Item>
            <Item disabled={!hasLang('fr') || !hasLang('en')} onSelect={() => exportSubs('srt', 'fr', 'en')}>{t('Bilingual SRT (FR + EN)')}</Item>
          </Menu.SubContent></Menu.Portal>
        </Menu.Sub>
      </MenuButton>
      <MenuButton label={t('Edit')}>
        <Item onSelect={s.undo} shortcut={`${mod}Z`} disabled={!s.past.length}>{t('Undo')}</Item>
        <Item onSelect={s.redo} shortcut={`${mod}⇧Z`} disabled={!s.future.length}>{t('Redo')}</Item>
        <Sep />
        <Item onSelect={splitAtPlayhead} shortcut="S">{t('Split at playhead')}</Item>
        <Item onSelect={() => duplicateSelection()} disabled={s.selection.kind !== 'clip'}>{t('Duplicate')}</Item>
        <Item onSelect={() => deleteSelection(true)} shortcut="⌫" disabled={!s.selection.ids.length}>{t('Delete')}</Item>
        <Item onSelect={() => deleteSelection(false)} disabled={s.selection.kind !== 'clip'}>{t('Delete and leave gap')}</Item>
        <Sep />
        <Item onSelect={() => useEditor.setState({ inPoint: Math.round(s.playhead) })} shortcut="I">{t('Set in point')}</Item>
        <Item onSelect={() => useEditor.setState({ outPoint: Math.round(s.playhead) })} shortcut="O">{t('Set out point')}</Item>
        <Item onSelect={() => useEditor.setState({ inPoint: undefined, outPoint: undefined })}>{t('Clear in/out')}</Item>
      </MenuButton>
      <MenuButton label={t('Subtitles')} testId="menu-subtitles">
        <Item onSelect={() => addSubtitle('fr')} testId="add-fr">{t('Add French subtitle')}</Item>
        <Item onSelect={() => addSubtitle('zh')} testId="add-zh">{t('Add Chinese subtitle')}</Item>
        <Item onSelect={() => addSubtitle('en')} testId="add-en">{t('Add English subtitle')}</Item>
        <Item onSelect={() => s.apply((p) => { const r = addingText(p, Math.round(s.playhead), undefined, (n) => t('Text {0}', n)); s.select({ kind: 'cue', ids: [r.cue.id] }); return r.project; })}>{t('Add text')}</Item>
        <Sep />
        <Item onSelect={() => pickSubtitleFile('fr')}>{t('Import French SRT/VTT…')}</Item>
        <Item onSelect={() => pickSubtitleFile('zh')}>{t('Import Chinese SRT/VTT…')}</Item>
        <Item onSelect={() => pickSubtitleFile('en')}>{t('Import English SRT/VTT…')}</Item>
        <Sep />
        <Item onSelect={() => openSubtitleTools('offset')}>{t('Shift timing…')}</Item>
        <Item onSelect={() => openSubtitleTools('replace')}>{t('Search and replace…')}</Item>
        <Item onSelect={() => openSubtitleTools('duplicate')}>{t('Duplicate a language to a text track…')}</Item>
      </MenuButton>
      <MenuButton label={t('AI')} testId="menu-ai">
        <Item onSelect={() => s.setDialog('ai')} testId="menu-ai-open"><Sparkles size={14} />{t('Transcribe and translate (local)…')}</Item>
        <Item onSelect={() => openAiDialog('bilingual')} testId="menu-ai-bilingual"><Languages size={14} />{t('Generate bilingual subtitles…')}</Item>
      </MenuButton>
      <button className="rounded-md px-2 py-1 text-[13px] hover:bg-panel2" title={t('Settings, storage and privacy')} onClick={() => s.setDialog('settings')} data-testid="settings">{t('Settings')}</button>
      <div className="flex min-w-0 flex-1 items-center justify-center gap-2 px-2 text-[12px] text-muted">
        <ProjectTitleInput value={s.projectName} onChange={s.setProjectName} />
        {s.saveStatus === 'saving' ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted" data-testid="save-status">
            <Loader2 size={11} className="animate-spin" />{t('Saving…')}
          </span>
        ) : s.saveStatus === 'error' ? (
          <button type="button" onClick={() => void saveProject()} className="inline-flex shrink-0 items-center gap-1 text-[11px] text-danger hover:underline"
            title={s.saveError ?? t('Save failed')} data-testid="save-status">{t('Save failed · Retry')}</button>
        ) : dirty ? (
          <button type="button" onClick={() => void saveProject()} className="inline-flex shrink-0 items-center gap-1 text-[11px] text-warn hover:underline"
            title={t('Unsaved changes')} data-testid="save-status">
            <span className="h-2 w-2 shrink-0 rounded-full bg-warn" data-testid="dirty-indicator" />{t('Unsaved')}
          </button>
        ) : s.saveStatus === 'saved' && savedTime ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted/80" title={t('All changes saved in this browser')} data-testid="save-status">
            <Check size={11} className="text-accent" />{s.prefs.autosave ? t('Auto-saved {0}', savedTime) : t('Saved {0}', savedTime)}
          </span>
        ) : null}
      </div>
      <button className="btn btn-primary ml-1" onClick={() => s.setDialog('export')} data-testid="export-open" disabled={s.project.duration <= 0}><Download size={15} />{t('Export')}</button>
    </header>
  );
}

/** Editing buttons (undo/redo, split, duplicate, delete, snapping, add subtitle), shown in the playback bar under the preview. */
export function EditTools() {
  const view = useEditor(useShallow((x) => ({ project: x.project, past: x.past, future: x.future, selection: x.selection, prefs: x.prefs })));
  const s = { ...useEditor.getState(), ...view };
  return (
    <div className="flex shrink-0 items-center gap-0.5" data-testid="edit-tools">
      <IconButton label={t('Undo')} shortcut={`${mod}Z`} onClick={s.undo} disabled={!s.past.length} testId="undo"><Undo2 size={16} /></IconButton>
      <IconButton label={t('Redo')} shortcut={`${mod}⇧Z`} onClick={s.redo} disabled={!s.future.length} testId="redo"><Redo2 size={16} /></IconButton>
      <IconButton label={t('Split at playhead')} shortcut="S" onClick={splitAtPlayhead} testId="split"><Scissors size={16} /></IconButton>
      <IconButton label={t('Duplicate')} onClick={() => duplicateSelection()} disabled={s.selection.kind !== 'clip'}><Copy size={16} /></IconButton>
      <IconButton label={t('Delete')} shortcut="⌫" onClick={() => deleteSelection(true)} disabled={!s.selection.ids.length} testId="delete"><Trash2 size={16} /></IconButton>
        <IconButton label={s.prefs.snapping ? t('Snapping on') : t('Snapping off')} active={s.prefs.snapping} onClick={() => s.setPrefs({ snapping: !s.prefs.snapping })}><Magnet size={16} /></IconButton>
      <IconButton label={t('Add subtitle at playhead')} onClick={() => addSubtitle(s.project.cues.some((c) => c.language === 'fr') || !s.project.cues.length ? 'fr' : 'zh')}><Plus size={16} /></IconButton>
    </div>
  );
}
