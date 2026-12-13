# Stage 1: Install dependencies and build Vite frontend
FROM node:24-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --ignore-scripts; else npm install --no-audit --no-fund --ignore-scripts; fi

COPY . .
RUN npm run build

# Stage 2: Production runtime on Node.js 24 (native node:sqlite + TypeScript support)
FROM node:24-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV SANDBOX_MODE=true
ENV PORT=3000

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev --ignore-scripts; else npm install --omit=dev --no-audit --no-fund --ignore-scripts; fi

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/src/server ./src/server
COPY --from=builder /app/evals ./evals

USER node
EXPOSE ${PORT}

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD sh -c 'wget -qO- "http://127.0.0.1:${PORT:-3000}/health" || exit 1'

CMD ["node", "server.ts"]
