import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shrinkPhoto } from './shrinkPhoto';

const KB = 1024;
const photo = (name: string, bytes: number, type = 'image/jpeg') => new File([new Uint8Array(bytes)], name, { type });

/** Stubs decoding (the bitmap has the given size) and the canvas (records what it drew, returns `outBytes`). */
function stubImage(width: number, height: number, outBytes = 200 * KB) {
  const drawn: { width: number; height: number }[] = [];
  const bitmap = { width, height, close: vi.fn() };
  vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => ({ drawImage: vi.fn() }) as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb, type, quality) {
    drawn.push({ width: this.width, height: this.height });
    expect(type).toBe('image/jpeg');
    expect(quality).toBe(0.8);
    cb(new Blob([new Uint8Array(outBytes)], { type: 'image/jpeg' }));
  });
  return { drawn, bitmap };
}

beforeEach(() => vi.restoreAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe('shrinkPhoto', () => {
  it('4000x3000 photo becomes 1600x1200 jpeg', async () => {
    const { drawn, bitmap } = stubImage(4000, 3000);
    const file = photo('IMG_1.HEIC.png', 3000 * KB, 'image/png');
    const named = await shrinkPhoto(photo('IMG_1.png', 3000 * KB, 'image/png'));
    expect(drawn).toEqual([{ width: 1600, height: 1200 }]);
    expect(named.type).toBe('image/jpeg');
    expect(named.name).toBe('IMG_1.jpg');
    expect(createImageBitmap).toHaveBeenCalledWith(expect.any(File), { imageOrientation: 'from-image' });
    expect(bitmap.close).toHaveBeenCalled();
    expect((await shrinkPhoto(file)).name).toBe('IMG_1.HEIC.jpg');
  });

  it('a tall photo is scaled by its long edge', async () => {
    const { drawn } = stubImage(3000, 4000);
    await shrinkPhoto(photo('tall.jpg', 2000 * KB));
    expect(drawn).toEqual([{ width: 1200, height: 1600 }]);
  });

  it('small photo is kept', async () => {
    const { drawn } = stubImage(1200, 900);
    const file = photo('small.jpg', 300 * KB);
    expect(await shrinkPhoto(file)).toBe(file);
    expect(drawn).toEqual([]);
  });

  it('a heavy photo of small size is still re-saved', async () => {
    const { drawn } = stubImage(1200, 900, 150 * KB);
    const result = await shrinkPhoto(photo('heavy.webp', 900 * KB, 'image/webp'));
    expect(drawn).toEqual([{ width: 1200, height: 900 }]);
    expect(result.name).toBe('heavy.jpg');
  });

  it('pdf is kept', async () => {
    stubImage(4000, 3000);
    const file = photo('bill.pdf', 3000 * KB, 'application/pdf');
    expect(await shrinkPhoto(file)).toBe(file);
    expect(createImageBitmap).not.toHaveBeenCalled();
  });

  it('decode failure returns the original', async () => {
    stubImage(4000, 3000);
    vi.mocked(createImageBitmap).mockRejectedValueOnce(new Error('cannot decode'));
    const file = photo('broken.jpg', 3000 * KB);
    expect(await shrinkPhoto(file)).toBe(file);
  });

  it('larger result returns the original', async () => {
    stubImage(4000, 3000, 900 * KB);
    const file = photo('already-small.jpg', 800 * KB);
    expect(await shrinkPhoto(file)).toBe(file);
  });

  it('honours a smaller long edge', async () => {
    const { drawn } = stubImage(4000, 3000);
    await shrinkPhoto(photo('IMG_2.jpg', 3000 * KB), { maxEdge: 800 });
    expect(drawn).toEqual([{ width: 800, height: 600 }]);
  });
});
