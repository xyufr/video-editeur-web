// Byte sinks for the exporter: a user-chosen file (File System Access), a private OPFS file, or memory.
// All writes are positioned so the MP4 index can be patched in place without buffering the whole file.
import type { ByteSink } from './exporter';

type PositionedWritable = FileSystemWritableFileStream;

export async function fileHandleSink(handle: FileSystemFileHandle): Promise<ByteSink> {
  const writable: PositionedWritable = await handle.createWritable({ keepExistingData: false });
  return {
    write: (position, data) => writable.write({ type: 'write', position, data: data as Uint8Array<ArrayBuffer> }),
    close: () => writable.close(),
    abort: () => writable.abort().catch(() => undefined),
  };
}

export const OPFS_EXPORT_DIR = 'exports';

export async function opfsDir(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(OPFS_EXPORT_DIR, { create: true });
}

interface SyncHandle { write(data: ArrayBufferView, options: { at: number }): number; flush(): void; close(): void }

/** OPFS file; in a worker uses a synchronous access handle (fast, supported by Safari), else a writable stream. */
export async function opfsSink(name: string): Promise<ByteSink> {
  const dir = await opfsDir();
  const handle = await dir.getFileHandle(name, { create: true });
  const sync = (handle as unknown as { createSyncAccessHandle?: () => Promise<SyncHandle> }).createSyncAccessHandle;
  const isWorker = typeof (globalThis as { document?: unknown }).document === 'undefined';
  if (isWorker && sync) {
    const access = await sync.call(handle);
    let open = true;
    return {
      write: (position, data) => { access.write(data, { at: position }); },
      close: () => { access.flush(); access.close(); open = false; },
      abort: async () => { if (open) { access.close(); open = false; } await dir.removeEntry(name).catch(() => undefined); },
    };
  }
  const writable = await handle.createWritable({ keepExistingData: false });
  return {
    write: (position, data) => writable.write({ type: 'write', position, data: data as Uint8Array<ArrayBuffer> }),
    close: () => writable.close(),
    abort: async () => { await writable.abort().catch(() => undefined); await dir.removeEntry(name).catch(() => undefined); },
  };
}

/** In-memory sink (last resort for browsers without OPFS writes on the main thread). */
export function memorySink(onDone: (blob: Blob) => void, mime: string): ByteSink {
  let buffer = new Uint8Array(16 * 1024 * 1024);
  let length = 0;
  return {
    write(position, data) {
      const end = position + data.byteLength;
      if (end > buffer.byteLength) {
        const grown = new Uint8Array(Math.max(end, buffer.byteLength * 2));
        grown.set(buffer.subarray(0, length));
        buffer = grown;
      }
      buffer.set(data, position);
      length = Math.max(length, end);
    },
    close() { onDone(new Blob([buffer.subarray(0, length)], { type: mime })); buffer = new Uint8Array(0); },
    abort() { buffer = new Uint8Array(0); },
  };
}

/** Remove leftover OPFS export files (after download or cancel). */
export async function clearOpfsExports(except?: string): Promise<void> {
  const dir = await opfsDir();
  const names: string[] = [];
  for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name);
  await Promise.all(names.filter((n) => n !== except).map((n) => dir.removeEntry(n).catch(() => undefined)));
}
