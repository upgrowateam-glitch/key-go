import { Logger } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type * as Ort from 'onnxruntime-node';
import sharp from 'sharp';

/**
 * Free face matching on KeyGo's own server, with two open models from OpenCV Zoo (Apache-2.0, fine for business use):
 * - YuNet finds the face and five points (eyes, nose, mouth corners),
 * - SFace turns a lined-up face into 128 numbers; two photos of the same person give similar numbers.
 * Nothing leaves the server and the numbers are never stored. The result only helps staff: they make the decision.
 *
 * The model files are downloaded while the server is built (Dockerfile) into server/models/faces.
 */

const log = new Logger('FaceMatch');

const DETECTOR = 'face_detection_yunet_2023mar.onnx';
const RECOGNIZER = 'face_recognition_sface_2021dec.onnx';
const DETECT_SIZE = 640;

/** Cosine similarity: OpenCV's own threshold for "same person" with SFace is 0.363. */
export const SAME_AT = 0.4;
export const UNSURE_FROM = 0.3;

export type FaceVerdict = 'same' | 'unsure' | 'different';

export function verdictOf(score: number): FaceVerdict {
  return score >= SAME_AT ? 'same' : score >= UNSURE_FROM ? 'unsure' : 'different';
}

interface Face {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
  /** right eye, left eye, nose, right mouth corner, left mouth corner (in image pixels) */
  points: [number, number][];
}

interface Rgb {
  data: Buffer;
  width: number;
  height: number;
}

let ort: typeof Ort | null = null;
let sessions: Promise<{ detector: Ort.InferenceSession; recognizer: Ort.InferenceSession } | null> | null = null;

export function modelsDir() {
  const dirs = [process.env.FACE_MODELS_DIR, join(process.cwd(), 'models', 'faces'), join(__dirname, '..', '..', '..', 'models', 'faces')].filter((d): d is string => !!d);
  return dirs.find((d) => existsSync(join(d, RECOGNIZER))) ?? null;
}

/** Loads the two models once. null when they are not on this server (face matching is then skipped). */
function models() {
  if (!sessions) {
    sessions = (async () => {
      const dir = modelsDir();
      if (!dir) {
        log.warn('Face models not found (server/models/faces): automatic face matching is off.');
        return null;
      }
      ort ??= (await import('onnxruntime-node')) as typeof Ort;
      // logSeverityLevel 3: errors only (the SFace file causes harmless warnings on every start)
      const opts: Ort.InferenceSession.SessionOptions = { intraOpNumThreads: 2, interOpNumThreads: 1, graphOptimizationLevel: 'all', logSeverityLevel: 3 };
      const [detector, recognizer] = await Promise.all([ort.InferenceSession.create(join(dir, DETECTOR), opts), ort.InferenceSession.create(join(dir, RECOGNIZER), opts)]);
      return { detector, recognizer };
    })().catch((e: unknown) => {
      log.error(`Face models could not be loaded: ${(e as Error).message}`);
      sessions = null;
      return null;
    });
  }
  return sessions;
}

export async function faceMatchAvailable() {
  return !!(await models());
}

/** Any photo (JPEG, PNG, WebP; turned upright from its EXIF) as RGB pixels, at most `max` pixels on the long side. */
export async function toRgb(image: Buffer, max = 1600): Promise<Rgb> {
  const { data, info } = await sharp(image, { failOn: 'none' })
    .rotate()
    .resize({ width: max, height: max, fit: 'inside', withoutEnlargement: true })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Adds a plain border around a picture (a passport-size photo filled by the face is found more easily). */
function padded(img: Rgb, by: number): Rgb {
  const p = Math.round(Math.max(img.width, img.height) * by);
  const width = img.width + 2 * p;
  const height = img.height + 2 * p;
  const data = Buffer.alloc(width * height * 3, 128);
  for (let y = 0; y < img.height; y++) img.data.copy(data, ((y + p) * width + p) * 3, y * img.width * 3, (y + 1) * img.width * 3);
  return { data, width, height };
}

/** Bilinear resize of RGB pixels (small helper so detection works on any picture size). */
function resize(img: Rgb, width: number, height: number): Rgb {
  const out = Buffer.alloc(width * height * 3);
  const sx = img.width / width;
  const sy = img.height / height;
  for (let y = 0; y < height; y++) {
    const fy = Math.min(img.height - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(img.height - 1, y0 + 1);
    const dy = fy - y0;
    for (let x = 0; x < width; x++) {
      const fx = Math.min(img.width - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(img.width - 1, x0 + 1);
      const dx = fx - x0;
      for (let c = 0; c < 3; c++) {
        const a = img.data[(y0 * img.width + x0) * 3 + c];
        const b = img.data[(y0 * img.width + x1) * 3 + c];
        const d = img.data[(y1 * img.width + x0) * 3 + c];
        const e = img.data[(y1 * img.width + x1) * 3 + c];
        out[(y * width + x) * 3 + c] = Math.round((a * (1 - dx) + b * dx) * (1 - dy) + (d * (1 - dx) + e * dx) * dy);
      }
    }
  }
  return { data: out, width, height };
}

function iou(a: Face, b: Face) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a.w * a.h + b.w * b.h - inter || 1);
}

/** Faces in a picture, biggest first. */
async function detect(img: Rgb): Promise<Face[]> {
  const m = await models();
  if (!m || !ort) return [];
  // fit into 640 × 640 (top-left), the rest stays black, like OpenCV's FaceDetectorYN
  const scale = Math.min(DETECT_SIZE / img.width, DETECT_SIZE / img.height);
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const small = resize(img, w, h);
  const plane = DETECT_SIZE * DETECT_SIZE;
  const input = new Float32Array(3 * plane);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const o = y * DETECT_SIZE + x;
      // YuNet wants BGR, 0–255
      input[o] = small.data[i + 2];
      input[plane + o] = small.data[i + 1];
      input[2 * plane + o] = small.data[i];
    }
  }
  const out = await m.detector.run({ [m.detector.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, DETECT_SIZE, DETECT_SIZE]) });
  const get = (n: string) => out[n].data as Float32Array;
  const faces: Face[] = [];
  for (const stride of [8, 16, 32]) {
    const cls = get(`cls_${stride}`);
    const obj = get(`obj_${stride}`);
    const box = get(`bbox_${stride}`);
    const kps = get(`kps_${stride}`);
    const cols = DETECT_SIZE / stride;
    const rows = DETECT_SIZE / stride;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])));
        if (score < 0.6) continue;
        const cx = (c + box[i * 4]) * stride;
        const cy = (r + box[i * 4 + 1]) * stride;
        const bw = Math.exp(box[i * 4 + 2]) * stride;
        const bh = Math.exp(box[i * 4 + 3]) * stride;
        const points: [number, number][] = [];
        for (let n = 0; n < 5; n++) points.push([((kps[i * 10 + 2 * n] + c) * stride) / scale, ((kps[i * 10 + 2 * n + 1] + r) * stride) / scale]);
        faces.push({ x: (cx - bw / 2) / scale, y: (cy - bh / 2) / scale, w: bw / scale, h: bh / scale, score, points });
      }
    }
  }
  faces.sort((a, b) => b.score - a.score);
  const kept: Face[] = [];
  for (const f of faces) if (kept.every((k) => iou(k, f) < 0.3)) kept.push(f);
  return kept.sort((a, b) => b.w * b.h - a.w * a.h);
}

// standard positions of the five points in a 112 × 112 face (from OpenCV's FaceRecognizerSF)
const TEMPLATE: [number, number][] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];

/** Similarity transform (turn, scale, move) that best maps `src` points onto `dst` (Umeyama, 2-D). */
function similarity(src: [number, number][], dst: [number, number][]) {
  const n = src.length;
  let sx = 0;
  let sy = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    sx += src[i][0];
    sy += src[i][1];
    dx += dst[i][0];
    dy += dst[i][1];
  }
  sx /= n;
  sy /= n;
  dx /= n;
  dy /= n;
  let a = 0;
  let b = 0;
  let v = 0;
  for (let i = 0; i < n; i++) {
    const px = src[i][0] - sx;
    const py = src[i][1] - sy;
    const qx = dst[i][0] - dx;
    const qy = dst[i][1] - dy;
    a += px * qx + py * qy;
    b += px * qy - py * qx;
    v += px * px + py * py;
  }
  // [m00 m01 tx; m10 m11 ty] with m00 = m11 = a/v, m10 = -m01 = b/v
  const c = a / v;
  const s = b / v;
  return { c, s, tx: dx - (c * sx - s * sy), ty: dy - (s * sx + c * sy) };
}

/** The face cut out and lined up to 112 × 112 (as SFace expects). */
function align(img: Rgb, face: Face): Float32Array {
  const t = similarity(face.points, TEMPLATE);
  // inverse of [c -s; s c] is [c s; -s c] / (c² + s²)
  const det = t.c * t.c + t.s * t.s;
  const plane = 112 * 112;
  const out = new Float32Array(3 * plane);
  for (let y = 0; y < 112; y++) {
    for (let x = 0; x < 112; x++) {
      const u = x - t.tx;
      const v = y - t.ty;
      const fx = (t.c * u + t.s * v) / det;
      const fy = (-t.s * u + t.c * v) / det;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const ax = fx - x0;
      const ay = fy - y0;
      for (let ch = 0; ch < 3; ch++) {
        const px = (xx: number, yy: number) => (xx < 0 || yy < 0 || xx >= img.width || yy >= img.height ? 0 : img.data[(yy * img.width + xx) * 3 + ch]);
        const val = (px(x0, y0) * (1 - ax) + px(x0 + 1, y0) * ax) * (1 - ay) + (px(x0, y0 + 1) * (1 - ax) + px(x0 + 1, y0 + 1) * ax) * ay;
        // SFace wants RGB, 0–255
        out[ch * plane + y * 112 + x] = val;
      }
    }
  }
  return out;
}

async function describe(img: Rgb, face: Face): Promise<Float32Array> {
  const m = await models();
  if (!m || !ort) throw new Error('Face models are not loaded.');
  const out = await m.recognizer.run({ [m.recognizer.inputNames[0]]: new ort.Tensor('float32', align(img, face), [1, 3, 112, 112]) });
  const v = Float32Array.from(out[m.recognizer.outputNames[0]].data as Float32Array);
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  return v.map((x) => x / norm);
}

export interface FaceRead {
  /** The 128 numbers of the biggest face (kept in memory only). */
  vector: Float32Array;
  /** How many faces were found (a card can show a second, small ghost photo). */
  faces: number;
}

/** The main face of a picture, or null when no face is found. `small` pictures (an ID photo) get a border first. */
export async function readFace(image: Buffer | Rgb, opts: { small?: boolean } = {}): Promise<FaceRead | null> {
  if (!(await models())) return null;
  let img = Buffer.isBuffer(image) ? await toRgb(image) : image;
  if (opts.small || Math.max(img.width, img.height) < 300) img = padded(img, 0.35);
  let faces = await detect(img);
  if (!faces.length && !opts.small) {
    img = padded(img, 0.35);
    faces = await detect(img);
  }
  if (!faces.length) return null;
  return { vector: await describe(img, faces[0]), faces: faces.length };
}

export interface FacePosition {
  /** false when the face models are not on this server (the camera then works by hand only) */
  available: boolean;
  width: number;
  height: number;
  /** biggest first; box and points in the picture's pixels */
  faces: { x: number; y: number; w: number; h: number; score: number; points: [number, number][] }[];
  /** average brightness 0–255 */
  brightness: number;
}

/**
 * Where the faces are in one small camera frame, for the counter camera's auto-capture. Nothing is kept: the frame
 * is read, the boxes are returned and the pixels are dropped.
 */
export async function findFaces(image: Buffer): Promise<FacePosition> {
  if (!(await models())) return { available: false, width: 0, height: 0, faces: [], brightness: 0 };
  const img = await toRgb(image, 640);
  let sum = 0;
  for (let i = 0; i < img.data.length; i += 3) sum += 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
  const faces = (await detect(img)).map((f) => ({
    x: Math.round(f.x),
    y: Math.round(f.y),
    w: Math.round(f.w),
    h: Math.round(f.h),
    score: Math.round(f.score * 100) / 100,
    points: f.points.map(([px, py]) => [Math.round(px), Math.round(py)] as [number, number]),
  }));
  return { available: true, width: img.width, height: img.height, faces, brightness: Math.round(sum / (img.width * img.height || 1)) };
}

export function similarityOf(a: Float32Array, b: Float32Array) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return Math.round(s * 1000) / 1000;
}
