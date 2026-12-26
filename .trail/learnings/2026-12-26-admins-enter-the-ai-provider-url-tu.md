---
title: Admins enter the AI provider URL and approve models in the CMS; the URL can never change after the key is saved
author: Tu_SE
date: 2026-12-26
branch: feature/ai-provider-setup
id: l-82eddb0b
scope: repo
status: active
src: agent
touches:
  - README.md
  - apps/api/cloudflare.config.ts
  - apps/api/migrations/meta/_journal.json
  - apps/api/src/ai/media-options.ts
  - apps/api/src/ai/media-provider.ts
  - apps/api/src/db/schema/studio.ts
  - apps/api/src/routes/admin/studio.ts
  - apps/api/src/services/admission.ts
  - apps/api/src/services/connections.ts
  - apps/api/src/services/media-budget.ts
---

## Decided
The owner could not find where to enter the URL, model name or purpose, and had typed the URL into the connection name. They chose free URL and model entry for OpenAI-compatible APIs, and chose to approve paid models in the CMS instead of a Cloudflare secret, accepting that anyone with publish rights can open a paid model.
The URL is fixed once a connection exists and is part of the key's encryption context, so nobody can redirect a saved key, even by editing the database.

## Tried and ruled out
Keeping only the two built-in providers with a read-only URL was offered and declined.
The old secret allowlist let a catalog publish successfully while the model silently never appeared in the app. Publishing now fails and names the unapproved model.

## Watch out
The generic OpenAI-compatible path has only been tested with fake responses, never a real paid call.
In the code: packages/contracts/src/providers.ts holds the choices the CMS offers, apps/api/src/ai/media-options.ts decides what is accepted; custom-provider.test.ts keeps them in step. Local vilao or custom connections need AI_MASTER_KEY in apps/api/.dev.vars.
