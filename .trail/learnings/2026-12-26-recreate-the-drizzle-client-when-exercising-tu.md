---
title: Recreate the Drizzle client when exercising two schema versions in one migration test
author: Tu_SE
date: 2026-12-26
branch: TuNa-eTech/ai-core-26
id: l-c057a8ae
scope: repo
status: active
src: agent
touches:
  - apps/api/cloudflare.config.ts
  - apps/api/migrations/meta/_journal.json
  - apps/api/src/ai/pricing.ts
  - apps/api/src/ai/provider.ts
  - apps/api/src/db/schema/ai.ts
  - apps/api/src/db/schema/credits.ts
  - apps/api/src/db/schema/index.ts
  - apps/api/src/index.ts
  - apps/api/src/lib/errors.ts
  - apps/api/src/routes/admin/accounts.ts
---

## Decided
Use the same local D1 binding across the upgrade but create a fresh Drizzle client immediately after applying the new migrations. This preserves the fixture while keeping the old column metadata out of post-migration queries.

## Tried and ruled out
Using one Drizzle client for both definitions of a table failed while building a query after the upgrade. The SQLite dialect tried to read replace on an undefined identifier. The same rows and queries passed with a new client.

## Watch out
Keep the old table definitions limited to the test. Replacing the D1 database as well as the client would discard the very jobs and holds being checked.
In the code: apps/api/test/wallet-migration.test.ts, applyD1Migrations and createDb on LEGACY_DB. Reproduced with drizzle-orm 0.45.4.
