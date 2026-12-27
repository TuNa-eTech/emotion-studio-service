---
title: Keep the payment sandbox editor in the process group its supervisor stops
author: Tu_SE
date: 2026-12-27
branch: TuNa-eTech/polar-dev-sandbox
id: l-e70a4979
scope: repo
status: active
src: agent
touches:
  - config/dev.ts
  - scripts/dev-sandbox.ts
  - scripts/lib/sandbox-runtime.ts
---

## Decided
Run the sandbox editor directly as a debug build because the supervisor must stop the editor, API and listener together before removing temporary credentials.

## Tried and ruled out
The hot reload watcher left a live editor with a dead backend after Ctrl+C because it started the app in a separate process group. Distinct ports also failed to isolate Vite runs because its command lock is per cache and mode.

## Watch out
One fast terminal exit stopped the editor and released all five ports but left a private credentials file behind. Pass secrets through a named pipe instead because terminal teardown can outpace async cleanup.

On macOS the liveness probe can fail with EPERM just after TERM while a process group is being reaped. Treat it as potentially alive and finish bounded cleanup. Verify early interruption and Ctrl+C with the editor open.

In the code: scripts/dev-sandbox.ts runs cargo run --locked -p emotion-studio. scripts/lib/sandbox-runtime.ts owns process groups. config/dev.ts isolates the Vite cache.
