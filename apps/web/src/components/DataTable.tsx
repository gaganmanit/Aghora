import type { ReactNode } from 'react';

export interface Column<T> {
  header: string;
  cell: (row: T) => ReactNode;
  /** Right-align (amounts). */
  numeric?: boolean;
}

/** Plain table that scrolls sideways on narrow screens. */
export function DataTable<T>({
  columns,
  rows,
  rowKey,
  empty = 'Nothing here yet.',
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  empty?: string;
}) {
  if (rows.length === 0) return <p className="rounded-lg border border-dashed border-slate-400 p-6 text-center text-slate-700">{empty}</p>;
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-300">
      <table className="w-full min-w-max text-left text-base">
        <thead className="bg-slate-100 text-sm text-slate-700">
          <tr>
            {columns.map((c) => (
              <th key={c.header} scope="col" className={`px-3 py-2 font-medium ${c.numeric ? 'text-right' : ''}`}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-200 bg-white">
          {rows.map((r) => (
            <tr key={rowKey(r)}>
              {columns.map((c) => (
                <td key={c.header} className={`px-3 py-2 align-middle ${c.numeric ? 'text-right tabular-nums' : ''}`}>
                  {c.cell(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
