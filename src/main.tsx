import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { registerFonts } from './engine/fonts';
import { setLanguage } from './i18n';
import { applyTheme, useEditor } from './state/store';
import { App } from './ui/App';

setLanguage(useEditor.getState().prefs.lang);
applyTheme(useEditor.getState().prefs.theme); // before the first render: no flash of the wrong theme

// Test hook (enabled only when localStorage "vew.test" is "1", as the E2E suite does): read-only access to the
// editor state for assertions. It exposes nothing beyond what the page already holds.
try {
  if (localStorage.getItem('vew.test') === '1') (window as unknown as { __vew: unknown }).__vew = { state: () => useEditor.getState() };
} catch { /* storage disabled */ }
void registerFonts().catch((e) => console.warn('fonts', e));

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
