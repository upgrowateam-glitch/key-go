import QRCode from 'qrcode';

const GREEN = '#0C3B2E';
const YELLOW = '#FFBA00';

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * A KeyGo-branded card with the QR code of a booking form link (to send on WhatsApp or print): logo, "Scan to book
 * your KeyGo car", the customer's name and how long the link works. Returns a PNG.
 */
export async function qrCardPng(url: string, name: string | undefined, until: string): Promise<Blob> {
  const W = 900;
  const H = 1180;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const font = (weight: number, size: number) => `${weight} ${size}px "Segoe UI", Roboto, Arial, sans-serif`;

  // green header with the logo
  const grad = ctx.createLinearGradient(0, 0, W, 340);
  grad.addColorStop(0, '#16533F');
  grad.addColorStop(1, GREEN);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(255,186,0,0.10)';
  ctx.beginPath();
  ctx.arc(W - 40, 60, 230, 0, Math.PI * 2);
  ctx.fill();
  try {
    const icon = await loadImage('/images/keygo-icon.png');
    ctx.save();
    roundRect(ctx, 70, 64, 104, 104, 26);
    ctx.clip();
    ctx.drawImage(icon, 70, 64, 104, 104);
    ctx.restore();
  } catch {
    // the card still works without the logo picture
  }
  ctx.textBaseline = 'middle';
  ctx.font = font(800, 62);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText('Key', 198, 118);
  ctx.fillStyle = YELLOW;
  ctx.fillText('Go', 198 + ctx.measureText('Key').width, 118);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = font(800, 50);
  ctx.fillText('Scan to book your car', W / 2, 250);
  ctx.font = font(500, 28);
  ctx.fillStyle = '#D7E6DF';
  ctx.fillText(name ? `Booking form for ${name}` : 'Your KeyGo booking form', W / 2, 305);

  // white card with the QR code
  ctx.fillStyle = '#FFFFFF';
  roundRect(ctx, 110, 360, W - 220, W - 220, 36);
  ctx.fill();
  const qr = await loadImage(await QRCode.toDataURL(url, { margin: 0, width: 560, errorCorrectionLevel: 'M', color: { dark: GREEN, light: '#FFFFFF' } }));
  ctx.drawImage(qr, 170, 420, 560, 560);

  // footer
  ctx.fillStyle = YELLOW;
  roundRect(ctx, W / 2 - 250, 1060, 500, 64, 32);
  ctx.fill();
  ctx.fillStyle = GREEN;
  ctx.font = font(800, 27);
  ctx.fillText(`Link works until ${until}`, W / 2, 1093);

  return new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not make the QR card.'))), 'image/png'));
}

/** Shares the card with the phone's share menu (WhatsApp and others) where possible, else downloads it. */
export async function shareOrDownload(blob: Blob, filename: string, share: boolean): Promise<'shared' | 'downloaded'> {
  const file = new File([blob], filename, { type: 'image/png' });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (share && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: 'KeyGo booking form' });
      return 'shared';
    } catch {
      // closed the share menu: fall back to a download
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  return 'downloaded';
}
