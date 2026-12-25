import { Link, useRouterState } from '@tanstack/react-router';
import { ArrowRight, CircleHelp } from 'lucide-react';
import { useId, useState } from 'react';
import { useMe } from '../auth';
import { helpFor, mayOpen } from '../help';

/**
 * Pass 11, 4.12 (research AN3): one line on every screen, "What is this?", that opens to the
 * screen's help and its next step. The words live in help.ts.
 */
export function PageHelp() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const me = useMe().data;
  const [open, setOpen] = useState(false);
  const id = useId();
  const help = helpFor(pathname);
  if (!help || !me) return null;
  const next = help.next && mayOpen(me.role, help.next) ? help.next : null;
  return (
    <div className="mb-3 print:hidden">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex min-h-8 items-center gap-1.5 rounded-md text-label font-medium text-slate-500 hover:text-slate-800"
      >
        <CircleHelp className="size-3.5" aria-hidden="true" />
        What is this?
      </button>
      {open && (
        <div id={id} className="mt-1 max-w-2xl rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-700">
          <p>{help.what}</p>
          {(help.before || help.after) && (
            <p className="mt-1 text-slate-600">
              {[help.before, help.after].filter(Boolean).join(' ')}
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
            {next && (
              <Link to={next.to as never} className="inline-flex items-center gap-1 font-medium text-blue-700 hover:underline">
                Next step: {next.label}
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </Link>
            )}
            <Link to={'/help/words' as never} className="font-medium text-blue-700 hover:underline">
              Word list
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
