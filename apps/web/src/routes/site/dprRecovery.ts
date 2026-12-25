import { qtyToMilli, type DprCreate } from '@aghora/shared';
import type { DprDetail } from './types';
export type DprBody = Omit<DprCreate, 'projectId' | 'reportDate'>;
export function reportBody(d: DprDetail): DprBody {
  return { weather: d.weather, weatherNote: d.weatherNote, machinery: d.machinery, notes: d.notes,
    manpower: d.manpower.filter(m => m.source === 'contractor').map(m => ({ contractorId: m.contractorId!, trade: m.trade, headcount: m.headcount, note: m.note ?? null })),
    work: d.work.map(w => ({ activity: w.activity, location: w.location, qty: w.qty, uom: w.uom, pctComplete: w.pctComplete, woItemId: w.woItemId, contractorId: w.contractorId, normId: w.normId, ...((w as { jobLineId?: string | null }).jobLineId ? { jobLineId: (w as { jobLineId?: string | null }).jobLineId } : {}) })),
    materials: d.materials.map(m => ({ itemId: m.itemId, qty: m.qty, contractorId: m.contractorId, ...(m.workOrderId ? { workOrderId: m.workOrderId } : {}), note: m.note ?? null })),
    hindrances: d.hindrances.map(h => ({ id: h.id, category: h.category, description: h.description, hoursLost: h.hoursLost == null ? null : Number(h.hoursLost) })),
  };
}
const qty = (value: string | null | undefined) => value == null || value === '' ? null : qtyToMilli(value).toString();
// Child IDs are write references and may change after a confirmed save; compare semantic content here.
function normalized(b: DprBody) {
  return { weather: b.weather, weatherNote: b.weatherNote ?? null, machinery: b.machinery ?? null, notes: b.notes ?? null,
    manpower: b.manpower.map(m => ({ contractorId: m.contractorId, trade: m.trade, headcount: m.headcount, note: m.note ?? null })),
    work: b.work.map(w => ({ activity: w.activity, location: w.location ?? null, qty: qty(w.qty), uom: w.uom ?? null, pctComplete: w.pctComplete ?? null, woItemId: w.woItemId ?? null, contractorId: w.contractorId ?? null, normId: w.normId ?? null })),
    materials: b.materials.map(m => ({ itemId: m.itemId, qty: qty(m.qty), contractorId: m.contractorId ?? null, note: m.note ?? null })),
    hindrances: b.hindrances.map(h => ({ category: h.category, description: h.description, hoursLost: h.hoursLost ?? null })),
  };
}
export function sameReport(saved: DprDetail, expected: DprBody): boolean {
  try { return JSON.stringify(normalized(reportBody(saved))) === JSON.stringify(normalized(expected)); }
  catch { return false; }
}
async function bytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') return new Uint8Array(await blob.arrayBuffer());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('Photo could not be read.'));
    reader.onload = () => reader.result instanceof ArrayBuffer ? resolve(new Uint8Array(reader.result)) : reject(new Error('Photo could not be read.'));
    reader.readAsArrayBuffer(blob);
  });
}
export async function identicalPhoto(local: File, remote: Blob): Promise<boolean> {
  if (local.size !== remote.size) return false;
  const [a, b] = await Promise.all([bytes(local), bytes(remote)]);
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/** Resolution fields cannot be written by the form; changes still require review before rebasing. */
export function resolutionState(report: Pick<DprDetail, 'hindrances'>) {
  return report.hindrances.map(h => ({ category: h.category, description: h.description, status: h.status, resolvedAt: h.resolvedAt ?? null, resolutionNote: h.resolutionNote ?? null }));
}
export function initialResolutions(input: DprBody) {
  return input.hindrances.map(h => ({ category: h.category, description: h.description, status: 'open' as const, resolvedAt: null, resolutionNote: null }));
}
