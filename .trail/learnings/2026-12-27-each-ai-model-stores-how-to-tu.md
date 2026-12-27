---
title: "Each AI model stores how to call it, and changing that needs a new approval"
author: Tu_SE
date: 2026-12-27
branch: feature/ai-model-mapping
cost: { minutes: 1, tokens: 5687 }
id: l-29e52800
scope: repo
status: active
src: agent
---

## Decided
- Each catalog model can carry its own calling style, size format, quality flag and fixed-duration flag. ViLao is a marketplace, so two sellers of the same kind of model expect different requests. One rule per provider could not serve both.
- The admin picks from a built-in list. The model name only prefills the CMS form. At run time a missing setting means the plain OpenAI format, so saved catalogs never change meaning when the name guesses change.
- Approval is tied to the calling style, because another style is another paid request that nobody has checked.
- Jobs keep the calling style they were accepted with, so a video already submitted can still be looked up after the catalog changes.

## Tried and ruled out
- Free-form JSON mapping in the CMS: a typo would only surface after a paid call, and the reply parsing still needs code.
- Rejecting images whose size differs from the request: sellers often return another size, and rejecting loses an image already paid for. The trial run shows a warning instead.

## Watch out
- Trial runs are real paid calls outside the credit wallet, the daily cap and cost reports. They are only in the audit log.
- Where chat replies put the image is undocumented by ViLao. The parser covers the common places and has only been tested against fake replies.

In the code: packages/contracts/src/mapping.ts, apps/api/src/ai/chat-images.ts, apps/api/src/services/model-trials.ts, column model_approvals.mapping.
