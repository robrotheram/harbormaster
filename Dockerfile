FROM node:26-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS frontend-build
WORKDIR /ui
COPY dashboard/package*.json ./
RUN npm ci
COPY dashboard/prepare-voice.mjs ./
ARG VITE_ENABLE_ALAN=0
RUN node prepare-voice.mjs
COPY dashboard/ ./
COPY internal/designroom/design_formats.json /internal/designroom/design_formats.json
RUN npm run build && npm run build:reader

FROM golang:1.27.5-alpine@sha256:373193bcdbf03ded14f4fce730caddd5fd877bebf719d7829c50a75589e45c8d AS go-source
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY assistant/protocol/ ./assistant/protocol/
COPY cmd/ ./cmd/
COPY internal/ ./internal/
COPY workspace/manifest.go workspace/package.json ./workspace/

FROM go-source AS platform-build
ARG SERVICE=controlplane
RUN --mount=type=cache,target=/root/.cache/go-build CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/service ./cmd/${SERVICE} && \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/healthcheck ./cmd/healthcheck && \
    mkdir -p /out/data/files

FROM gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5 AS platform
COPY --from=platform-build --chown=10001:10001 /out/data/ /data/
COPY --from=platform-build /out/service /usr/local/bin/service
COPY --from=platform-build /out/healthcheck /usr/local/bin/healthcheck
WORKDIR /
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/service"]
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s CMD ["/usr/local/bin/healthcheck"]

FROM platform AS dashboard
COPY --from=frontend-build /ui/dist /opt/workbench/ui
COPY --from=frontend-build /ui/artifacts/reader/server.js /opt/workbench/reader.js
ENV FRONTEND_DIR=/opt/workbench/ui HARBOR_READER_BUNDLE=/opt/workbench/reader.js
