import { useMe } from '../auth';
import { ACTION_LABEL, formatIstDateTime, type HistoryStep } from '../workflow';
import { StatusBadge } from './StatusBadge';

/** Who took a step: "You", or the actor's name and role (the API names actors for office roles only). */
function actorLabel(h: HistoryStep, myId: string | undefined): string | null {
  if (h.actorId === myId) return 'You';
  if (!h.actorName) return null;
  return h.actorRole ? `${h.actorName} (${h.actorRole})` : h.actorName;
}

/** A document's approval history, oldest first. */
export function DocHistory({ history }: { history: HistoryStep[] }) {
  const me = useMe().data;
  return (
    <section aria-labelledby="history-h" className="space-y-2 print:hidden">
      <h2 id="history-h" className="text-lg font-bold">Approval history</h2>
      {history.length === 0 ? (
        <p className="text-slate-700">Not submitted yet.</p>
      ) : (
        <ol className="space-y-2">
          {history.map((h, i) => {
            const who = actorLabel(h, me?.id);
            return (
              <li key={i} className="rounded-lg border border-slate-300 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{ACTION_LABEL[h.action]}</span>
                  <StatusBadge status={h.toStatus} />
                  <span className="text-sm text-slate-700">
                    {formatIstDateTime(h.at)}
                    {who ? ` · ${who}` : ''}
                  </span>
                </div>
                {h.comment && <p className="mt-1 whitespace-pre-wrap">{h.comment}</p>}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
