// SMaLL-100 FR/ZH/EN: a custom compressed SMaLL-100 (knowledge-distilled, French–Chinese–English fine-tuned,
// vocabulary pruned to 41,700 pieces, INT8) run with ONNX Runtime Web (WASM, single thread). It is not a
// Transformers.js pipeline: the supplied translator.mjs does BPE, embedding lookup, encoder/decoder/projection
// graphs and greedy decoding. All files are static assets of this site, served from a versioned directory.

import { SMALL100 } from '../models/registry';
import { parseManifestFor, type ModelManifest } from '../models/types';

export const SMALL100_ID = 'small100-fr-zh-en';
export const SMALL100_VERSION = 'v2';
export const SMALL100_TITLE = 'SMaLL-100 FR / ZH / EN';
/** Directory of the current release, relative to the site root. A new release gets a new directory. */
export const SMALL100_PATH = `/models/${SMALL100_ID}/${SMALL100_VERSION}/`;
/** SHA-256 of the release's manifest.json: the manifest itself is verified before it is trusted. */
export const SMALL100_MANIFEST_SHA256 = '8cd080b5d414264348630947707b375f2edf2bbee929bd0300f0d3aa4d0bf3db';
/** Total size of the model files (from the manifest; used only until the manifest has been read). */
export const SMALL100_BYTES_HINT = 249552530;
export const SMALL100_LANGS = ['fr', 'zh', 'en'] as const;
export type Small100Lang = (typeof SMALL100_LANGS)[number];
/** Limits of the supplied translator (input characters, input tokens incl. control tokens, generated tokens). */
export const SMALL100_LIMITS = { chars: 256, tokens: 256, steps: 48 } as const;
export const SMALL100_LICENSE = 'MIT (SMaLL-100 base model, alirezamsh/small100) · ONNX Runtime MIT';
export const SMALL100_LICENSE_URL = 'https://huggingface.co/alirezamsh/small100';

export const small100Base = (origin = globalThis.location?.origin ?? 'http://localhost') => new URL(SMALL100_PATH, origin).href;

export type { ManifestFile, ManifestPart } from '../models/types';
export { allParts, sha256Hex } from '../models/types';
export interface Small100Manifest extends ModelManifest {
  languages: string[];
}

export function isSmall100Lang(l: string): l is Small100Lang {
  return (SMALL100_LANGS as readonly string[]).includes(l);
}

/** Parses and checks a manifest's bytes against the pinned SHA-256 and the expected shape. */
export const parseManifest = (bytes: Uint8Array) => parseManifestFor<Small100Manifest>(SMALL100, bytes);
