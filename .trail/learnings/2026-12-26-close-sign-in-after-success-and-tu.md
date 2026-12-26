---
title: Close sign-in after success and show sign-out only when the visitor opens Account
author: Tu_SE
date: 2026-12-26
branch: main
id: l-4021c1a1
scope: repo
status: active
src: agent
touches:
  - apps/landing/src/components/Account.astro
  - apps/landing/src/lib/auth.ts
---

## Decided
After trying the live landing page, the owner asked to avoid presenting Sign out immediately after signing in because it interrupts the task the visitor came for. Close the dialog and let the Account label confirm the change.

## Tried and ruled out
Using the same success action for an existing session and a fresh sign-in opened the account view in both cases. The session response alone cannot distinguish those intentions.

## Watch out
The desktop flow must still ask for approval even after a fresh web login. In the code: apps/landing/src/components/Account.astro chooses what to show on open, apps/landing/src/lib/auth.ts shares the session check, and apps/api/test/landing-sign-in.playwright.js covers the two interactions.
