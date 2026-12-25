---
title: "Settle credits with insert-select, because raw parameterised SQL breaks inside a D1 batch"
author: Tu_SE
date: 2026-12-25
branch: feature/credits-ai-jobs
cost: { minutes: 5, tokens: 93011 }
id: l-5860bc3e
scope: repo
status: active
src: agent
touches:
  - ".editorconfig"
  - ".github/workflows/ci.yml"
  - ".github/workflows/deploy.yml"
  - ".nvmrc"
  - README.md
  - apps/api/.dev.vars.example
  - apps/api/cloudflare.config.ts
  - apps/api/drizzle.config.ts
  - apps/api/migrations/0000_init.sql
  - apps/api/migrations/meta/0000_snapshot.json
---

## Decided
Credit balance, ledger row and job status change in one D1 batch, each guarded by the same job-status condition, with the status change last. A late result then cannot charge a job staff already refunded.

## Tried and ruled out
Raw SQL with parameters typechecked but failed at runtime inside a batch: "Cannot read properties of undefined (reading 'bind')". The insert-select builder works.

## Watch out
- The insert-select lists values in schema column order, so adding a ledger column means updating that SELECT too.
- Tests in one file share a database, so the periodic sweep also resends jobs left by earlier tests. Count calls for the test's own job only.
- In the code: `settleStatements` in apps/api/src/services/credits.ts, `settle` and `sweepJobs` in apps/api/src/services/ai-jobs.ts; seen with drizzle-orm 0.45.4.
