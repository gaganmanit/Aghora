import { CircleCheck, CircleX, Info, X } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { cn } from './cn';

type ToastKind = 'success' | 'error' | 'info';
interface ToastItem {
  id: number;
  kind: ToastKind;
  title: string;
  description?: string;
}

let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function dismiss(id: number) {
  items = items.filter((t) => t.id !== id);
  emit();
}

function push(kind: ToastKind, title: string, description?: string, ms = kind === 'error' ? 7000 : 4000) {
  const id = nextId++;
  items = [...items.slice(-3), { id, kind, title, description }];
  emit();
  setTimeout(() => dismiss(id), ms);
  return id;
}

/** Fire-and-forget notices for action results: `toast.success('Voucher approved')`. */
export const toast = {
  success: (title: string, description?: string) => push('success', title, description),
  error: (title: string, description?: string) => push('error', title, description),
  info: (title: string, description?: string) => push('info', title, description),
  dismiss,
};

const ICONS = {
  success: <CircleCheck className="size-5 text-emerald-500" aria-hidden="true" />,
  error: <CircleX className="size-5 text-red-500" aria-hidden="true" />,
  info: <Info className="size-5 text-blue-500" aria-hidden="true" />,
};

/** Where toasts appear (bottom-right; above the tab bar on phones). Render once, in the layout. */
export function Toaster() {
  const list = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => items,
    () => items,
  );
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-[60] flex flex-col items-center gap-2 px-4 md:inset-x-auto md:right-6 md:bottom-6 md:items-end print:hidden"
    >
      {list.map((t) => (
        <div
          key={t.id}
          role={t.kind === 'error' ? 'alert' : 'status'}
          className={cn(
            'pointer-events-auto flex w-full max-w-sm animate-slide-in-up items-start gap-3 rounded-xl bg-white p-3.5 pr-2.5 shadow-pop ring-1 ring-slate-900/10',
          )}
        >
          {ICONS[t.kind]}
          <div className="min-w-0 flex-1 pt-px">
            <p className="text-sm font-medium text-slate-900">{t.title}</p>
            {t.description && <p className="mt-0.5 text-sm text-slate-500">{t.description}</p>}
          </div>
          <button
            type="button"
            aria-label="Dismiss"
            className="-m-1 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            onClick={() => dismiss(t.id)}
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
