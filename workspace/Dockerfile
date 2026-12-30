FROM golang:1.27.5-alpine@sha256:373193bcdbf03ded14f4fce730caddd5fd877bebf719d7829c50a75589e45c8d AS go-source
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ ./cmd/
COPY internal/ ./internal/
COPY workspace/manifest.go workspace/package.json ./workspace/

FROM go-source AS workspace-build
RUN --mount=type=cache,target=/root/.cache/go-build CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/service ./cmd/workspace && \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/healthcheck ./cmd/healthcheck && \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/workspace-mcp ./cmd/workspace-mcp

# Install the shared web tools without fetching either native provider.
FROM node:26-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS task-tools
WORKDIR /tools
COPY workspace/package.json workspace/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --omit=dev --omit=optional --no-audit --no-fund
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
RUN --mount=type=bind,source=workspace/npm-tar8.patch,target=/tmp/npm-tar8.patch \
    --mount=type=bind,source=workspace/wland-viewer.patch,target=/tmp/wland-viewer.patch \
    npm_dir="$(npm root --global)/npm" && \
    rm -r "$npm_dir/node_modules/tar" && cp -a node_modules/tar "$npm_dir/node_modules/" && \
    git -C "$npm_dir" apply /tmp/npm-tar8.patch && \
    rm -rf "$npm_dir/docs" "$npm_dir/man" && \
    mkdir -p /opt/workspace-tools/node_modules && \
    cp -a node_modules/skills node_modules/nostics node_modules/yaml /opt/workspace-tools/node_modules/ && \
    ln -s "$npm_dir/node_modules/tar" /opt/workspace-tools/node_modules/tar && \
    find "$npm_dir" /opt/workspace-tools -type f \( -name '*.map' -o -name '*.d.ts' \) -delete && \
    wland_dist=/tools/node_modules/wland/dist && \
    git -C "$wland_dist" apply /tmp/wland-viewer.patch && \
    relay=$(XDG_CACHE_HOME=/tmp/wland-build node --input-type=module -e 'const { serverBinary } = await import(process.argv[1]); console.log(serverBinary())' "$wland_dist/index.mjs") && \
    install -m 755 "$relay" /usr/local/bin/wlandr && \
    mkdir -p /opt/wland/web && cp "$wland_dist/index.html" "$wland_dist/wland.wasm" "$wland_dist"/*.mjs /opt/wland/web/ && \
    rm /opt/wland/web/cli.mjs /opt/wland/web/headless.mjs /opt/wland/web/index.mjs

FROM scratch AS xwayland-source
ADD --checksum=sha256:7311b4bcda22cfc19cb99680eb1c35cfc1ea885981310639f0429fe2948c122e https://www.x.org/releases/individual/xserver/xwayland-24.1.15.tar.xz /xwayland.tar.xz

# The worker has no GPU device. Build the X11 bridge with software rendering
# so X11 clients don't require a Mesa/LLVM stack in every image.
FROM alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf AS xwayland-build
RUN apk add --no-cache build-base xz meson libxshmfence-dev libdrm-dev libx11-dev xorgproto xtrans \
        pixman-dev libxkbfile-dev libxfont2-dev libxcvt-dev wayland-dev wayland-protocols openssl-dev xkbcomp xkeyboard-config
COPY --from=xwayland-source /xwayland.tar.xz /tmp/xwayland.tar.xz
WORKDIR /src
RUN --mount=type=bind,source=workspace/build-xwayland.sh,target=/tmp/build-xwayland.sh sh /tmp/build-xwayland.sh

# DuckDB publishes manylinux wheels. Copy a private glibc Python tree with
# its runtime libraries, keeping Alpine's musl tools independent.
FROM python:3.13-slim-trixie@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7 AS analysis-build
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
RUN apt-get update && apt-get install -y --no-install-recommends libatomic1 && rm -rf /var/lib/apt/lists/*
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --no-compile --only-binary=:all: duckdb==1.5.4 boto3==1.40.76 netCDF4==1.7.3 && \
    mkdir -p /out/etc /out/usr/local/lib /out/usr/local/bin && \
    cp -a /usr/local/lib/python3.13 /usr/local/lib/libpython*.so* /out/usr/local/lib/ && \
    cp -a /usr/local/bin/python* /usr/local/bin/pip* /out/usr/local/bin/ && \
    rm -rf /out/usr/local/lib/python3.13/idlelib && \
    cp -L --parents -t /out /usr/lib/*-linux-gnu/libatomic.so.1 && \
    cp -a --parents -t /out /usr/share/doc/libc6/copyright /usr/share/doc/libatomic1/copyright && \
    find /out/usr/local/lib -name __pycache__ -type d -prune -exec rm -rf '{}' + && \
    ldd /usr/local/bin/python3.13 /usr/local/lib/python3.13/lib-dynload/*.so /usr/local/lib/python3.13/site-packages/_duckdb*.so | \
      awk '/=> \/(lib|usr\/lib)/ {print $3} /^( |\t)*\/lib.*ld-linux/ {print $1}' | sort -u | xargs cp -L --parents -t /out && \
    echo /usr/local/lib > /out/ld.conf && ldconfig -r /out -f /ld.conf && rm /out/ld.conf

FROM alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf AS workspace-task
RUN apk add --no-cache bash ca-certificates git ripgrep libstdc++ nodejs mise \
        dbus foot font-dejavu xwayland-satellite xkbcomp xkeyboard-config libxfont2 libxcvt && \
    rm /usr/share/fonts/dejavu/*Condensed* /usr/share/fonts/dejavu/*ExtraLight* && \
    fc-cache -f && \
    addgroup -g 10001 workbench && adduser -D -u 10001 -G workbench workbench && \
    mkdir -p /data/files /project && chown -R 10001:10001 /data /project && \
    ln -s /etc/ssl /usr/lib/ssl && \
    ln -s service /usr/local/bin/workbench-tools && \
    ln -s /usr/bin/xwayland-satellite /usr/local/bin/xwayland-satellite && \
    ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && \
    ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx && \
    ln -s /opt/workspace-tools/node_modules/skills/bin/cli.mjs /usr/local/bin/skills && \
    mkdir -p /opt/workbench-analysis/bin && ln -s /usr/local/bin/python /opt/workbench-analysis/bin/python && \
    for tool in desktop preview analysis; do ln -s workbench-tools "/usr/local/bin/workbench-$tool"; done
COPY --from=xwayland-build /src/build/hw/xwayland/Xwayland /usr/bin/Xwayland
COPY --from=analysis-build /out/ /
COPY workspace/workbench_s3.py /usr/local/lib/python3.13/site-packages/
COPY --from=task-tools /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
COPY --from=task-tools /opt/workspace-tools/ /opt/workspace-tools/
COPY --from=task-tools /opt/wland/ /opt/wland/
COPY --from=task-tools /usr/local/bin/wlandr /usr/local/bin/wlandr
RUN --network=none --mount=type=tmpfs,target=/root Xwayland -version && npm --version && skills --version && \
    /opt/workbench-analysis/bin/python -I -B -c 'import duckdb, ssl, sqlite3, netCDF4, workbench_s3; assert ssl.create_default_context().get_ca_certs(); assert duckdb.sql("select 42").fetchone() == (42,)'
COPY workspace/package-lock.json /opt/
COPY --from=workspace-build /out/service /out/workspace-mcp /usr/local/bin/
# The service executable here is Harbormaster’s Go worker.
# hadolint ignore=DL3001
RUN --network=none --mount=type=tmpfs,target=/root \
    mkdir /opt/provider-cache && chown 10001:10001 /opt/provider-cache && \
    /usr/local/bin/service link-providers && ln -s service /usr/local/bin/mise && mise --version
ENV WORKBENCH_SINGLE_PROVIDER=true
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/service"]
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s CMD ["wget", "-q", "-T", "2", "-O", "/dev/null", "http://127.0.0.1:8080/healthz"]

FROM node:26-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS debian-build-tools
RUN apt-get update && apt-get install -y --no-install-recommends build-essential meson pkg-config xz-utils \
        libxshmfence-dev libdrm-dev libx11-dev x11proto-dev xtrans-dev libpixman-1-dev libxkbfile-dev \
        libxfont-dev libxcvt-dev libwayland-dev libwayland-bin wayland-protocols libssl-dev x11-xkb-utils xkb-data && \
    rm -rf /var/lib/apt/lists/*

# Build the same software X11 bridge against glibc for the full Debian worker.
FROM debian-build-tools AS xwayland-debian-build
COPY --from=xwayland-source /xwayland.tar.xz /tmp/xwayland.tar.xz
WORKDIR /src
RUN --mount=type=bind,source=workspace/build-xwayland.sh,target=/tmp/build-xwayland.sh sh /tmp/build-xwayland.sh

FROM debian-build-tools AS mise-amd64
ADD --checksum=sha256:be6f46a4cc3d5532acf359f163cf7ce80ceb43e5718d7b9049165a340fb02e2d https://github.com/jdx/mise/releases/download/v2026.11.11/mise-v2026.11.11-linux-x64 /tmp/mise

FROM debian-build-tools AS mise-arm64
ADD --checksum=sha256:2fd4b495e19d8a10dcfc0e0badea539fd745bd697473b59d18acc2ee8ef8c815 https://github.com/jdx/mise/releases/download/v2026.11.11/mise-v2026.11.11-linux-arm64 /tmp/mise

# Strip the pinned binary before copying it to the runtime image.
# TARGETARCH selects one of the two checksum-pinned stages above.
# hadolint ignore=DL3006
FROM mise-${TARGETARCH} AS mise-build
RUN --network=none strip -o /usr/local/bin/mise /tmp/mise && chmod 755 /usr/local/bin/mise && mise --version

# T3's standalone executable needs glibc, libatomic and its adjacent assets.
FROM node:26-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS workspace-tools
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git python3 ripgrep libatomic1 libc-bin libc6 libzstd1 login.defs passwd && \
    rm -rf /var/lib/apt/lists/*
COPY workspace/package.json workspace/package-lock.json /opt/workspace-tools/
# Use the patched archive library for both skills and npm's bundled tar reader.
# Hard-link Codex so T3 keeps its distinct /proc executable path without a second binary.
RUN --mount=type=bind,source=workspace/npm-tar8.patch,target=/tmp/npm-tar8.patch \
    --mount=type=tmpfs,target=/tmp/node-compile-cache \
    --mount=type=cache,target=/root/.npm npm ci --prefix /opt/workspace-tools --omit=dev --no-audit --no-fund && \
    npm_tar="$(npm root --global)/npm/node_modules/tar" && \
    test -f "$npm_tar/package.json" && rm -r "$npm_tar" && \
    cp -a /opt/workspace-tools/node_modules/tar "$npm_tar" && \
    git -C "$(npm root --global)/npm" apply /tmp/npm-tar8.patch && \
    rm -rf "$(npm root --global)/npm/docs" "$(npm root --global)/npm/man" && \
    for cli in codex claude skills; do ln -s "/opt/workspace-tools/node_modules/.bin/$cli" "/usr/local/bin/$cli"; done && \
    T3_VERSION=$(node -p 'require("/opt/workspace-tools/node_modules/t3/package.json").version') && \
    T3CODE_HOME=/tmp/t3 /opt/workspace-tools/node_modules/.bin/t3 --version && \
    mv "/tmp/t3/runtime/versions/$T3_VERSION" /opt/t3 && rm -rf /tmp/t3 && chmod 755 /opt/t3 && \
    ln -s /opt/t3/t3 /usr/local/bin/t3 && \
    case "$TARGETARCH" in \
      amd64) codex_arch=x64; codex_target=x86_64-unknown-linux-musl ;; \
      arm64) codex_arch=arm64; codex_target=aarch64-unknown-linux-musl ;; \
      *) echo "Unsupported workspace architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac && \
    CODEX_BIN="/opt/workspace-tools/node_modules/@openai/codex-linux-$codex_arch/vendor/$codex_target/bin" && \
    ln "$CODEX_BIN/codex" /usr/local/bin/codex-native && \
    for helper in "$CODEX_BIN"/*; do \
      if [ -f "$helper" ] && [ "$helper" != "$CODEX_BIN/codex" ]; then ln -s "$helper" "/usr/local/bin/$(basename "$helper")" || exit 1; fi; \
    done && \
    codex --version && codex-native --version && claude --version && t3 --version && skills --version && \
    useradd -m -u 10001 workbench && mkdir -p /data/files /project && chown -R 10001:10001 /data /project

FROM rust:1.100-trixie@sha256:df62ac7989cb1de3fe91497ed50fdb5148534baafcb75bdabef0a5f7b965f7a2 AS xwayland-satellite-build
RUN apt-get update && apt-get install -y --no-install-recommends clang libxcb1-dev libxcb-cursor-dev && rm -rf /var/lib/apt/lists/*
ADD --checksum=sha256:8b32873d7d740143ce9efa3cfb43c17d0176b89d2e8ffaa497db709f154fc478 https://codeload.github.com/Supreeeme/xwayland-satellite/tar.gz/refs/tags/v0.8.3 /tmp/xwayland-satellite.tgz
WORKDIR /src
RUN tar -xzf /tmp/xwayland-satellite.tgz --strip-components=1 && cargo build --locked --release --bin xwayland-satellite && \
    install -D -s -m 755 target/release/xwayland-satellite /out/xwayland-satellite

FROM workspace-tools AS workspace-base
RUN apt-get update && apt-get install -y --no-install-recommends dbus-daemon foot fonts-dejavu-core \
        libxcb-cursor0 libx11-xcb1 libxrandr2 libxfont2 libxcvt0 libxshmfence1 libvulkan1 libdrm2 \
        x11-xkb-utils xkb-data python3-venv && rm -rf /var/lib/apt/lists/*
COPY --from=xwayland-debian-build /src/build/hw/xwayland/Xwayland /usr/bin/Xwayland
RUN Xwayland -version
COPY --from=xwayland-satellite-build /out/xwayland-satellite /usr/local/bin/xwayland-satellite
RUN --mount=type=bind,source=workspace/wland-viewer.patch,target=/tmp/wland-viewer.patch \
    wland_dist=/opt/workspace-tools/node_modules/wland/dist && \
    git -C "$wland_dist" apply /tmp/wland-viewer.patch && \
    relay=$(XDG_CACHE_HOME=/tmp/wland-build node --input-type=module -e 'const { serverBinary } = await import(process.argv[1]); console.log(serverBinary())' "$wland_dist/index.mjs") && \
    install -m 755 "$relay" /usr/local/bin/wlandr && rm -rf /tmp/wland-build && \
    mkdir -p /opt/wland/web && cp "$wland_dist/index.html" "$wland_dist/wland.wasm" "$wland_dist"/*.mjs /opt/wland/web/ && \
    rm /opt/wland/web/cli.mjs /opt/wland/web/headless.mjs /opt/wland/web/index.mjs
RUN --mount=type=cache,target=/root/.cache/pip python3 -m venv /opt/workbench-analysis && \
    /opt/workbench-analysis/bin/python -m pip install --only-binary=:all: duckdb==1.5.4 boto3==1.40.76 netCDF4==1.7.3
COPY workspace/workbench_s3.py /opt/workbench-analysis/lib/python3.13/site-packages/
# Invoke the venv by its own path so Python finds pyvenv.cfg. Leave python3 alone.
RUN printf '%s\n' '#!/bin/sh' 'exec /opt/workbench-analysis/bin/python "$@"' > /usr/local/bin/python && \
    chmod 755 /usr/local/bin/python && \
    python -I -B -c 'import duckdb, netCDF4, workbench_s3' && \
    ln -s service /usr/local/bin/workbench-tools && \
    for tool in desktop preview analysis; do ln -s workbench-tools "/usr/local/bin/workbench-$tool"; done
COPY --from=mise-build /usr/local/bin/mise /usr/local/bin/mise
COPY --from=workspace-build /out/service /usr/local/bin/service
COPY --from=workspace-build /out/healthcheck /usr/local/bin/healthcheck
COPY --from=workspace-build /out/workspace-mcp /usr/local/bin/workspace-mcp
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/service"]
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s CMD ["/usr/local/bin/healthcheck"]

FROM go-source AS firecracker-init-build
RUN --mount=type=cache,target=/root/.cache/go-build CGO_ENABLED=0 go build -trimpath -o /out/awb-init ./cmd/sandbox-init

# The guest init configures mounts and loopback before starting the workspace as uid 10001.
FROM workspace-base AS firecracker-guest
RUN apt-get update && apt-get install -y --no-install-recommends iproute2 && rm -rf /var/lib/apt/lists/* && \
    mkdir -p /boot-config /run /data /proc /sys /dev /tmp
COPY --from=firecracker-init-build /out/awb-init /sbin/awb-init
ENTRYPOINT ["/sbin/awb-init"]

# Only the Docker review reader and its one-shot database updater use Trivy.
# The upstream 0.76.2 binaries predate fixes in Go, x/net and compress.
FROM golang:1.27.5-alpine@sha256:373193bcdbf03ded14f4fce730caddd5fd877bebf719d7829c50a75589e45c8d AS trivy-build
ADD --checksum=sha256:ea2670e94696508b12687e1f8ac35a6fe529893e351b7e38362c4a385ff2db9a https://codeload.github.com/aquasecurity/trivy/tar.gz/refs/tags/v0.76.2 /tmp/trivy.tar.gz
WORKDIR /src
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    tar xzf /tmp/trivy.tar.gz --strip-components=1 && \
    go mod edit -require=github.com/klauspost/compress@v1.20.2 -require=golang.org/x/net@v0.64.0 && \
    CGO_ENABLED=0 go build -mod=mod -trimpath -ldflags="-s -w -X github.com/aquasecurity/trivy/pkg/version/app.ver=0.76.2" -o /opt/review/trivy ./cmd/trivy && \
    cp LICENSE NOTICE /opt/review/ && /opt/review/trivy --version

FROM workspace-base AS workspace
COPY --from=trivy-build /opt/review /opt/review
# Docker initializes a fresh named volume with this directory's ownership.
# The updater alone mounts it for writing. The binary stays image-owned.
RUN install -d -o 10001 -g 10001 -m 0700 /opt/review/cache
USER 10001:10001
