const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);
const ALLOWED_EXT_RE = /\.(png|jpe?g|webp)$/i;

export async function processIconTo64Png(
  file: File,
): Promise<{ blob: Blob; previewDataUrl: string }> {
  if (!file) {
    throw new Error('กรุณาเลือกไฟล์รูปภาพ');
  }
  const hasValidType = file.type
    ? ALLOWED_IMAGE_MIME.has(file.type.toLowerCase())
    : ALLOWED_EXT_RE.test(file.name);

  if (!hasValidType && !ALLOWED_EXT_RE.test(file.name)) {
    throw new Error('ไฟล์รูปไม่ถูกต้อง กรุณาเลือกไฟล์ PNG, JPG หรือ WebP');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () =>
        reject(new Error('ไฟล์รูปไม่ถูกต้อง กรุณาเลือกไฟล์ PNG, JPG หรือ WebP'));
      image.src = objectUrl;
    });

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) {
      throw new Error('ไม่สามารถอ่านขนาดรูปภาพได้');
    }

    const cropSize = Math.min(width, height);
    const sx = Math.floor((width - cropSize) / 2);
    const sy = Math.floor((height - cropSize) / 2);

    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('เบราว์เซอร์ไม่รองรับการแปลงรูปด้วย Canvas');
    }

    ctx.clearRect(0, 0, 64, 64);
    ctx.imageSmoothingEnabled = cropSize !== 64;
    ctx.drawImage(img, sx, sy, cropSize, cropSize, 0, 0, 64, 64);

    const previewDataUrl = canvas.toDataURL('image/png');
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (!result) {
            reject(new Error('ไม่สามารถสร้างไฟล์ PNG 64x64 ได้'));
            return;
          }
          resolve(result);
        },
        'image/png',
        1,
      );
    });

    return { blob, previewDataUrl };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
