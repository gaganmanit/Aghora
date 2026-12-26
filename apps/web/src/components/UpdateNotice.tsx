import { X } from 'lucide-react';
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';

// A worker may start waiting before login, and both registration callbacks can fire.
let waiting = false;
const subscribers = new Set<() => void>();

function setWaiting(value: boolean) {
  if (waiting === value) return;
  waiting = value;
  subscribers.forEach((notify) => notify());
}

export const announceUpdate = () => setWaiting(true);
const subscribe = (notify: () => void) => {
  subscribers.add(notify);
  return () => {
    subscribers.delete(notify);
  };
};

/** Keep update instructions inside the app header, clear of the bottom form actions. */
export function UpdateNotice() {
  const show = useSyncExternalStore(subscribe, () => waiting);
  const notice = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = notice.current;
    if (!show || !el) return;
    // Existing sticky headings and scroll targets already allow for the navigation bar.
    const style = document.documentElement.style;
    const measure = () => style.setProperty('--erp-update-height', el.offsetHeight + 'px');
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    measure();
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      style.removeProperty('--erp-update-height');
    };
  }, [show]);
  if (!show) return null;
  return (
    <div
      ref={notice}
      role="status"
      className="flex items-center justify-between gap-3 border-b border-blue-200 bg-blue-50 px-4 text-sm leading-5 text-blue-900 md:px-6 print:hidden"
    >
      <p className="py-2">
        <strong>Update ready</strong>
        {' · '}Save your work. Close all ERP tabs and windows, wait a few seconds, then reopen the app.
      </p>
      <button
        type="button"
        aria-label="Dismiss update notice"
        className="flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-blue-100 focus-visible:outline-2"
        onClick={() => setWaiting(false)}
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}
