/** Stands in for screens that later tasks build. */
export function PlaceholderPage({ title }: { title: string }) {
  return (
    <div>
      <h1 className="text-2xl font-bold">{title}</h1>
      <p className="mt-2 text-slate-700">This screen is coming soon.</p>
    </div>
  );
}
