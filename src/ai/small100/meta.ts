// SMaLL-100 FR/ZH/EN: a custom compressed SMaLL-100 (knowledge-distilled, French–Chinese–English fine-tuned,
// vocabulary pruned to 41,700 pieces, INT8) run with ONNX Runtime Web (WASM, single thread). It is not a
// Transformers.js pipeline: the supplied translator.mjs does BPE, embedding lookup, encoder/decoder/projection
// graphs and greedy decoding. All files are static assets of this site, served from a versioned directory.

export const SMALL100_ID = 'small100-fr-zh-en';
export const SMALL100_VERSION = 'v1';
export const SMALL100_TITLE = 'SMaLL-100 FR / ZH / EN';
/** Directory of the current release, relative to the site root. A new release gets a new directory. */
export const SMALL100_PATH = `/models/${SMALL100_ID}/${SMALL100_VERSION}/`;
/** SHA-256 of the release's manifest.json: the manifest itself is verified before it is trusted. */
export const SMALL100_MANIFEST_SHA256 = '03c1aa8d1a4b783e945560dd364755b3c1d08cc16a6ca4045ca5499008819e30';
/** Total size of the model files (from the manifest; used only until the manifest has been read). */
export const SMALL100_BYTES_HINT = 249556801;
export const SMALL100_LANGS = ['fr', 'zh', 'en'] as const;
export type Small100Lang = (typeof SMALL100_LANGS)[number];
/** Limits of the supplied translator (input characters, input tokens incl. control tokens, generated tokens). */
export const SMALL100_LIMITS = { chars: 256, tokens: 256, steps: 48 } as const;
export const SMALL100_LICENSE = 'MIT (SMaLL-100 base model, alirezamsh/small100) · ONNX Runtime MIT';
export const SMALL100_LICENSE_URL = 'https://huggingface.co/alirezamsh/small100';

export const small100Base = (origin = globalThis.location?.origin ?? 'http://localhost') => new URL(SMALL100_PATH, origin).href;

export interface ManifestPart { path: string; bytes: number; sha256: string }
export interface ManifestFile { bytes: number; sha256: string; parts: ManifestPart[] }
export interface Small100Manifest {
  version: string;
  id: string;
  languages: string[];
  totalBytes: number;
  files: Record<string, ManifestFile>;
}

export const allParts = (m: Small100Manifest): ManifestPart[] => Object.values(m.files).flatMap((f) => f.parts);

export function isSmall100Lang(l: string): l is Small100Lang {
  return (SMALL100_LANGS as readonly string[]).includes(l);
}

export async function sha256Hex(data: BufferSource): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Parses and checks a manifest's bytes against the pinned SHA-256 and the expected shape. */
export async function parseManifest(bytes: Uint8Array): Promise<Small100Manifest> {
  const sum = await sha256Hex(bytes as Uint8Array<ArrayBuffer>);
  if (sum !== SMALL100_MANIFEST_SHA256) throw new Error(`manifest.json SHA-256 mismatch (${sum.slice(0, 12)}…)`);
  const m = JSON.parse(new TextDecoder().decode(bytes)) as Small100Manifest;
  if (m.id !== SMALL100_ID || m.version !== SMALL100_VERSION || !m.files || !Number.isFinite(m.totalBytes)) throw new Error('Unexpected manifest.json');
  for (const p of allParts(m)) if (!/^[a-z0-9._-]+$/i.test(p.path)) throw new Error(`Unexpected file name ${p.path}`);
  return m;
}
