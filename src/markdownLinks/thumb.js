/* global createImageBitmap, atob */
// thumb.js
// Prepares a link card thumbnail the way bsky.app does: scale to fit 2000x2000, re-encode as
// JPEG, and binary-search the largest quality that keeps the file under the size limit.

export const THUMB_LIMITS = { maxDimension: 2000, maxSize: 1000000 };

export function fitWithin({ width, height }, maxDimension) {
  if (width <= maxDimension && height <= maxDimension) return { width, height };
  const scale = Math.min(maxDimension / width, maxDimension / height);
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

export function dataUriSize(dataUri) {
  return Math.round((3 * dataUri.length) / 4);
}

// bsky.app's search: integer quality 1-100, keeping the largest encoding under maxSize.
export async function searchQuality(encode, maxSize) {
  let lo = 0;
  let hi = 101;
  let best = null;
  while (hi - lo > 1) {
    const q = Math.round((hi + lo) / 2);
    const dataUri = await encode(q / 100);
    if (dataUriSize(dataUri) < maxSize) {
      best = dataUri;
      lo = q;
    } else {
      hi = q;
    }
  }
  return best;
}

// DOM only; returns null on any failure.
export async function prepareThumb(blob, limits = THUMB_LIMITS) {
  try {
    const bitmap = await createImageBitmap(blob);
    const { width, height } = fitWithin(bitmap, limits.maxDimension);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close?.();
    const dataUri = await searchQuality(
      async (quality) => canvas.toDataURL('image/jpeg', quality),
      limits.maxSize
    );
    return dataUri ? { dataUri, mime: 'image/jpeg' } : null;
  } catch {
    return null;
  }
}

export function dataUriToBytes(dataUri) {
  const binary = atob(dataUri.slice(dataUri.indexOf(',') + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
