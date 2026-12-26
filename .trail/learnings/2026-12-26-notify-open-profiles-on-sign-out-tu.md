---
title: Notify open profiles on sign-out even when the browser has lost the session hint
author: Tu_SE
date: 2026-12-26
branch: main
id: l-da7637f1
scope: repo
status: active
src: agent
touches:
  - apps/landing/src/lib/auth.ts
  - apps/api/test/landing-sign-in.playwright.js
---

## Decided
Notify other profile tabs after the API confirms sign-out because the session cookie can still be valid when the browser has no saved expiry. Clear the private fields and cancel any pending read as soon as the signal arrives.

## Tried and ruled out
Relying on storage changes alone left a signed-in profile on screen after another tab signed out. Removing a key that was already missing did not emit a storage event.

## Watch out
The expiry only controls the header label. Keep personal data out of the notification and recheck the cookie when restoring a page from history.

In the code: apps/landing/src/lib/auth.ts sends a BroadcastChannel signal. apps/landing/src/lib/profile.ts clears the fields. apps/api/test/landing-sign-in.playwright.js reproduces the missing hint with two tabs.
