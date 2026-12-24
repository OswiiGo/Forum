FROM node:24-alpine AS ui
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY index.html install.html vite.config.js ./
COPY public ./public
COPY src ./src
RUN npm run build && mv dist/install.html ./install.html

FROM golang:1.27-alpine AS api
WORKDIR /build
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
RUN CGO_ENABLED=0 go build -mod=readonly -trimpath -buildvcs=false -ldflags="-s -w" -o /oswiigo .

FROM alpine:3.23 AS runtime
WORKDIR /app
ENV HOST=0.0.0.0 PORT=4180 DATA_DIR=/app/data
RUN apk add --no-cache ca-certificates && mkdir -p /app/data && chmod 0700 /app/data && chown 1000:1000 /app/data
COPY --from=ui /build/dist ./dist
COPY --from=ui /build/install.html ./
COPY --from=api /oswiigo ./
USER 1000:1000
EXPOSE 4180
CMD ["./oswiigo"]
