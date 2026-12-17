/**
 * Turns a photo of a signature on paper into the signature alone (browser only): the paper, shadows, the table
 * around the paper and lines are taken away, the ink keeps its pen colour on a see-through background, and the
 * picture is cut close around the signature. Done on the phone; only the cut-out is sent to KeyGo.
 */

/** Pictures are kept under this size (the server takes up to 400 000 characters). */
export const MAX_IMAGE = 380_000;
/** The photo is worked on at most this many pixels on its long side (enough for a signature, and quick). */
const WORK = 1600;

/** Opens the chosen file as a picture. */
export async function loadImage(file: File): Promise<HTMLImageElement> {
  if (!/^image\//.test(file.type)) throw new Error('Please choose a photo (PNG or JPG) of your signature.');
  if (file.size > 25 * 1024 * 1024) throw new Error('That photo is too big. Please choose one under 25 MB.');
  const url = URL.createObjectURL(file);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new window.Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('That photo could not be opened. Please take or choose another one.'));
      i.src = url;
    });
  } finally {
    // the picture is decoded once loaded; the address is not needed afterwards
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/** A canvas as a picture small enough to send (smaller and smaller until it fits). */
function fit(src: HTMLCanvasElement, png: boolean, maxW = 900, maxH = 400): string {
  let scale = Math.min(1, maxW / src.width, maxH / src.height);
  for (let tries = 0; tries < 6; tries++) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(src.width * scale));
    c.height = Math.max(1, Math.round(src.height * scale));
    const ctx = c.getContext('2d')!;
    if (!png) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, c.width, c.height);
    }
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, c.width, c.height);
    const data = c.toDataURL(png ? 'image/png' : 'image/jpeg', 0.85);
    if (data.length <= MAX_IMAGE) return data;
    if (png && tries >= 2) png = false;
    else scale *= 0.75;
  }
  throw new Error('That picture is too big. Please choose a smaller one.');
}

/** The brightness that best splits the photo into darker and lighter parts (Otsu's method). */
function otsu(lum: Float32Array) {
  const hist = new Float64Array(256);
  for (let i = 0; i < lum.length; i++) hist[Math.max(0, Math.min(255, Math.round(lum[i])))]++;
  let total = 0;
  for (let t = 0; t < 256; t++) total += t * hist[t];
  let below = 0, belowSum = 0, best = 0, bestT = 128;
  for (let t = 0; t < 256; t++) {
    below += hist[t];
    if (!below) continue;
    const above = lum.length - below;
    if (!above) break;
    belowSum += t * hist[t];
    const m1 = belowSum / below;
    const m2 = (total - belowSum) / above;
    const between = below * above * (m1 - m2) * (m1 - m2);
    if (between > best) {
      best = between;
      bestT = t;
    }
  }
  return bestT;
}

/** The whole photo, made small enough to send (used when the signature cannot be cut out). */
export function wholePhoto(img: HTMLImageElement, png: boolean): string {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  c.getContext('2d')!.drawImage(img, 0, 0);
  return fit(c, png);
}

/**
 * The signature cut out of a photo, as a see-through PNG; null when no signature could be told apart from the paper
 * (nothing dark enough, or the whole photo is busy).
 */
export function cutOutSignature(img: HTMLImageElement): string | null {
  const scale = Math.min(1, WORK / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const work = document.createElement('canvas');
  work.width = w;
  work.height = h;
  const ctx = work.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const n = w * h;

  // brightness of each pixel
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) lum[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];

  // the paper: what is not reached from the photo's edge through the darker table or background around it
  const around = new Uint8Array(n);
  {
    const T = otsu(lum) * 0.8;
    const queue = new Int32Array(n);
    let qn = 0;
    const push = (i: number) => {
      if (!around[i] && lum[i] < T) {
        around[i] = 1;
        queue[qn++] = i;
      }
    };
    for (let x = 0; x < w; x++) {
      push(x);
      push((h - 1) * w + x);
    }
    for (let y = 0; y < h; y++) {
      push(y * w);
      push(y * w + w - 1);
    }
    for (let q = 0; q < qn; q++) {
      const i = queue[q];
      const x = i % w;
      if (x > 0) push(i - 1);
      if (x < w - 1) push(i + 1);
      if (i >= w) push(i - w);
      if (i < n - w) push(i + w);
    }
  }
  // a strip along the paper's edge is left out too (its shadow and the table's edge are not ink)
  const margin = Math.max(4, Math.round(Math.max(w, h) * 0.012));
  const aroundSum = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += around[y * w + x];
      aroundSum[(y + 1) * (w + 1) + x + 1] = aroundSum[y * (w + 1) + x + 1] + row;
    }
  }
  const nearAround = (x: number, y: number) => {
    const x0 = Math.max(0, x - margin);
    const x1 = Math.min(w, x + margin + 1);
    const y0 = Math.max(0, y - margin);
    const y1 = Math.min(h, y + margin + 1);
    return aroundSum[y1 * (w + 1) + x1] - aroundSum[y0 * (w + 1) + x1] - aroundSum[y1 * (w + 1) + x0] + aroundSum[y0 * (w + 1) + x0] > 0;
  };

  // the paper around each pixel (average over a wide square, so shadows and uneven light do not count as ink)
  const W1 = w + 1;
  const sum = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += lum[y * w + x];
      sum[(y + 1) * W1 + x + 1] = sum[y * W1 + x + 1] + row;
    }
  }
  const r = Math.max(8, Math.round(Math.max(w, h) / 25));
  // how much darker than its paper each pixel is (0 = paper, 1 = black ink)
  const dark = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      const bg = (sum[y1 * W1 + x1] - sum[y0 * W1 + x1] - sum[y1 * W1 + x0] + sum[y0 * W1 + x0]) / ((y1 - y0) * (x1 - x0));
      const i = y * w + x;
      dark[i] = bg > 50 && !nearAround(x, y) ? Math.max(0, (bg - lum[i]) / bg) : 0;
    }
  }

  // ink: clearly darker than the paper (pale printed lines on notebook paper are lighter than pen ink)
  const INK = 0.32;
  const label = new Int32Array(n).fill(-1);
  const keep: boolean[] = [];
  const stack = new Int32Array(n);
  const minSize = Math.max(6, Math.round(n * 0.00002));
  for (let start = 0; start < n; start++) {
    if (dark[start] < INK || label[start] !== -1) continue;
    // one connected mark (a stroke, a speck, a line or a paper edge)
    const id = keep.length;
    let top = 0;
    let size = 0;
    let minX = w, minY = h, maxX = 0, maxY = 0;
    let border = false;
    stack[top++] = start;
    label[start] = id;
    while (top) {
      const i = stack[--top];
      size++;
      const x = i % w;
      const y = (i - x) / w;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (label[j] === -1 && dark[j] >= INK) {
            label[j] = id;
            stack[top++] = j;
          }
        }
      }
    }
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    const speck = size < minSize;
    // the edge of the paper or the table: long and touching the side of the photo
    const edge = border && (bw > w * 0.5 || bh > h * 0.5);
    // a printed line: straight across nearly the whole photo
    const line = (bw > w * 0.85 && bh < h * 0.06) || (bh > h * 0.85 && bw < w * 0.06);
    keep.push(!speck && !edge && !line);
  }

  // the signature's box
  let minX = w, minY = h, maxX = -1, maxY = -1, inked = 0;
  for (let i = 0; i < n; i++) {
    if (label[i] < 0 || !keep[label[i]]) continue;
    inked++;
    const x = i % w;
    const y = (i - x) / w;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (inked < 40 || maxX < 0) return null;
  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  // nearly the whole photo is "ink": the signature could not be told apart
  if (inked > n * 0.2 || (bw * bh > n * 0.9 && inked > bw * bh * 0.25)) return null;

  // cut out with a margin; soft edges are kept next to the ink so the lines stay smooth
  const pad = Math.round(Math.max(bw, bh) * 0.04) + 4;
  const ox = Math.max(0, minX - pad);
  const oy = Math.max(0, minY - pad);
  const cw = Math.min(w, maxX + pad + 1) - ox;
  const ch = Math.min(h, maxY + pad + 1) - oy;
  const out = document.createElement('canvas');
  out.width = cw;
  out.height = ch;
  const octx = out.getContext('2d')!;
  const o = octx.createImageData(cw, ch);
  const isInk = (j: number) => label[j] >= 0 && keep[label[j]];
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const sx = ox + x;
      const sy = oy + y;
      const i = sy * w + sx;
      let near = isInk(i);
      if (!near && dark[i] > 0.1) {
        for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1 && !near; dx++) {
          const xx = sx + dx;
          const yy = sy + dy;
          if (xx >= 0 && yy >= 0 && xx < w && yy < h && isInk(yy * w + xx)) near = true;
        }
      }
      if (!near) continue;
      const a = Math.min(1, Math.max(0, (dark[i] - 0.1) / 0.25));
      const k = (y * cw + x) * 4;
      // the pen's own colour, a little deeper so it reads well
      o.data[k] = px[i * 4] * 0.75;
      o.data[k + 1] = px[i * 4 + 1] * 0.75;
      o.data[k + 2] = px[i * 4 + 2] * 0.75;
      o.data[k + 3] = Math.round(a * 255);
    }
  }
  octx.putImageData(o, 0, 0);
  return fit(out, true);
}
