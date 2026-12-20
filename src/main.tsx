import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { registerFonts } from './engine/fonts';
import { setLanguage } from './i18n';
import { useEditor } from './state/store';
import { App } from './ui/App';

setLanguage(useEditor.getState().prefs.lang);
void registerFonts().catch((e) => console.warn('fonts', e));

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
