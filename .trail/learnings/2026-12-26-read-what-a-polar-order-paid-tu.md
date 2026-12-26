---
title: "Read what a Polar order paid for from the order itself, and take dispute losses from the dispute"
author: Tu_SE
date: 2026-12-26
branch: TuNa-eTech/ai-polar-26
cost: { minutes: 3, tokens: 12952 }
id: l-12d58d9f
scope: repo
status: active
src: agent
touches:
  - apps/api/.dev.vars.example
  - apps/api/cloudflare.config.ts
  - apps/api/migrations/0002_absent_overlord.sql
  - apps/api/migrations/meta/0002_snapshot.json
  - apps/api/migrations/meta/_journal.json
  - apps/api/package.json
  - apps/api/src/db/schema/billing.ts
  - apps/api/src/db/schema/index.ts
  - apps/api/src/index.ts
  - apps/api/src/lib/errors.ts
---

## Decided
Grant Pro for the period written on the order's own lines, never for the subscription's current period. Treat a zero fee on a paid order as "not known yet". Work out credits to take back after a lost dispute from the dispute, not from the order.

Why: recorded in the Polar sandbox on 2026-12-26. The subscription moves to its next period about 15 minutes before the renewal order exists. The fee arrives a few seconds after the order is paid. A lost dispute leaves the order "paid" with nothing refunded.

## Tried and ruled out
- Trusting the SDK's list of known events: it does not know disputes although Polar sends them, so lost disputes would vanish silently.
- A newer SDK: it needs Node 24 and this repo is on Node 22.
- Taking spent credits from another purchase after a refund: staff decide instead.

## Watch out
Renewal orders have no checkout id. They match only through the reference we put in the checkout's metadata, so do not remove it.
Polar appends a customer session token to the return address after payment or the portal. Never log full return addresses.

In the code: `apps/api/src/services/billing/apply.ts` (`paidPeriod`, `knownFee`, `returnedCents`), `apps/api/src/services/billing/inbox.ts`, `apps/api/test/fixtures/polar-events.ts`. The SDK stays at `@polar-sh/sdk` 1.0.2.
