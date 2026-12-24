FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-pip \
    ffmpeg \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY worker ./worker
COPY tsconfig.json ./

ENV NODE_ENV=production
ENV WORKER_TYPE=cloud

CMD ["npx", "tsx", "worker/index.ts"]
