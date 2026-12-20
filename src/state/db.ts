// IndexedDB persistence (metadata only): projects (JSON text), media records (name, size, metadata and, where
// the browser supports it, a FileSystemFileHandle so the original file can be reopened without copying it),
// and small caches. Media bytes are never copied into IndexedDB.
import type { MediaInfo } from '../media/probe';

const DB_NAME = 'video-editeur-web';
const DB_VERSION = 1;

export interface ProjectRecord {
  id: string;
  name: string;
  json: string;
  updatedAt: number;
  savedAt?: number;
  /** Small JPEG data URL of the first frame, for the project list. */
  thumbnail?: string;
}

export interface MediaRecord {
  id: string;
  projectId: string;
  name: string;
  size: number;
  lastModified: number;
  type: string;
  info?: MediaInfo;
  handle?: FileSystemFileHandle;
  /** Name of a private copy kept in OPFS (optional, user-requested). */
  opfsCopy?: string;
}

let dbPromise: Promise<IDBDatabase> | undefined;

export function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('media')) db.createObjectStore('media', { keyPath: 'id' }).createIndex('projectId', 'projectId');
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return openDb().then((db) => new Promise<T | undefined>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const req = run(s);
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export const db = {
  putProject: (r: ProjectRecord) => tx('projects', 'readwrite', (s) => s.put(r)),
  getProject: (id: string) => tx<ProjectRecord>('projects', 'readonly', (s) => s.get(id)),
  deleteProject: async (id: string) => {
    await tx('projects', 'readwrite', (s) => s.delete(id));
    const media = await db.mediaFor(id);
    await Promise.all(media.map((m) => db.deleteMedia(m.id)));
  },
  listProjects: async (): Promise<ProjectRecord[]> => ((await tx<ProjectRecord[]>('projects', 'readonly', (s) => s.getAll())) ?? []).sort((a, b) => b.updatedAt - a.updatedAt),
  putMedia: (r: MediaRecord) => tx('media', 'readwrite', (s) => s.put(r)),
  deleteMedia: (id: string) => tx('media', 'readwrite', (s) => s.delete(id)),
  mediaFor: async (projectId: string): Promise<MediaRecord[]> => (await tx<MediaRecord[]>('media', 'readonly', (s) => s.index('projectId').getAll(projectId))) ?? [],
  getKv: <T>(key: string) => tx<T>('kv', 'readonly', (s) => s.get(key)),
  setKv: (key: string, value: unknown) => tx('kv', 'readwrite', (s) => s.put(value, key)),
};

export async function storageEstimate(): Promise<{ usage: number; quota: number; persisted: boolean }> {
  const est = navigator.storage?.estimate ? await navigator.storage.estimate() : { usage: 0, quota: 0 };
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : false;
  return { usage: est.usage ?? 0, quota: est.quota ?? 0, persisted };
}
