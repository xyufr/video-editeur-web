// Project manager: recent projects stored in this browser, open/rename/duplicate/delete, open a .frzh file.
import { confirmDialog } from '../ConfirmDialog';
import { Copy, FolderOpen, Pencil, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { newId } from '../../core/util';
import { t } from '../../i18n';
import { loadStoredProject, newEmptyProject, openProjectFile, autosave } from '../../state/actions';
import { db, type ProjectRecord } from '../../state/db';
import { isDirty, useEditor } from '../../state/store';
import { IconButton, Modal } from '../primitives';

export function ProjectsDialog() {
  const open = useEditor((s) => s.dialog === 'projects');
  const currentId = useEditor((s) => s.projectId);
  const [list, setList] = useState<ProjectRecord[]>([]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [name, setName] = useState('');
  const refresh = () => void db.listProjects().then(setList).catch(() => setList([]));
  useEffect(() => { if (open) { void autosave().finally(refresh); } }, [open]);
  const close = () => useEditor.getState().setDialog(null);
  const guard = () => !isDirty(useEditor.getState()) || confirm(t('The current project has unsaved changes. It is kept in this browser, but continue?'));

  const openFile = () => {
    if (!guard()) return;
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.frzh,.json,application/json';
    input.onchange = async () => { const f = input.files?.[0]; if (f) { await openProjectFile(f); close(); } };
    input.click();
  };

  return (
    <Modal open={open} onClose={close} title={t('Projects')} width="w-[640px]" testId="projects-dialog" footer={<>
      <button className="btn mr-auto" onClick={openFile} data-testid="open-project-file"><FolderOpen size={15} />{t('Open project file (.frzh)…')}</button>
      <button className="btn btn-primary" onClick={() => { if (guard()) { newEmptyProject(); close(); } }}>{t('New project')}</button>
    </>}>
      <p className="mb-2 text-[12px] text-muted">{t('Projects are saved automatically in this browser. Media files are referenced, not copied: keep the originals on your disk. Native .frzh projects can be opened and their media relinked by importing the same files.')}</p>
      {list.length === 0 && <p className="py-6 text-center text-muted">{t('No saved projects yet')}</p>}
      <ul className="flex max-h-[50vh] flex-col gap-1 overflow-y-auto" data-testid="project-list">
        {list.map((p) => (
          <li key={p.id} className={`flex items-center gap-2 rounded-md border px-2 py-1.5 ${p.id === currentId ? 'border-accent/60' : 'border-grid'}`} data-testid="project-row">
            {renaming === p.id ? (
              <input autoFocus className="field flex-1" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={async (e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                  await db.putProject({ ...p, name: name || p.name });
                  if (p.id === currentId) useEditor.getState().setProjectName(name || p.name);
                  setRenaming(null); refresh();
                } else if (e.key === 'Escape') setRenaming(null);
              }} />
            ) : (
              <button className="min-w-0 flex-1 truncate text-left" onClick={async () => { if (p.id === currentId || guard()) { await loadStoredProject(p.id); close(); } }}>
                <span className="text-ink">{p.name || t('Untitled project')}</span>
                <span className="ml-2 text-[11px] text-muted">{new Date(p.updatedAt).toLocaleString()}</span>
                {p.id === currentId && <span className="ml-2 text-[11px] text-accent">{t('open')}</span>}
              </button>
            )}
            <IconButton label={t('Rename')} onClick={() => { setRenaming(p.id); setName(p.name); }}><Pencil size={14} /></IconButton>
            <IconButton label={t('Duplicate')} onClick={async () => {
              const id = newId();
              await db.putProject({ ...p, id, name: t('{0} copy', p.name), updatedAt: Date.now() });
              for (const m of await db.mediaFor(p.id)) await db.putMedia({ ...m, id: newId(), projectId: id });
              refresh();
            }}><Copy size={14} /></IconButton>
            <IconButton label={t('Delete')} disabled={p.id === currentId} onClick={async () => {
              const ok = await confirmDialog({
                title: t('Delete the project "{0}"?', p.name),
                note: t('It is removed from this browser. Your media files on disk are not affected.'),
                confirmLabel: t('Delete project'),
              });
              if (!ok) return;
              await db.deleteProject(p.id); refresh();
            }}><Trash2 size={14} /></IconButton>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
