// Bundled, redistributable (OFL) fonts shared by preview and export.
//
// Every unicode-range subset of every face is registered as a FontFace on the current FontFaceSet
// (`document.fonts` on the main thread, `self.fonts` in a worker). Browsers only download the subsets that
// text actually needs, so a French project never fetches the Chinese font files. `ensureFonts` awaits the
// subsets a set of strings needs before drawing, which makes the first exported frame identical to preview.
// Fonts are same-origin static assets: no third-party font service is contacted.

export interface FontManifest {
  version: number;
  families: { id: string; family: string; faces: { weight: number; style: 'normal' | 'italic'; subsets: { file: string; ranges: [number, number][] }[] }[] }[];
}

export const FAMILY_SANS = 'VE Noto Sans';
export const FAMILY_CJK = 'VE Noto Sans SC';
export const FAMILY_CONDENSED = 'VE Roboto Condensed';

/** Fonts offered in the style inspector (label, stored value). Stored values stay compatible with the native app. */
export const FONT_CHOICES: { label: string; value: string }[] = [
  { label: 'Noto Sans', value: 'Noto Sans' },
  { label: 'Noto Sans SC (中文)', value: 'Noto Sans SC' },
  { label: 'Roboto Condensed', value: 'Roboto Condensed' },
  { label: 'Arial → Noto Sans', value: 'ArialMT' },
  { label: 'Avenir Next Condensed → Roboto Condensed', value: 'AvenirNextCondensed-Regular' },
  { label: 'PingFang SC → Noto Sans SC', value: 'PingFangSC-Semibold' },
];

export interface ResolvedFont {
  family: string;
  weight: number;
  italic: boolean;
  /** CSS font-family list with CJK and Latin fallbacks from the bundled set only. */
  stack: string;
}

/**
 * Map a stored font name (often a macOS PostScript name written by the native app) to a bundled family.
 * The mapping is deterministic so preview and export always pick the same face.
 */
export function resolveFont(name: string, bold = false, italic = false): ResolvedFont {
  const n = name.toLowerCase();
  let family = FAMILY_SANS;
  if (n.includes('condensed') || n.includes('narrow') || n.includes('roboto')) family = FAMILY_CONDENSED;
  else if (/pingfang|hiragino|heiti|songti|kaiti|yahei|simhei|simsun|sc\b|cjk|noto sans sc|source han|hei|song/.test(n)) family = FAMILY_CJK;
  const heavy = /bold|semibold|demi|heavy|black/.test(n);
  const weight = bold || heavy ? 700 : 400;
  const it = italic || /italic|oblique/.test(n);
  const fallbacks = family === FAMILY_CJK ? [FAMILY_CJK, FAMILY_SANS] : [family, FAMILY_CJK];
  const stack = [...new Set(fallbacks)].map((f) => `"${f}"`).join(', ');
  return { family, weight, italic: it, stack };
}

export function cssFont(font: ResolvedFont, px: number): string {
  return `${font.italic ? 'italic ' : ''}${font.weight} ${px.toFixed(3)}px ${font.stack}`;
}

type FontSet = FontFaceSet & { add(face: FontFace): void };

function fontSet(): FontSet | undefined {
  const scope = globalThis as unknown as { fonts?: FontSet; document?: { fonts: FontSet } };
  return scope.document?.fonts ?? scope.fonts;
}

let registration: Promise<boolean> | undefined;

function assetUrl(path: string): string {
  const origin = (globalThis as unknown as { location?: { origin: string } }).location?.origin ?? '';
  return `${origin}/fonts/${path}`;
}

const hex = (n: number) => n.toString(16).toUpperCase();

/** Register the bundled faces once per realm (page or worker). Resolves false when fonts are unavailable. */
export function registerFonts(manifest?: FontManifest): Promise<boolean> {
  registration ??= (async () => {
    const set = fontSet();
    if (!set || typeof FontFace === 'undefined') return false;
    let data = manifest;
    if (!data) {
      const response = await fetch(assetUrl('manifest.json'));
      if (!response.ok) return false;
      data = (await response.json()) as FontManifest;
    }
    for (const family of data.families) {
      for (const face of family.faces) {
        for (const subset of face.subsets) {
          const unicodeRange = subset.ranges.map(([a, b]) => (a === b ? `U+${hex(a)}` : `U+${hex(a)}-${hex(b)}`)).join(', ');
          set.add(new FontFace(family.family, `url(${assetUrl(subset.file)}) format("woff2")`, {
            weight: String(face.weight), style: face.style, unicodeRange, display: 'block',
          }));
        }
      }
    }
    return true;
  })().catch(() => false);
  return registration;
}

/** Load the subsets needed to draw `texts` with the given fonts (bold/italic variants included). */
export async function ensureFonts(requests: { font: ResolvedFont; text: string }[]): Promise<void> {
  if (!(await registerFonts())) return;
  const set = fontSet();
  if (!set) return;
  const grouped = new Map<string, Set<string>>();
  for (const { font, text } of requests) {
    for (const family of font.stack.split(', ')) {
      const key = `${font.italic ? 'italic ' : ''}${font.weight} 16px ${family}`;
      const chars = grouped.get(key) ?? new Set<string>();
      for (const ch of text) chars.add(ch);
      grouped.set(key, chars);
    }
  }
  await Promise.all([...grouped].map(([key, chars]) => set.load(key, [...chars].join('') || ' ').catch(() => [])));
}
