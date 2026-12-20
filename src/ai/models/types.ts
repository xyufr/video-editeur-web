// Shared types and helpers for the self-hosted model packages. Every package is a versioned static directory of
// this site (/models/<id>/<version>/) with a manifest.json that lists each logical file, its SHA-256 and its
// chunks. The app pins each manifest's own SHA-256, so a manifest is verified before it is trusted.

export interface ManifestPart { path: string; bytes: number; sha256: string }
export interface ManifestFile { bytes: number; sha256: string; parts: ManifestPart[] }
export interface ModelManifest {
  id: string;
  version: string;
  totalBytes: number;
  files: Record<string, ManifestFile>;
  [extra: string]: unknown;
}

export type ModelTask = 'speech-recognition' | 'translation';

export interface ModelDescriptor {
  id: string;
  version: string;
  /** The manifest's own "version" field when it differs from the release directory (default: version). */
  manifestVersion?: string;
  title: string;
  task: ModelTask;
  /** Directory of the release, relative to the site root, with a trailing slash. */
  path: string;
  /** SHA-256 of manifest.json (pinned). */
  manifestSha256: string;
  /** Total model bytes and chunk count from the manifest (used only until the manifest has been read). */
  bytesHint: number;
  partsHint: number;
  /** Weight chunks (shown to the user; configuration files are not split). */
  weightChunks: number;
  /** Files the inference worker imports from the directory (cached by the service worker, not stored here). */
  runtimeFiles: string[];
  backend: 'WebGPU · FP16' | 'WebAssembly · INT8';
  license: string;
  licenseUrl: string;
  /** Extra identity checks on the parsed manifest. */
  check(m: ModelManifest): boolean;
}

export const allParts = (m: ModelManifest): ManifestPart[] => Object.values(m.files).flatMap((f) => f.parts);

export async function sha256Hex(data: BufferSource): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Chunk paths are plain names, optionally in one sub-directory (Whisper's onnx/…). */
const SAFE_PATH = /^[a-z0-9._-]+(\/[a-z0-9._-]+)?$/i;

/** Parses and checks a manifest's bytes against the pinned SHA-256 and the expected shape. */
export async function parseManifestFor<M extends ModelManifest = ModelManifest>(d: ModelDescriptor, bytes: Uint8Array): Promise<M> {
  const sum = await sha256Hex(bytes as Uint8Array<ArrayBuffer>);
  if (sum !== d.manifestSha256) throw new Error(`manifest.json SHA-256 mismatch (${sum.slice(0, 12)}…)`);
  const m = JSON.parse(new TextDecoder().decode(bytes)) as M;
  if (m.id !== d.id || m.version !== (d.manifestVersion ?? d.version) || !m.files || !Number.isFinite(m.totalBytes) || !d.check(m)) throw new Error('Unexpected manifest.json');
  for (const p of allParts(m)) if (!SAFE_PATH.test(p.path) || p.path.includes('..')) throw new Error(`Unexpected file name ${p.path}`);
  return m;
}

/** OPFS file names cannot contain "/": sub-directory chunks are stored flat ("onnx/x" → "onnx~x"). */
export const storageName = (path: string) => path.replace(/\//g, '~');
export const pathFromStorage = (name: string) => name.replace(/~/g, '/');
