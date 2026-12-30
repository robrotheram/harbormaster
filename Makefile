HUGO ?= $(or $(wildcard .local/tools/hugo),hugo)

.PHONY: update-codex bootstrap build test source-test test-timings check fmt-check frontend-check browser-check kubernetes-check postgres-check go-vuln-check docs-build docs docs-serve workspace workspace-lightweight up down logs smoke
bootstrap:
	go run ./cmd/workbench bootstrap
build:
	go build ./cmd/... ./assistant/cmd/...
test:
	GORACE="$(GORACE) atexit_sleep_ms=0" go test -race ./...
# CI and make check run deployment tests separately with pinned Kustomize.
source-test:
	cd dashboard/rendering && go test -race ./...
	packages=$$(go list -f '{{if ne .Dir "$(CURDIR)/deploy/kubernetes"}}{{.ImportPath}}{{end}}' ./...) && \
		GORACE="$(GORACE) atexit_sleep_ms=0" go test -race $$packages
test-timings:
	bash -o pipefail -c 'go test -race -count=1 -json ./... | python3 .github/scripts/test-timings.py'
fmt-check:
	@test -z "$$(gofmt -l assistant cmd dashboard/rendering internal workspace/manifest.go deploy/kubernetes)" || (gofmt -l assistant cmd dashboard/rendering internal workspace/manifest.go deploy/kubernetes; exit 1)
frontend-check:
	cd dashboard && npm ci && npm run format:check && npm test && npm run build && npm run build:rendering && npm run build:reader
	HARBOR_READER_BUNDLE="$(CURDIR)/dashboard/artifacts/reader/server.js" go test -count=1 ./internal/dashboard/reader
browser-check:
	cd dashboard && npm run test:browser
kubernetes-check:
	@mkdir -p .local/tools
	GOBIN="$(CURDIR)/.local/tools" go install sigs.k8s.io/kustomize/kustomize/v5@v5.8.1
	KUSTOMIZE_BINARY="$(CURDIR)/.local/tools/kustomize" GORACE="$(GORACE) atexit_sleep_ms=0" go test -race -count=1 ./deploy/kubernetes
go-vuln-check:
	go run golang.org/x/vuln/cmd/govulncheck@v1.9.0 ./...
postgres-check:
	@test -n "$$TEST_DATABASE_URL" || (echo 'Set TEST_DATABASE_URL to a test PostgreSQL URL'; exit 1)
	go test -race -tags integration ./internal/store -run TestPostgresMetadataContract -count=1
	go test -race -tags integration ./assistant/internal/store -count=1
check: fmt-check build source-test frontend-check kubernetes-check
	go vet ./...
	cd dashboard/rendering && go vet ./...
docs-build:
	$(HUGO) --source docs --destination "$(CURDIR)/public" --cleanDestinationDir --panicOnWarning
docs-serve: docs

docs:
	$(HUGO) server --source docs --bind 127.0.0.1
workspace workspace-lightweight up down logs smoke: export DOCKER_SOCKET_GID ?= $(shell stat -c %g /var/run/docker.sock)

update-codex:
	@if command -v node >/dev/null && command -v npm >/dev/null; then \
		node workspace/update-codex.mjs; \
	else \
		echo "Node.js or npm unavailable. Keeping the pinned Codex version."; \
	fi

workspace workspace-lightweight up: update-codex

workspace-lightweight:
	docker compose --profile build build workspace-task

workspace:
	docker compose --profile build build workspace-image workspace-task

up: bootstrap
	docker compose --profile build build
	go run ./cmd/workbench check-runtime-host
	docker compose up -d --wait
down:
	docker compose down
logs:
	docker compose logs --tail=100
smoke:
	go run ./cmd/workbench smoke
