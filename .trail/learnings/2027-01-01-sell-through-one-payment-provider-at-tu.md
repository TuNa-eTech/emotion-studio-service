---
title: Sell through one payment provider at a time and keep old ones serving their customers
author: Tu_SE
date: 2027-01-01
branch: feature/payment-providers
cost: { minutes: 1, tokens: 1592 }
id: l-966db3b6
scope: repo
status: active
src: agent
touches:
  - apps/api/src/services/billing/offers.ts
---

## Decided
- The owner wants Dodo Payments for new sales while Polar stays as a module, so sales do not depend on one provider's approval. The selected provider only decides new checkouts. Renewals, refunds, disputes and the portal follow the provider saved on the order.
- The Dodo key is pasted in the CMS and stored encrypted; the Polar key stays a deploy secret. This lets the owner switch without a deploy.
- Clients send the providers they can open. A client that sends nothing only opens Polar, so it is told sales are closed instead of getting a checkout it must refuse.
- Legal pages name the selling provider plus past providers that really have orders, so a provider that never sold is not listed.

## Tried and ruled out
- Renaming the polar* columns: the old API keeps running during a migration, so they hold ids of every provider.
- Trusting Dodo webhook bodies for order: subscriptions, refunds and disputes carry no modified time, so the resource is always read again.

## Watch out
- Keep sales off in production until the selling provider has approved the live account.
- Purchases, renewal, refunds and cancellation were checked against Dodo test mode through reconcile. A webhook with a real Dodo signature has not been received yet.
- Legal pages are static: rebuild the landing after switching provider.
- Changing AI_MASTER_KEY makes the stored Dodo key unreadable; paste it again.

In the code: `apps/api/src/services/billing/offers.ts` (`setActiveProvider`), `apps/api/src/services/billing/providers/dodo/gateway.ts`, `apps/api/src/services/billing/providers-admin.ts`, `apps/landing/src/lib/sellers.ts`
