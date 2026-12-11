const COLOURS: Record<string, string> = {
  draft: 'bg-slate-200 text-slate-800',
  submitted: 'bg-amber-100 text-amber-900',
  verified: 'bg-blue-100 text-blue-900',
  posted: 'bg-green-100 text-green-900',
  cancelled: 'bg-red-100 text-red-900',
  active: 'bg-green-100 text-green-900',
  closed: 'bg-slate-200 text-slate-800',
  inactive: 'bg-slate-200 text-slate-800',
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`inline-block rounded-full px-2.5 py-0.5 text-sm font-medium capitalize ${COLOURS[status] ?? COLOURS.draft}`}>
      {status}
    </span>
  );
}
