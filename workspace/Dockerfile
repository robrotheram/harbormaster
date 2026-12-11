FROM golang:1.27.5-alpine@sha256:373193bcdbf03ded14f4fce730caddd5fd877bebf719d7829c50a75589e45c8d AS go-source
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ ./cmd/
COPY internal/ ./internal/

FROM go-source AS workspace-build
RUN --mount=type=cache,target=/root/.cache/go-build CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/service ./cmd/workspace && \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/healthcheck ./cmd/healthcheck && \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/workspace-mcp ./cmd/workspace-mcp && \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/workbench-tools ./cmd/workbench-tools

FROM scratch AS mise-download
ADD --checksum=sha256:be6f46a4cc3d5532acf359f163cf7ce80ceb43e5718d7b9049165a340fb02e2d https://github.com/jdx/mise/releases/download/v2026.11.11/mise-v2026.11.11-linux-x64 /opt/mise/amd64/mise
ADD --checksum=sha256:2fd4b495e19d8a10dcfc0e0badea539fd745bd697473b59d18acc2ee8ef8c815 https://github.com/jdx/mise/releases/download/v2026.11.11/mise-v2026.11.11-linux-arm64 /opt/mise/arm64/mise

# T3's standalone executable needs glibc, libatomic and its adjacent assets.
# Trixie provides the Xwayland version required by xwayland-satellite.
FROM node:26-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS workspace-tools
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git python3 ripgrep libatomic1 libc-bin libc6 libzstd1 && \
    rm -rf /var/lib/apt/lists/*
COPY workspace/package.json workspace/package-lock.json /opt/workspace-tools/
COPY --from=mise-download --chmod=755 /opt/mise/${TARGETARCH}/mise /usr/local/bin/mise
# Use the patched archive library for both skills and npm's bundled tar reader.
RUN --mount=type=bind,source=workspace/npm-tar8.patch,target=/tmp/npm-tar8.patch \
    --mount=type=cache,target=/root/.npm npm ci --prefix /opt/workspace-tools --omit=dev --no-audit --no-fund && \
    npm_tar="$(npm root --global)/npm/node_modules/tar" && \
    test -f "$npm_tar/package.json" && rm -r "$npm_tar" && \
    cp -a /opt/workspace-tools/node_modules/tar "$npm_tar" && \
    git -C "$(npm root --global)/npm" apply /tmp/npm-tar8.patch && \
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
    install -m 755 "$CODEX_BIN/codex" /usr/local/bin/codex-native && \
    for helper in "$CODEX_BIN"/*; do \
      if [ -f "$helper" ] && [ "$helper" != "$CODEX_BIN/codex" ]; then ln -s "$helper" "/usr/local/bin/$(basename "$helper")" || exit 1; fi; \
    done && \
    codex --version && codex-native --version && claude --version && t3 --version && mise --version && skills --version && \
    useradd -m -u 10001 workbench && mkdir -p /data/files /project && chown -R 10001:10001 /data /project

FROM rust:1.100-trixie@sha256:df62ac7989cb1de3fe91497ed50fdb5148534baafcb75bdabef0a5f7b965f7a2 AS xwayland-satellite-build
RUN apt-get update && apt-get install -y --no-install-recommends clang libxcb1-dev libxcb-cursor-dev && rm -rf /var/lib/apt/lists/*
ADD --checksum=sha256:8b32873d7d740143ce9efa3cfb43c17d0176b89d2e8ffaa497db709f154fc478 https://codeload.github.com/Supreeeme/xwayland-satellite/tar.gz/refs/tags/v0.8.3 /tmp/xwayland-satellite.tgz
WORKDIR /src
RUN tar -xzf /tmp/xwayland-satellite.tgz --strip-components=1 && cargo build --locked --release --bin xwayland-satellite && \
    install -D -s -m 755 target/release/xwayland-satellite /out/xwayland-satellite

FROM workspace-tools AS workspace-base
# Xwayland loads libEGL at runtime.
RUN apt-get update && apt-get install -y --no-install-recommends dbus-daemon foot fonts-dejavu-core libegl1 libxcb-cursor0 python3-venv xwayland && rm -rf /var/lib/apt/lists/*
COPY --from=xwayland-satellite-build /out/xwayland-satellite /usr/local/bin/xwayland-satellite
RUN --mount=type=bind,source=workspace/wland-viewer.patch,target=/tmp/wland-viewer.patch \
    wland_dist=/opt/workspace-tools/node_modules/wland/dist && \
    git -C "$wland_dist" apply /tmp/wland-viewer.patch && \
    relay=$(XDG_CACHE_HOME=/tmp/wland-build node --input-type=module -e 'const { serverBinary } = await import(process.argv[1]); console.log(serverBinary())' "$wland_dist/index.mjs") && \
    install -m 755 "$relay" /usr/local/bin/wlandr && rm -rf /tmp/wland-build && \
    mkdir -p /opt/wland/web && cp "$wland_dist/index.html" "$wland_dist/wland.wasm" "$wland_dist"/*.mjs /opt/wland/web/ && \
    rm /opt/wland/web/cli.mjs /opt/wland/web/headless.mjs /opt/wland/web/index.mjs
RUN --mount=type=cache,target=/root/.cache/pip python3 -m venv /opt/workbench-analysis && \
    /opt/workbench-analysis/bin/python -m pip install --only-binary=:all: duckdb==1.5.4
COPY --from=workspace-build /out/workbench-tools /usr/local/bin/workbench-tools
RUN ln -s workbench-tools /usr/local/bin/workbench-desktop && ln -s workbench-tools /usr/local/bin/workbench-preview && ln -s workbench-tools /usr/local/bin/workbench-analysis
COPY --from=workspace-build /out/service /usr/local/bin/service
COPY --from=workspace-build /out/healthcheck /usr/local/bin/healthcheck
COPY --from=workspace-build /out/workspace-mcp /usr/local/bin/workspace-mcp
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/service"]
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s CMD ["/usr/local/bin/healthcheck"]

FROM python:3.15-slim-bookworm@sha256:498829c717b1e59fc42f0e7865eafe4e04ca0f70a3769d4ae70ba218df54507c AS hermes-build
RUN apt-get update && apt-get install -y --no-install-recommends build-essential libolm-dev git && rm -rf /var/lib/apt/lists/*
ARG HERMES_COMMIT
ARG HERMES_SOURCE_SHA256
ADD --checksum=sha256:${HERMES_SOURCE_SHA256} https://codeload.github.com/NousResearch/hermes-agent/tar.gz/${HERMES_COMMIT} /tmp/hermes.tgz
WORKDIR /opt/hermes
# Keep uv-managed interpreters with the virtualenv copied into the runtime image.
ENV UV_PYTHON_INSTALL_DIR=/opt/hermes/.python
COPY workspace/hermes-runtime.json /tmp/hermes-runtime.json
# The upstream source archive declares 0.0.0. Package the verified release
# version in both the installed distribution and its matching local lock entry.
RUN tar -xzf /tmp/hermes.tgz --strip-components=1 && rm /tmp/hermes.tgz
COPY workspace/set-hermes-version.py /tmp/set-hermes-version.py
RUN python /tmp/set-hermes-version.py
RUN python -m pip install --no-cache-dir uv==0.13.7 && uv sync --locked --no-dev --extra matrix --extra mcp
COPY workspace/hermes /tmp/workbench-hermes
RUN uv pip install --python /opt/hermes/.venv/bin/python --no-deps /tmp/workbench-hermes

# uv owns this private interpreter. Omit its separate pip installation and
# bundled bootstrap wheel when shipping the locked runtime.
RUN hermes_python=$(/opt/hermes/.venv/bin/python -c 'import sys; print(sys._base_executable)') && \
    uv pip uninstall --break-system-packages --python "$hermes_python" pip && \
    "$hermes_python" -c 'import ensurepip, pathlib, shutil; shutil.rmtree(pathlib.Path(ensurepip.__file__).parent / "_bundled")'

FROM workspace-base AS workspace-hermes-base
RUN apt-get update && apt-get install -y --no-install-recommends libolm3 && rm -rf /var/lib/apt/lists/*
COPY --from=hermes-build /usr/local/bin/uv /usr/local/bin/uv
COPY --from=hermes-build /usr/local/bin/uvx /usr/local/bin/uvx
COPY --from=hermes-build /opt/hermes /opt/hermes
RUN ln -s workbench-tools /usr/local/bin/hermes-runner && \
    ln -s workbench-tools /usr/local/bin/hermes-matrix && \
    ln -s workbench-tools /usr/local/bin/hermes-digest && \
    ln -s workbench-tools /usr/local/bin/hermes-consume && \
    PYTHONPATH=/opt/hermes /usr/local/bin/hermes-runner --version

FROM go-source AS firecracker-init-build
RUN --mount=type=cache,target=/root/.cache/go-build CGO_ENABLED=0 go build -trimpath -o /out/awb-init ./cmd/sandbox-init

# The guest init configures mounts and loopback before starting the workspace as uid 10001.
FROM workspace-hermes-base AS firecracker-guest
RUN apt-get update && apt-get install -y --no-install-recommends iproute2 && rm -rf /var/lib/apt/lists/* && \
    mkdir -p /boot-config /run /data /proc /sys /dev /tmp
COPY --from=firecracker-init-build /out/awb-init /sbin/awb-init
ENTRYPOINT ["/sbin/awb-init"]

FROM workspace-hermes-base AS workspace-hermes
USER 10001:10001

FROM workspace-base AS workspace
USER 10001:10001
