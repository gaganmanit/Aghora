const PROCESSED = new Set(['image/jpeg', 'image/png', 'image/webp']);
/** A photo this light and this small is uploaded as it is. */
const KEEP_BYTES = 400 * 1024;

/**
 * A phone photo made smaller before upload: the long edge at most `maxEdge` px, saved as a JPEG
 * named after the original. Other files, photos already small enough, photos the browser cannot
 * read, and photos that would come out bigger are returned unchanged.
 */
export async function shrinkPhoto(file: File, opts: { maxEdge?: number; quality?: number } = {}): Promise<File> {
  const { maxEdge = 1600, quality = 0.8 } = opts;
  if (!PROCESSED.has(file.type)) return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return file;
  }
  try {
    const longEdge = Math.max(bitmap.width, bitmap.height);
    if (file.size <= KEEP_BYTES && longEdge <= maxEdge) return file;
    const scale = Math.min(1, maxEdge / longEdge);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], `${file.name.replace(/\.[^.]*$/, '')}.jpg`, { type: 'image/jpeg', lastModified: file.lastModified });
  } finally {
    bitmap.close();
  }
}
