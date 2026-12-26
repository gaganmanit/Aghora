/**
 * Pass 9, 1.1: the one place that builds WhatsApp links and shares files. Messages leave the app
 * only through a wa.me link or the phone's share sheet (owner ruling 1); nothing is sent by itself.
 * Later groups reuse this interface as it stands.
 */

/** An Indian mobile as wa.me wants it ("91" and ten digits), or null. */
export function waNumber(phone: string | null | undefined): string | null {
  const d = (phone ?? '').replace(/\D/g, '');
  if (d.length === 10) return `91${d}`;
  if (d.length === 12 && d.startsWith('91')) return d;
  if (d.length === 11 && d.startsWith('0')) return `91${d.slice(1)}`;
  return null;
}

/** https://wa.me/{n}?text=… ; without a number WhatsApp asks who to send it to. */
export function whatsappHref(phone: string | null | undefined, text: string): string {
  return `https://wa.me/${waNumber(phone) ?? ''}?text=${encodeURIComponent(text)}`;
}

/**
 * Keeps a WhatsApp text within `max` characters: it is cut at a line end and ends with
 * "…and N more", N being the lines left out.
 */
export function clipText(text: string, max = 1000): string {
  if (text.length <= max) return text;
  const lines = text.split('\n');
  for (let keep = lines.length - 1; keep >= 0; keep--) {
    const tail = `…and ${lines.length - keep} more`;
    const head = lines.slice(0, keep).join('\n');
    const out = keep === 0 ? tail : `${head}\n${tail}`;
    if (out.length <= max) return out;
  }
  return text.slice(0, max);
}

function isAbort(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: string }).name === 'AbortError';
}

/**
 * Shares a file (a PDF, a photo) with its text. On a phone that can share files, the share sheet
 * opens ('shared'; closing it counts as shared and opens nothing else). Otherwise the file is
 * downloaded and WhatsApp opens with the text, for the person to attach it ('downloaded').
 */
export async function shareFile(file: File, text: string, phone?: string | null): Promise<'shared' | 'downloaded'> {
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (typeof nav.canShare === 'function' && typeof nav.share === 'function' && nav.canShare({ files: [file] })) {
    try {
      await nav.share({ files: [file], text });
    } catch (err) {
      if (!isAbort(err)) throw err;
    }
    return 'shared';
  }
  const url = URL.createObjectURL(file);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
  window.open(whatsappHref(phone, text), '_blank', 'noopener');
  return 'downloaded';
}
