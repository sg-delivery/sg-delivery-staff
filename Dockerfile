# SG Delivery Staff — multi-stage build (deploy config only; do not deploy yet)
FROM node:20-alpine AS client-build
WORKDIR /app
COPY client/package.json client/package-lock.json ./client/
RUN npm --prefix client install --no-audit --no-fund
COPY client/ ./client/
RUN npm --prefix client run build

FROM node:20-alpine AS server
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server/ ./server/
COPY --from=client-build /app/client/dist ./client/dist
# server/data/ must be a writable volume/persistent path so the saved
# Supabase Publishable key, HitPay credentials and driver profile history
# survive restarts (Render disk / Railway volume mounted at server/data).
VOLUME ["/app/server/data"]
EXPOSE 3000
CMD ["node", "server/index.js"]
