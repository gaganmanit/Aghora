import { formatINR } from '@aghora/shared';
import { useEffect, useState } from 'react';

/**
 * Pass 13, 2.3 (research B1): the UPI QR code of a demand, for the unpaid amount. The `qrcode`
 * module is loaded with import() only when a QR code is shown, so nothing on the first screen
 * carries it. A QR code does not prove payment: the office still records the receipt.
 */
export async function qrDataUrl(uri: string, width = 240): Promise<string> {
  const { default: QRCode } = await import('qrcode');
  return QRCode.toDataURL(uri, { margin: 1, width, errorCorrectionLevel: 'M' });
}

/** A PNG file of the QR code, to share with the demand's text. */
export async function qrPngFile(uri: string, name: string): Promise<File> {
  const url = await qrDataUrl(uri, 480);
  const bytes = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0));
  return new File([bytes], name, { type: 'image/png' });
}

const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, '');

export function UpiQr({ uri, amountPaise, size = 160, className }: { uri: string; amountPaise: number; size?: number; className?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setSrc(null);
    qrDataUrl(uri, size * 2).then(
      (u) => live && setSrc(u),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [uri, size]);
  const caption = `Scan to pay ${rupees(amountPaise)} by UPI`;
  return (
    <figure className={className} aria-label="UPI QR code">
      {src ? (
        <img src={src} width={size} height={size} alt={`UPI QR code for ${rupees(amountPaise)}`} className="rounded border border-slate-200 bg-white" />
      ) : (
        <div style={{ width: size, height: size }} className="grid place-items-center rounded border border-dashed border-slate-300 text-label text-slate-500">
          {failed ? 'QR code could not be drawn' : 'Drawing QR code…'}
        </div>
      )}
      <figcaption className="mt-1 text-label font-medium text-slate-700">{caption}</figcaption>
    </figure>
  );
}
