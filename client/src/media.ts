import { CSRF_HEADER, type MediaUploadResponse } from '../../shared/api';

const MAX_SIDE = 1600;
const MAX_GIF_BYTES = 2.5 * 1024 * 1024; // matches the server limit

/** URL for an uploaded image ref (`<hex>.<ext>`). */
export function mediaUrl(ref: string): string {
  return `${import.meta.env.BASE_URL}media/${ref}`;
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/**
 * Shrink to ≤1600 px and re-encode as WebP (JPEG where the browser can't
 * encode WebP). Re-encoding also strips EXIF metadata such as GPS location.
 * GIFs are sent untouched so animations survive.
 */
export async function prepareImage(file: File): Promise<Blob> {
  if (file.type === 'image/gif') return file;
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const webp = await toBlob(canvas, 'image/webp', 0.85);
  if (webp && webp.type === 'image/webp') return webp;
  // JPEG has no alpha: paint a white background behind transparent pixels.
  ctx.globalCompositeOperation = 'destination-over';
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const jpeg = await toBlob(canvas, 'image/jpeg', 0.85);
  if (!jpeg) throw new Error('encode failed');
  return jpeg;
}

export async function uploadImage(file: File): Promise<MediaUploadResponse> {
  let blob: Blob;
  try {
    blob = await prepareImage(file);
  } catch {
    return { ok: false, error: 'unsupported_media' };
  }
  return uploadBlob(blob);
}

/** Upload an image already made in the browser (e.g. a covered copy). */
export async function uploadBlob(blob: Blob): Promise<MediaUploadResponse> {
  if (blob.size > MAX_GIF_BYTES) return { ok: false, error: 'too_large' };
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}api/media`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { [CSRF_HEADER]: '1', 'Content-Type': blob.type || 'application/octet-stream' },
      body: blob,
    });
    return (await res.json()) as MediaUploadResponse;
  } catch {
    return { ok: false, error: 'server_error' };
  }
}
