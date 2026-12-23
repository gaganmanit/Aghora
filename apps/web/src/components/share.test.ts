import { afterEach, describe, expect, it, vi } from 'vitest';
import { clipText, shareFile, waNumber, whatsappHref } from './share';

describe('share helper (Pass 9, 1.1)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (navigator as { canShare?: unknown }).canShare;
    delete (navigator as { share?: unknown }).share;
  });

  it('ten digits get 91', () => {
    expect(waNumber('98260 12345')).toBe('919826012345');
    expect(waNumber('+91 98260-12345')).toBe('919826012345');
    expect(waNumber('12345')).toBeNull();
    expect(waNumber(null)).toBeNull();
    expect(waNumber(undefined)).toBeNull();
  });

  it('no number still opens WhatsApp', () => {
    expect(whatsappHref(null, 'a b')).toBe('https://wa.me/?text=a%20b');
    expect(whatsappHref('9826012345', 'hi')).toBe('https://wa.me/919826012345?text=hi');
  });

  it('long text is cut with a count', () => {
    const lines = Array.from({ length: 60 }, (_, i) => `${String(i + 1).padStart(2, '0')}${'x'.repeat(28)}`);
    const out = clipText(lines.join('\n'));
    expect(out.split('\n').slice(0, -1)).toEqual(lines.slice(0, 31));
    expect(out.endsWith('\n…and 29 more')).toBe(true);
    expect(out.length).toBe(973);
    expect(clipText('short')).toBe('short');
  });

  it('file goes to the share sheet when it can', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { canShare: () => true, share });
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const file = new File(['%PDF'], 'PO-1.pdf', { type: 'application/pdf' });
    await expect(shareFile(file, 'PO 1', '9826012345')).resolves.toBe('shared');
    expect(share).toHaveBeenCalledTimes(1);
    expect(share.mock.calls[0]![0].files.length).toBe(1);
    expect(share.mock.calls[0]![0].text).toBe('PO 1');
    expect(open).not.toHaveBeenCalled();
  });

  it('closing the share sheet opens nothing', async () => {
    const share = vi.fn().mockRejectedValue(new DOMException('closed', 'AbortError'));
    Object.assign(navigator, { canShare: () => true, share });
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const file = new File(['%PDF'], 'PO-1.pdf', { type: 'application/pdf' });
    await expect(shareFile(file, 'PO 1')).resolves.toBe('shared');
    expect(open).not.toHaveBeenCalled();
  });

  it('falls back to download and wa.me', async () => {
    const clicked: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this);
    });
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const file = new File(['%PDF'], 'PO-1.pdf', { type: 'application/pdf' });
    await expect(shareFile(file, 'PO 1 ready', '98260 12345')).resolves.toBe('downloaded');
    expect(clicked).toHaveLength(1);
    expect(clicked[0]!.download).toBe('PO-1.pdf');
    expect(open).toHaveBeenCalledWith('https://wa.me/919826012345?text=PO%201%20ready', '_blank', 'noopener');
  });
});
