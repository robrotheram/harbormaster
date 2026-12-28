FROM golang:1.27.5-alpine@sha256:373193bcdbf03ded14f4fce730caddd5fd877bebf719d7829c50a75589e45c8d AS go-source
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY assistant/ ./assistant/
COPY cmd/healthcheck/ ./cmd/healthcheck/
ARG SERVICE=assistant
RUN --mount=type=cache,target=/root/.cache/go-build CGO_ENABLED=0 go build -trimpath -o /out/service ./assistant/cmd/${SERVICE} && \
    CGO_ENABLED=0 go build -trimpath -o /out/healthcheck ./cmd/healthcheck

FROM gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5 AS platform
COPY --from=go-source /out/service /usr/local/bin/service
COPY --from=go-source /out/healthcheck /usr/local/bin/healthcheck
WORKDIR /
ENV ASSISTANT_LISTEN_ADDR=:8080
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/service"]
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s CMD ["/usr/local/bin/healthcheck"]
