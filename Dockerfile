# syntax=docker/dockerfile:1

# ==============================================================================
# Stage 1: Build Vite/React SPA
# ==============================================================================
FROM node:22-alpine AS web-builder

WORKDIR /src/web

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN corepack enable && corepack prepare pnpm@11.13.1 --activate

COPY web/package.json web/pnpm-lock.yaml web/pnpm-workspace.yaml web/.npmrc ./

# Optional GitHub Packages token for @nayaccr/* scoped packages.
# Prefer BuildKit secret (`--secret id=npm_token,env=GITHUB_TOKEN`) or fallback ARG.
ARG NPM_TOKEN=""
RUN --mount=type=secret,id=npm_token,required=false \
    --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    sh -eu -c ' \
      TOKEN="${NPM_TOKEN:-}"; \
      if [ -z "$TOKEN" ] && [ -f /run/secrets/npm_token ]; then TOKEN="$(cat /run/secrets/npm_token)"; fi; \
      if [ -n "$TOKEN" ]; then printf "\n//npm.pkg.github.com/:_authToken=%s\n" "$TOKEN" >> .npmrc; fi; \
      pnpm install --frozen-lockfile; \
      if [ -n "$TOKEN" ]; then sed -i "/_authToken=/d" .npmrc; fi \
    '

COPY web/ ./
RUN pnpm typecheck && pnpm build

# ==============================================================================
# Stage 2: Build pure Go single binary (CGO_ENABLED=0, embedded web SPA)
# ==============================================================================
FROM golang:1.25-alpine AS go-builder

WORKDIR /src

COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod \
    go mod download

COPY cmd/ ./cmd/
COPY internal/ ./internal/
COPY migrations/ ./migrations/
COPY web/embed.go web/embed_stub.go ./web/
COPY --from=web-builder /src/web/out ./web/out

ARG TARGETOS=linux
ARG TARGETARCH=amd64
ARG APP_VERSION=1.1.0

RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} \
    go build -tags embed_web -trimpath -ldflags="-s -w -X main.appCLIVersion=${APP_VERSION}" \
    -o /out/nyagallery ./cmd/nyagallery

# ==============================================================================
# Stage 3: Minimal glibc runtime (supports FFmpeg + manylinux uv Python wheels)
# ==============================================================================
FROM debian:bookworm-slim AS runtime

ARG INSTALL_UV=false
ARG UV_MIRROR_URL=""

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      ffmpeg \
      tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 1000 nyagallery \
    && useradd --uid 1000 --gid nyagallery --home-dir /app --shell /usr/sbin/nologin nyagallery

WORKDIR /app

COPY --from=go-builder /out/nyagallery /app/nyagallery
COPY config.example.yaml /app/config.example.yaml
COPY plugins/ /app/plugins/
COPY sdk/python/ /app/sdk/python/

ENV NYAGALLERY_HTTP_ADDRESS=":8080" \
    NYAGALLERY_STORAGE_ROOT="/app/data/storage" \
    NYAGALLERY_PLUGINS_DIR="/app/data/storage/plugins" \
    NYAGALLERY_PLUGINS_RUNTIMES_DIR="/app/data/storage/runtimes" \
    TZ="Asia/Shanghai"

RUN mkdir -p /app/data/storage/plugins /app/data/storage/runtimes \
    && if [ "$INSTALL_UV" = "true" ]; then \
         /app/nyagallery bootstrap-uv -config /app/data/config.yaml ${UV_MIRROR_URL:+-mirror "$UV_MIRROR_URL"} \
         && mv /app/data/storage/runtimes/uv/uv /usr/local/bin/uv \
         && chmod 0755 /usr/local/bin/uv \
         && rm -rf /app/data/storage/runtimes/uv; \
       fi \
    && chown -R nyagallery:nyagallery /app

EXPOSE 8080

VOLUME ["/app/data"]

USER nyagallery

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8080/health || exit 1

ENTRYPOINT ["/app/nyagallery"]
CMD ["serve", "-config", "/app/data/config.yaml"]
