// SMaLL-100's download manager: the shared self-hosted model manager bound to the SMaLL-100 release.
import { ModelManager, managerFor, type ModelInstallState, type ModelStatus, type StorageDeps } from '../models/manager';
import { SMALL100 } from '../models/registry';

export { StorageError, verifyReconstructed, type StorageDeps } from '../models/manager';
export type Small100Status = ModelStatus;
export type Small100State = ModelInstallState;
export const RUNTIME_FILES = SMALL100.runtimeFiles;

export class Small100Manager extends ModelManager {
  constructor(base?: string, fetcher?: typeof fetch, deps?: StorageDeps) { super(SMALL100, base, fetcher, deps); }
}

/** The app-wide SMaLL-100 manager (shared with the recommended-bundle download). */
export const small100Manager = (): ModelManager => managerFor(SMALL100);
