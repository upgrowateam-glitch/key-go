/** Opens the browser's file dialog and resolves with the chosen file, or null when the dialog is dismissed. */
export function pickFile(accept: string, capture?: 'environment' | 'user'): Promise<File | null> {
  return new Promise((resolve) => {
    if (typeof document === 'undefined') {
      resolve(null);
      return;
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    // On phones this opens the camera straight away (the back camera)
    if (capture) input.setAttribute('capture', capture);
    input.style.display = 'none';
    let settled = false;
    const finish = (file: File | null) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(file);
    };
    input.addEventListener('change', () => finish(input.files?.[0] ?? null));
    input.addEventListener('cancel', () => finish(null));
    document.body.appendChild(input);
    input.click();
  });
}

export const DOCUMENT_ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp';
export const DOCUMENT_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
export const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;

/** Returns a user-facing reason the file cannot be stored, or null when it is acceptable. */
export function documentFileProblem(file: File): string | null {
  if (!DOCUMENT_TYPES.includes(file.type)) return 'Only PDF, JPG, PNG or WebP files are accepted';
  if (file.size > DOCUMENT_MAX_BYTES) return 'The file is larger than 10 MB';
  return null;
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Any photo the browser can open; we convert/resize it to a crisp JPEG before upload. */
export const PHOTO_ACCEPT = 'image/*';
/** Photos straight off a phone can be large; resized cleanly before upload. */
export const PHOTO_MAX_INPUT_BYTES = 40 * 1024 * 1024;

/** Resizes a camera/gallery photo to max 1600px JPEG so vehicle inspection photos upload fast. */
export function compressPhotoFile(file: File, maxDim = 1600, quality = 0.84): Promise<File> {
  if (typeof document === 'undefined' || !file.type.startsWith('image/')) return Promise.resolve(file);
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new window.Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(file);
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            resolve(file);
            return;
          }
          const name = file.name.replace(/\.[^.]+$/, '') || 'photo';
          resolve(new File([blob], `${name}.jpg`, { type: 'image/jpeg' }));
        },
        'image/jpeg',
        quality,
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };
    img.src = url;
  });
}
