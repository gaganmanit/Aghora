import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PhotoPicker } from './PhotoPicker';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Decoding gives a 4000x3000 bitmap once `release` is called; the canvas writes its own size into the blob. */
function stubCamera() {
  let release!: () => void;
  const decoded = new Promise<void>((r) => (release = r));
  vi.stubGlobal('createImageBitmap', vi.fn(async () => {
    await decoded;
    return { width: 4000, height: 3000, close: () => {} };
  }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ drawImage: () => {} }) as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb) {
    cb(new Blob([`${this.width}x${this.height}`], { type: 'image/jpeg' }));
  });
  return { release };
}

describe('PhotoPicker', () => {
  it('uploads the shrunk photo', async () => {
    const { release } = stubCamera();
    const upload = vi.fn();
    render(<PhotoPicker photos={[]} onChange={upload} />);
    const big = new File([new Uint8Array(3 * 1024 * 1024)], 'IMG_1.jpg', { type: 'image/jpeg' });
    await userEvent.upload(screen.getByLabelText(/take a photo/i), big);
    expect(await screen.findByText('Preparing photo…')).toBeTruthy();
    expect(upload).not.toHaveBeenCalled();
    release();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    const sent = (upload.mock.calls[0]![0] as File[])[0]!;
    expect(sent.name).toBe('IMG_1.jpg');
    expect(sent.type).toBe('image/jpeg');
    expect(await sent.text()).toBe('1600x1200');
    await waitFor(() => expect(screen.queryByText('Preparing photo…')).toBeNull());
  });
});
