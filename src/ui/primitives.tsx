// Small shared controls. Every icon-only button has a tooltip and an accessible label.
import * as Dialog from '@radix-ui/react-dialog';
import * as Tooltip from '@radix-ui/react-tooltip';
import { X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import type { RGBA } from '../core/types';

export function Tip({ label, children, side = 'bottom' }: { label: ReactNode; children: ReactNode; side?: 'top' | 'bottom' | 'left' | 'right' }) {
  return (
    <Tooltip.Root delayDuration={350}>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal><Tooltip.Content side={side} sideOffset={6} className="tooltip">{label}</Tooltip.Content></Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function IconButton({ label, shortcut, onClick, children, disabled, active, className = '', testId }: {
  label: string; shortcut?: string; onClick?: () => void; children: ReactNode; disabled?: boolean; active?: boolean; className?: string; testId?: string;
}) {
  return (
    <Tip label={<span className="flex items-center gap-2">{label}{shortcut && <span className="kbd">{shortcut}</span>}</span>}>
      <button type="button" aria-label={label} data-testid={testId} disabled={disabled} onClick={onClick} aria-pressed={active}
        className={`inline-flex h-8 min-w-8 items-center justify-center rounded-md px-1.5 hover:bg-panel2 disabled:opacity-40 disabled:hover:bg-transparent ${active ? 'text-accent' : 'text-ink'} ${className}`}>
        {children}
      </button>
    </Tip>
  );
}

export function Row({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="grid grid-cols-[92px_1fr] items-center gap-2 py-0.5" title={hint}>
      <span className="truncate text-muted">{label}</span>
      <div className="flex min-w-0 items-center gap-2">{children}</div>
    </label>
  );
}

/** Slider + numeric field; optionally live-previews while dragging and commits on release (one undo step per drag). */
export function SliderField({ value, min, max, step = 0.01, onChange, onPreview, format = (v) => v.toFixed(2), testId }: {
  value: number; min: number; max: number; step?: number; onChange: (v: number) => void; onPreview?: (v: number) => void; format?: (v: number) => string; testId?: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = (v: number) => {
    const c = Math.min(max, Math.max(min, v));
    if (c !== value) onChange(c);
    else onPreview?.(value);
  };
  return (
    <>
      <input type="range" min={min} max={max} step={step} value={draft} data-testid={testId}
        onChange={(e) => { const v = Number(e.target.value); setDraft(v); onPreview?.(v); }}
        onPointerUp={(e) => commit(Number(e.currentTarget.value))}
        onKeyUp={(e) => commit(Number(e.currentTarget.value))}
        onBlur={(e) => commit(Number(e.currentTarget.value))} />
      <span className="w-12 shrink-0 text-right tabular-nums text-muted">{format(draft)}</span>
    </>
  );
}

export function NumberField({ value, onChange, step = 1, min, max, suffix, testId, width = 'w-20' }: {
  value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number; suffix?: string; testId?: string; width?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const v = Number(text.replace(',', '.'));
    if (!Number.isFinite(v)) { setText(String(value)); return; }
    const c = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v));
    if (c !== value) onChange(c); else setText(String(value));
  };
  return (
    <span className="flex items-center gap-1">
      <input className={`field ${width} tabular-nums`} type="number" step={step} min={min} max={max} value={text} data-testid={testId}
        onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); }} />
      {suffix && <span className="text-muted">{suffix}</span>}
    </span>
  );
}

const hex2 = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0');
export const rgbaToHex = (c: RGBA) => `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;
export function hexToRgba(hex: string, a: number): RGBA {
  const n = parseInt(hex.slice(1), 16);
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255, a };
}

export function ColorField({ value, onChange, alpha = true, testId }: { value: RGBA; onChange: (c: RGBA) => void; alpha?: boolean; testId?: string }) {
  return (
    <span className="flex flex-1 items-center gap-2">
      <input type="color" className="h-6 w-8 cursor-pointer rounded border border-grid bg-transparent" value={rgbaToHex(value)} data-testid={testId}
        onChange={(e) => onChange(hexToRgba(e.target.value, value.a))} />
      {alpha && <input type="range" min={0} max={1} step={0.01} value={value.a} aria-label="alpha" onChange={(e) => onChange({ ...value, a: Number(e.target.value) })} />}
    </span>
  );
}

export function Select<T extends string>({ value, options, onChange, testId, className = '' }: {
  value: T; options: { value: T; label: string; disabled?: boolean }[]; onChange: (v: T) => void; testId?: string; className?: string;
}) {
  return (
    <select className={`field min-w-0 flex-1 ${className}`} value={value} data-testid={testId} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
    </select>
  );
}

export function Toggle({ checked, onChange, label, testId }: { checked: boolean; onChange: (v: boolean) => void; label: string; testId?: string }) {
  return (
    <label className="flex cursor-pointer items-center gap-2">
      <input type="checkbox" className="accent-accent" checked={checked} data-testid={testId} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export function Section({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="border-b border-grid px-3 py-3">
      <div className="mb-2 flex items-center justify-between"><h3 className="section-title">{title}</h3>{actions}</div>
      <div className="flex flex-col gap-1">{children}</div>
    </section>
  );
}

export function Modal({ open, onClose, title, children, width = 'w-[560px]', footer, testId }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; width?: string; footer?: ReactNode; testId?: string;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content data-testid={testId} className={`fixed left-1/2 top-1/2 z-50 flex max-h-[88vh] ${width} max-w-[96vw] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-grid bg-panel shadow-2xl`}>
          <div className="flex items-center justify-between border-b border-grid px-4 py-3">
            <Dialog.Title className="text-[15px] font-semibold">{title}</Dialog.Title>
            <Dialog.Close asChild><button className="rounded p-1 hover:bg-panel2" aria-label="Close"><X size={16} /></button></Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">{title}</Dialog.Description>
          <div className="min-h-0 flex-1 overflow-auto px-4 py-3">{children}</div>
          {footer && <div className="flex items-center justify-end gap-2 border-t border-grid px-4 py-3">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Save text or a blob as a download (no network: object URLs are local). */
export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
