FROM node:24-alpine AS build
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY index.html vite.config.js ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM node:24-alpine AS drivers
WORKDIR /drivers
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24-alpine AS server
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4180 DATA_DIR=/app/data
RUN mkdir -p /app/data && chown node:node /app/data && chmod 0700 /app/data
COPY --from=drivers /drivers/node_modules ./node_modules
COPY server ./server
USER node
EXPOSE 4180
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/health').then(r=>r.json()).then(v=>process.exit(v.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server/index.mjs"]

# Optional prebuilt UI. The external database drivers still use the lockfile.
FROM server AS prebuilt
COPY dist ./dist

# Default target compiles the UI from the checked-in lockfile.
FROM server AS runtime
COPY --from=build /build/dist ./dist
