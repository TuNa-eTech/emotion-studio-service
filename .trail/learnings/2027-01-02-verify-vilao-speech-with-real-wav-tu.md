---
title: Verify ViLao speech with real WAV output and check available slots separately from the wallet
author: Tu_SE
date: 2027-01-02
branch: fix/voice-service-014
id: l-daae861b
scope: repo
status: active
src: agent
touches:
  - apps/api/src/ai/media-provider.ts
  - apps/api/src/db/schema/media.ts
  - apps/api/src/services/media-worker.ts
  - apps/api/src/services/settlement.ts
  - apps/api/test/media-flow.test.ts
  - apps/api/test/media-provider.test.ts
  - apps/cms/src/components/ai/add-model.tsx
  - apps/cms/src/components/ai/trial-run.tsx
  - docs/ai-media.md
---

## Decided
Prefer a directly subscribed speech model. Keep provider costs separate from the user's credit settlement when synchronous speech returns no file and the quote promises a full refund.

## Tried and ruled out
The model list included tts but the Speech API rejected that name with a model-specific subscription error. On the same connection eleven_v4_high produced valid Vietnamese WAV, then a 504 after 115 seconds in a batch. eleven_v4 passed a multi-voice batch check. A single successful sample is insufficient to pick the default.

## Watch out
In the code:
- apps/api/src/services/settlement.ts and apps/api/src/services/media-worker.ts must agree on when a call closes. Ten failed jobs with credits released still occupied all ten slots until the scheduled sweep on the older deployment.
- When a CMS request returns 1101, read the saved revision or job state before taking further action. A draft was already saved in a real incident despite the error. Do not repeat a paid provider call.
