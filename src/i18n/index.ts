// Localization (French, English, Chinese). Web UI strings are keyed by their English text and translated
// through `fr`/`zh` tables; messages from the ported core are keyed by the native Chinese strings and use the
// native app's English table plus a French table. Values are inserted with {0}, {1}… placeholders and are
// always rendered as plain text by React (never as HTML).
import nativeEn from './native-en.json';
import coreFr from './core-fr.json';
import { FR, ZH } from './strings';

export type Lang = 'fr' | 'en' | 'zh';
export const LANGS: { id: Lang; label: string }[] = [
  { id: 'fr', label: 'Français' },
  { id: 'en', label: 'English' },
  { id: 'zh', label: '中文' },
];

let current: Lang = 'en';
export function setLanguage(lang: Lang) { current = lang; if (typeof document !== 'undefined') document.documentElement.lang = lang === 'zh' ? 'zh-CN' : lang; }
export function language(): Lang { return current; }

export function detectLanguage(): Lang {
  const langs = typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : [];
  for (const l of langs) {
    const code = l.toLowerCase();
    if (code.startsWith('fr')) return 'fr';
    if (code.startsWith('zh')) return 'zh';
    if (code.startsWith('en')) return 'en';
  }
  return 'en';
}

function format(text: string, args: (string | number)[]): string {
  return text.replace(/\{(\d+)\}/g, (_, i: string) => String(args[Number(i)] ?? ''));
}

/** Translate a web UI string (English source text). */
export function t(english: string, ...args: (string | number)[]): string {
  const table = current === 'fr' ? FR : current === 'zh' ? ZH : undefined;
  return format(table?.[english] ?? english, args);
}

/** Translate a core/native message keyed by its Chinese text. */
export function tc(chinese: string, args: (string | number)[] = []): string {
  if (current === 'zh') return format(chinese, args);
  const en = (nativeEn as Record<string, string>)[chinese];
  if (current === 'fr') {
    const fr = (coreFr as Record<string, string>)[chinese];
    if (fr) return format(fr, args);
  }
  return format(en ?? chinese, args);
}

export function formatTime(ms: number, withMs = true): string {
  const sign = ms < 0 ? '-' : '';
  const v = Math.abs(Math.round(ms));
  const h = Math.floor(v / 3_600_000), m = Math.floor((v % 3_600_000) / 60_000), s = Math.floor((v % 60_000) / 1000), f = v % 1000;
  const base = `${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(s).padStart(2, '0')}`;
  return sign + (withMs ? `${base}.${String(f).padStart(3, '0')}` : base);
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
}
