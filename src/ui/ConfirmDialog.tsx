// In-app confirmation dialog (replaces window.confirm for destructive actions): themed like the rest of the
// editor, lists what will be removed, focuses Cancel first so Enter never deletes by accident, Esc cancels.
import * as Dialog from '@radix-ui/react-dialog';
import { CircleAlert, Info, Trash2, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n';

export interface ConfirmOptions {
  title: string;
  /** Short lines such as "54 subtitles", shown as a list of what will be removed. */
  items?: string[];
  /** Extra information (e.g. "Your media files are not affected."). */
  note?: string;
  /** Ctrl/Cmd+Z can bring it back; otherwise the dialog says the action cannot be undone. */
  undoable?: boolean;
  confirmLabel?: string;
}

type Pending = ConfirmOptions & { resolve: (ok: boolean) => void };
let show: ((p: Pending) => void) | undefined;

/** Opens the dialog and resolves true when the user confirms. Falls back to window.confirm if not mounted. */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  if (!show) return Promise.resolve(window.confirm([options.title, ...(options.items ?? []), options.note ?? ''].join('\n')));
  return new Promise((resolve) => show!({ ...options, resolve }));
}

export function ConfirmDialogHost() {
  const [pending, setPending] = useState<Pending | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { show = setPending; return () => { show = undefined; }; }, []);
  const close = (ok: boolean) => { pending?.resolve(ok); setPending(null); };
  // Esc closes only this dialog, even on top of another one (whose own Escape listener would run first).
  useEffect(() => {
    if (!pending) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      pending.resolve(false);
      setPending(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [pending]);
  return (
    <Dialog.Root open={!!pending} onOpenChange={(o) => { if (!o) close(false); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/50 backdrop-blur-[2px]" />
        <Dialog.Content data-testid="confirm-dialog" onOpenAutoFocus={(e) => { e.preventDefault(); cancelRef.current?.focus(); }}
          className="fixed left-1/2 top-1/2 z-[61] w-[400px] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-grid bg-panel p-5 shadow-2xl">
          {pending && <>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-danger/15 text-danger"><Trash2 size={18} /></div>
              <div className="min-w-0 flex-1">
                <Dialog.Title className="text-[15px] font-semibold leading-6" data-testid="confirm-title">{pending.title}</Dialog.Title>
                <Dialog.Description asChild>
                  <div className="mt-2 space-y-2 text-[13px] text-muted">
                    {pending.items?.length ? (
                      <>
                        <div>{t('This will remove:')}</div>
                        <ul className="flex flex-wrap gap-1.5" data-testid="confirm-items">
                          {pending.items.map((item) => <li key={item} className="rounded-md border border-danger/30 bg-danger/10 px-2 py-0.5 text-[12px] font-medium text-danger">{item}</li>)}
                        </ul>
                      </>
                    ) : null}
                    {pending.note && <div className="flex items-start gap-1.5 text-[12px]" data-testid="confirm-note"><Info size={13} className="mt-0.5 shrink-0" />{pending.note}</div>}
                    {pending.undoable
                      ? <div className="flex items-center gap-1.5 text-[12px]"><Undo2 size={13} />{t('You can undo this with Ctrl/Cmd+Z.')}</div>
                      : <div className="flex items-center gap-1.5 text-[12px] font-medium text-danger" data-testid="confirm-permanent"><CircleAlert size={13} />{t('This cannot be undone.')}</div>}
                  </div>
                </Dialog.Description>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button ref={cancelRef} className="btn" onClick={() => close(false)} data-testid="confirm-cancel">{t('Cancel')}</button>
              <button className="btn btn-danger-solid" onClick={() => close(true)} data-testid="confirm-ok"><Trash2 size={14} />{pending.confirmLabel ?? t('Delete')}</button>
            </div>
          </>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
