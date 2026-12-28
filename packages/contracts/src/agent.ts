import { z } from "zod";
import { Id, Timestamp } from "./common.ts";
import { AiQuota } from "./credits.ts";

export const AGENT_MAX_RETRY_MS = 60_000;
export const AGENT_MAX_TOOLS = 32;
export const AGENT_MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_PICTURE_BYTES = 2 * 1024 * 1024;
const MAX_MODEL_TOKENS = 10_000_000;
const MAX_MESSAGES = 600;
const MAX_PICTURES = 24;

const count = z.int().nonnegative();
export const AgentEffort = z.enum(["low", "medium", "high"]);
export const AgentFeature = z.enum(["chat", "dna", "brand"]);
const model = z.string().regex(/^[a-z0-9-]{1,40}$/);
export const AgentModel = z.object({
  id: model,
  name: z.string().trim().min(1).max(100),
  isDefault: z.boolean(),
  vision: z.boolean(),
  contextTokens: z.int().positive().max(MAX_MODEL_TOKENS),
  maxOutputTokens: z.int().positive().max(MAX_MODEL_TOKENS),
  efforts: z.array(AgentEffort).max(3),
  defaultEffort: AgentEffort.nullable(),
  ceilingCredits: z.int().positive().max(1e9),
});
export const AgentModels = z.object({
  status: z.enum(["ready", "plan_required", "trial_disabled", "paused"]),
  models: z.array(AgentModel),
  quota: AiQuota.extend({ kind: z.literal("chat") }).nullable(),
});
export const OpenTurn = z.strictObject({
  requestKey: Id,
  model,
  effort: AgentEffort.nullable(),
  feature: AgentFeature,
});
export const AgentTurn = OpenTurn.omit({ requestKey: true }).extend({
  id: Id,
  status: z.enum(["open", "closing", "settled"]),
  ceilingCredits: count,
  heldCredits: count,
  usedCredits: count,
  chargedCredits: count.nullable(),
  calls: count,
  estimated: z.boolean(),
  createdAt: Timestamp,
  expiresAt: Timestamp,
});
export const FinishTurn = z.strictObject({ outcome: z.enum(["completed", "stopped", "failed"]) });
const name = z.string().min(1);
const toolCall = z.looseObject({
  id: name,
  type: z.literal("function"),
  function: z.looseObject({ name, arguments: z.string() }),
});
export const AssistantMessage = z.looseObject({
  role: z.literal("assistant"),
  content: z.string().nullable(),
  tool_calls: z.array(toolCall).max(AGENT_MAX_TOOLS).optional(),
});
const picture = z.strictObject({
  type: z.literal("image_url"),
  image_url: z.strictObject({
    url: z.string().refine((value) => {
      const match = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
      if (!match) return false;
      const b = match[1]!;
      return (
        b.length % 4 === 0 && (b.length * 3) / 4 - (b.endsWith("==") ? 2 : b.endsWith("=") ? 1 : 0) <= MAX_PICTURE_BYTES
      );
    }),
  }),
});
const part = z.union([picture, z.strictObject({ type: z.literal("text"), text: z.string() })]);
export const AgentMessage = z.discriminatedUnion("role", [
  z.strictObject({ role: z.literal("system"), content: z.string() }),
  z.strictObject({ role: z.literal("user"), content: z.union([z.string(), z.array(part).min(1)]) }),
  AssistantMessage,
  z.strictObject({ role: z.literal("tool"), tool_call_id: name, content: z.string() }),
]);
export const AgentCall = z
  .strictObject({
    messages: z.array(AgentMessage).min(1).max(MAX_MESSAGES),
    tools: z
      .array(
        z.strictObject({
          type: z.literal("function"),
          function: z.strictObject({
            name,
            description: z.string().optional(),
            parameters: z.record(z.string(), z.unknown()).optional(),
            strict: z.boolean().optional(),
          }),
        }),
      )
      .max(AGENT_MAX_TOOLS)
      .default([]),
    toolChoice: z.enum(["auto", "none"]).default("auto"),
  })
  .refine(({ messages }) => {
    const pending = new Set<string>();
    let images = 0;
    for (const m of messages) {
      if (m.role === "tool") {
        if (!pending.delete(m.tool_call_id)) return false;
        continue;
      }
      if (pending.size) return false;
      if (m.role === "assistant")
        for (const t of m.tool_calls ?? []) {
          if (pending.has(t.id)) return false;
          pending.add(t.id);
        }
      if (Array.isArray(m.content)) images += m.content.filter((p) => p.type === "image_url").length;
    }
    return images <= MAX_PICTURES && !pending.size;
  });
export const AgentCallStatus = z.object({
  key: Id,
  status: z.enum(["running", "done", "failed"]),
  billed: z.boolean(),
  turn: AgentTurn,
});
export const AgentUsage = z.object({
  inputTokens: count,
  cachedTokens: count,
  outputTokens: count,
  estimated: z.boolean(),
});
export const AgentFailure = z.object({
  code: z.enum(["provider_busy", "provider_failed", "provider_timeout", "context_too_long", "filtered", "closed"]),
  message: z.string(),
  retryAfterMs: count.max(AGENT_MAX_RETRY_MS).optional(),
});
export const AgentDone = z.object({
  message: AssistantMessage,
  finish: z.enum(["stop", "tool_calls", "length", "filtered"]),
  usage: AgentUsage,
  turn: AgentTurn,
});
const piece = z.object({ text: z.string() });
export const AgentEvent = z.discriminatedUnion("event", [
  z.object({ event: z.literal("text"), data: piece }),
  z.object({ event: z.literal("thinking"), data: piece }),
  z.object({ event: z.literal("tool"), data: z.object({ index: count, name: z.string(), chars: count }) }),
  z.object({ event: z.literal("done"), data: AgentDone }),
  z.object({
    event: z.literal("error"),
    data: z.object({ error: AgentFailure, billed: z.boolean(), turn: AgentTurn }),
  }),
]);
export type AgentEffort = z.infer<typeof AgentEffort>;
export type AgentFeature = z.infer<typeof AgentFeature>;
export type AgentModel = z.infer<typeof AgentModel>;
export type AgentModels = z.infer<typeof AgentModels>;
export type OpenTurn = z.infer<typeof OpenTurn>;
export type AgentTurn = z.infer<typeof AgentTurn>;
export type FinishTurn = z.infer<typeof FinishTurn>;
export type AssistantMessage = z.infer<typeof AssistantMessage>;
export type AgentMessage = z.infer<typeof AgentMessage>;
export type AgentCall = z.infer<typeof AgentCall>;
export type AgentCallStatus = z.infer<typeof AgentCallStatus>;
export type AgentUsage = z.infer<typeof AgentUsage>;
export type AgentFailure = z.infer<typeof AgentFailure>;
export type AgentDone = z.infer<typeof AgentDone>;
export type AgentEvent = z.infer<typeof AgentEvent>;
