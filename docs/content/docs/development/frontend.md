+++
title = "Develop the frontend"
aliases = ["/docs/reference/frontend/readme/"]
+++

The frontend uses React, TanStack Router and Query, Tailwind CSS, and Radix-backed components. Fonts and icons are bundled locally. Follow the [development guide](./_index.md#run-the-frontend-against-a-local-backend) to run Vite. Vite proxies `/auth`, `/ui-api`, and `/dashboard-api` to the dashboard. The development proxy preserves the browser's Host for ingress Origin validation.

## Voice assets

The dashboard build and development server run `dashboard/prepare-voice.mjs`. The first run downloads the 40 MB Vosk English model from alphacephei.com, the Piper Alba and Cori voices (63 MB each) and their metadata from Hugging Face, and the ONNX Runtime license from GitHub. The script verifies the SHA-256 checksum of each file. Later runs reuse the verified files in `dashboard/public/voice/`. The script also adapts the pinned Vosk worker’s generated JavaScript bindings to run under the dashboard content security policy. When upgrading the package, run the Firefox voice test to exercise the bindings, microphone input and neural speech playback together. The browser loads the speech assets from the dashboard when needed.

The optional [Alan voice](https://huggingface.co/rhasspy/piper-voices/blob/58a8b9408e89ae616f72cdef2df05ebce43aa58d/en/en_GB/alan/medium/MODEL_CARD) uses a dataset that Mycroft AI marks as all rights reserved and unavailable for commercial use. Check permissions before enabling or distributing it. For a local build with Alan, run `VITE_ENABLE_ALAN=1 npm run build` in `dashboard/` or use `docker compose build --build-arg VITE_ENABLE_ALAN=1 dashboard` from the repository root. Run `VITE_ENABLE_ALAN=1 npm run test:browser -- discussion-voice` in `dashboard/` to test playback and saved preferences. The standard build omits Alan and falls back to Alba if a browser previously selected Alan.

## Browser suites

Run these commands from the repository root after installing the frontend dependencies.

```sh
npm --prefix dashboard run test:browser:install
make browser-check
npm --prefix dashboard run test:connections
```

If Linux needs browser system packages, run `npx playwright install --with-deps chromium firefox` from `dashboard/`.

Local runs build the current frontend and use two Playwright workers. To run one spec with a single worker, use `npx playwright test tests/work.spec.ts --workers=1` from `dashboard/`.

Pull requests that affect the dashboard run Chromium tests across four runners. Each runner uses one worker and the same frontend build. To reproduce the first group, run `npx playwright test --project=chromium --shard=1/4 --workers=1` from `dashboard/`. CI records a trace on the first retry and uploads it with the failing group’s test results.

Pushes to `main`, release tags and manual builds skip Playwright. Run `make browser-check` locally for the full suite, including the Firefox tests in `*-firefox.spec.ts`.

The drawing board tests cover rendering Mermaid in Firefox and concurrent source edits in Chromium. The main suite uses a synthetic ingress on loopback ports 4173 and 4174 and serves the bundle with the dashboard's production content security policy. The connection-page suite needs the Go toolchain. The connection spec loads Go HTTP handler responses into Chromium and checks recovery, keyboard focus, layout, and accessibility. Go tests exercise ticket exchange and replay through the dashboard handler. Both suites use synthetic data and write test output under `dashboard/artifacts/`.

| Workflow | Spec |
| --- | --- |
| Project tasks, assistant entry, infrastructure filters | `tests/software-factory.spec.ts` |
| Bulk worker operations and partial failures | `tests/bulk-workers.spec.ts` |
| Startup readiness, blockers, and recovery | `tests/worker-readiness.spec.ts` |
| Navigation, heading structure, and responsive layout | `tests/ui-consistency.spec.ts` |

Vitest runs the unit tests. See [check your changes](./_index.md#check-your-changes) for type checks and formatting.

## Edit a feature

1. Find the view and API module in `dashboard/src/features/`. See [frontend ownership](code-map.md#independent-frontend-features).
2. Use shared HTTP helpers in `dashboard/src/shared/`. Include the project ID in project query keys and check response ownership.
3. Keep private queries out of browser storage. Private transcript and output queries use a zero inactive cache lifetime. Keep connection tickets in URL fragments.
4. Reuse components in `dashboard/src/components/ui/`. Change shared theme and layout rules in `dashboard/src/styles.css`.

When changing hosted sign-in, check [AuthKit setup](../authkit.md) and the [dashboard contract](../architecture/contracts.md#dashboard). When changing agent threads, check [work conversations](../architecture/contracts.md#work-conversations) and [browser chart presentation](../architecture/contracts.md#browser-chart-presentation).
