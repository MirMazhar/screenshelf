const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_RAW_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_DIMENSION = 1280;
const PRIMARY_QUALITY = 0.82;
const FALLBACK_QUALITY = 0.68;
const MAX_DATA_URL_CHARS = 1_900_000;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read that image. Try a JPG, PNG, or WebP screenshot.'));
    img.src = src;
  });
}

export async function compressScreenshotToDataUrl(
  file: File,
  maxDimension = DEFAULT_MAX_DIMENSION
): Promise<string> {
  if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
    throw new Error('Choose a JPG, PNG, or WebP image.');
  }

  if (file.size <= 0) {
    throw new Error('This image file appears to be empty.');
  }

  if (file.size > MAX_RAW_BYTES) {
    throw new Error('This screenshot is too large (max 10 MB).');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImage(objectUrl);
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;

    if (!width || !height) {
      throw new Error('Could not determine image dimensions.');
    }

    const scale = Math.min(1, maxDimension / Math.max(width, height));
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not process this image in your browser.');
    }

    // Fill with white so transparent PNG screenshots never turn black when encoded as JPEG.
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

    let dataUrl = canvas.toDataURL('image/jpeg', PRIMARY_QUALITY);
    if (dataUrl.length > MAX_DATA_URL_CHARS) {
      dataUrl = canvas.toDataURL('image/jpeg', FALLBACK_QUALITY);
    }

    if (dataUrl.length > MAX_DATA_URL_CHARS) {
      throw new Error('Compressed screenshot is still too large. Try cropping closer to the movie list.');
    }

    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
