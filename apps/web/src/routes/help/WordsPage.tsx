import { PageHeader } from '../../components/ui';
import { WORDS } from '../../help';

/** Pass 11, 4.12 (research AN3): the words the screens use, in plain English. */
export function WordsPage() {
  const words = [...WORDS].sort((a, b) => a.word.localeCompare(b.word));
  return (
    <div className="max-w-3xl">
      <PageHeader title="Word list" description="The words the screens use, in plain English. Tax words: CA to confirm what applies." />
      <dl className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white shadow-card">
        {words.map((w) => (
          <div key={w.word} className="px-4 py-3">
            <dt className="text-sm font-semibold text-slate-900">{w.word}</dt>
            <dd className="mt-0.5 text-sm text-slate-700">{w.meaning}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
