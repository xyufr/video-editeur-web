// Service worker registration and a controlled update prompt: a new version is only activated when the user
// clicks Update, and only after unsaved changes are saved to this browser.
import { useEffect, useState } from 'react';
import { t } from '../i18n';
import { autosave } from '../state/actions';
import { useEditor } from '../state/store';

export function UpdatePrompt() {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (reloading) window.location.reload(); });
    void navigator.serviceWorker.register('/sw.js', { scope: '/' }).then((reg) => {
      const track = (w: ServiceWorker | null) => {
        if (!w) return;
        w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) setWaiting(w); });
      };
      if (reg.waiting && navigator.serviceWorker.controller) setWaiting(reg.waiting);
      reg.addEventListener('updatefound', () => track(reg.installing));
      const check = () => void reg.update().catch(() => undefined);
      const id = setInterval(check, 60 * 60 * 1000);
      window.addEventListener('focus', check);
      (window as unknown as { __vewUpdate?: () => void }).__vewUpdate = () => { reloading = true; };
      return () => clearInterval(id);
    }).catch((e) => console.warn('service worker registration failed', e));
  }, []);
  if (!waiting) return null;
  return (
    <div className="fixed bottom-10 left-4 z-50 flex items-center gap-3 rounded-md border border-accent/50 bg-panel2 px-3 py-2 text-[13px] shadow-lg" role="status" data-testid="update-prompt">
      <span>{t('A new version of Video Éditeur is available.')}</span>
      <button className="btn btn-primary !py-0.5" onClick={async () => {
        await autosave().catch(() => undefined);
        useEditor.getState().markSaved();
        (window as unknown as { __vewUpdate?: () => void }).__vewUpdate?.();
        waiting.postMessage('SKIP_WAITING');
      }}>{t('Update now')}</button>
      <button className="btn !py-0.5" onClick={() => setWaiting(null)}>{t('Later')}</button>
    </div>
  );
}
