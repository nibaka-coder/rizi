# 两次 npm ci 串行执行，减少小内存 VPS 的峰值占用。
FROM node:22-bookworm-slim AS build
ENV NODE_OPTIONS=--max-old-space-size=384 MAKEFLAGS=-j1
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund --maxsockets=4 \
    && node -e "new (require('better-sqlite3'))(':memory:').close()"
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund --maxsockets=4
COPY web/index.html web/vite.config.js ./
COPY web/public/ public/
COPY web/src/ src/
ARG RIZI_RELEASE_NAME=local
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
COPY --from=build /app/server/ server/
COPY --from=build /app/web/dist/ web/dist/
COPY server/src/ server/src/
COPY server/index.js server/index.js
ARG RIZI_RELEASE_NAME=local
ENV NODE_ENV=production TZ=Asia/Shanghai PORT=3000 \
    DB_PATH=/app/server/data/rizi.db BACKUP_DIR=/app/server/data/backups \
    RIZI_RELEASE_NAME=${RIZI_RELEASE_NAME}
USER node
EXPOSE 3000
CMD ["node", "/app/server/index.js"]
