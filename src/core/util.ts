/** Errors carry a localization key (the native app's Chinese source string) plus arguments. */
export class EditError extends Error {
  readonly key: string;
  readonly args: string[];
  constructor(key: string, args: string[] = []) {
    super(args.reduce((text, arg, i) => text.replaceAll(`{${i}}`, arg), key));
    this.key = key;
    this.args = args;
    this.name = 'EditError';
  }
}

export const invalid = (key: string, args: string[] = []): EditError => new EditError(key, args);

/** Swift's `Double.rounded()`: half away from zero. */
export function round(x: number): number {
  return x < 0 ? -Math.round(-x) : Math.round(x);
}

/** Swift Int64 division truncates toward zero. */
export function idiv(a: number, b: number): number {
  return Math.trunc(a / b);
}

export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

export function isFiniteNumber(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x);
}

/** Upper-case UUID, matching Swift's `UUID().uuidString`. */
export function newId(): string {
  return crypto.randomUUID().toUpperCase();
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') {
    return typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b);
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ak = Object.keys(ao).filter((k) => ao[k] !== undefined);
  const bk = Object.keys(bo).filter((k) => bo[k] !== undefined);
  if (ak.length !== bk.length) return false;
  for (const k of ak) if (!deepEqual(ao[k], bo[k])) return false;
  return true;
}

export function clone<T>(value: T): T {
  return structuredClone(value);
}

/** Removes keys whose value is undefined (keeps JSON output identical to Swift's encodeIfPresent). */
export function compact<T extends object>(value: T): T {
  for (const key of Object.keys(value) as (keyof T)[]) if (value[key] === undefined) delete value[key];
  return value;
}
