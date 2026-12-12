/**
 * Downloads the two free face models (OpenCV Zoo, Apache-2.0) into models/faces and checks their SHA-256, so a
 * changed or broken file is never used. Run while the server image is built (see Dockerfile); safe to run again.
 *   node scripts/get-face-models.js
 */
const { createHash } = require('node:crypto');
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const BASE = 'https://github.com/opencv/opencv_zoo/raw/main/models';
const MODELS = [
  { file: 'face_detection_yunet_2023mar.onnx', url: `${BASE}/face_detection_yunet/face_detection_yunet_2023mar.onnx`, sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4' },
  { file: 'face_recognition_sface_2021dec.onnx', url: `${BASE}/face_recognition_sface/face_recognition_sface_2021dec.onnx`, sha256: '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79' },
];

const sha = (b) => createHash('sha256').update(b).digest('hex');

(async () => {
  const dir = join(__dirname, '..', 'models', 'faces');
  mkdirSync(dir, { recursive: true });
  for (const m of MODELS) {
    const path = join(dir, m.file);
    if (existsSync(path) && sha(readFileSync(path)) === m.sha256) {
      console.log(`${m.file}: already here`);
      continue;
    }
    let data = null;
    for (let attempt = 1; attempt <= 3 && !data; attempt++) {
      try {
        const res = await fetch(m.url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const b = Buffer.from(await res.arrayBuffer());
        if (sha(b) !== m.sha256) throw new Error('checksum does not match');
        data = b;
      } catch (e) {
        console.warn(`${m.file}: attempt ${attempt} failed (${e.message})`);
      }
    }
    if (!data) throw new Error(`${m.file} could not be downloaded`);
    writeFileSync(path, data);
    console.log(`${m.file}: downloaded (${data.length} bytes, checksum OK)`);
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
