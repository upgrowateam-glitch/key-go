# KeyGo API image. Applies pending database migrations on start, then runs the server.
FROM node:22-bookworm-slim

# Prisma's query engine needs OpenSSL
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# The face-matching library runs on the CPU: skip its optional GPU (CUDA) download
ENV ONNXRUNTIME_NODE_INSTALL=skip
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
# The face-matching library ships files for every system: keep only Linux x64
RUN find node_modules/onnxruntime-node/bin -mindepth 2 -maxdepth 2 -type d ! -name linux -exec rm -rf {} + \
 && find node_modules/onnxruntime-node/bin -path "*/linux/*" -mindepth 3 -maxdepth 3 -type d ! -name x64 -exec rm -rf {} + || true

# Free face models (OpenCV Zoo), checked against their SHA-256. If the download fails the server still works,
# only the automatic face match is off.
COPY scripts/get-face-models.js scripts/get-face-models.js
RUN node scripts/get-face-models.js || echo "WARNING: face models not downloaded; automatic face matching is off"

COPY . .
RUN npx prisma generate && npm run build

ENV NODE_ENV=production
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/main.js"]
