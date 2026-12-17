FROM node:20-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . ./
RUN npm run build

FROM node:20-alpine

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080

COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
# Los usa el job programado de la Base Consolidada (sync-base-consolidada-job.mjs).
COPY scripts ./scripts

EXPOSE 8080

CMD ["node", "dist/index.js"]
