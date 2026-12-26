---
title: Keep landing sign-in in English and separate from desktop approval
author: Tu_SE
date: 2026-12-26
branch: main
id: l-f8a97d38
scope: repo
status: active
src: agent
touches:
  - apps/landing/src/layouts/Base.astro
  - apps/landing/src/pages/device.astro
---

## Decided
The owner explicitly chose English for the sign-in UI because the public landing page and existing desktop sign-in form are in English. This is a scoped exception to the repository's general Vietnamese copy convention.

## Tried and ruled out
Linking the header to desktop approval would require an app-issued code. Visitors need to be able to sign in before installing the desktop app, so the two entry points share identity verification but only the device page handles device codes.

## Watch out
Do not call the auth API on every page view because the public site serves static HTML. The expiry hint is only for the button label. Check the server session when the dialog opens and still require explicit approval on the device page.

In the code: apps/landing/src/components/Account.astro, apps/landing/src/lib/auth.ts, apps/landing/src/pages/device.astro.
