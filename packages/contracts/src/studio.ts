import { AgentModel } from "./agent.ts";
import { z } from "zod";
import { AiAssetRole, AiRequest, AspectRatio, GenerationCapability, Quality, Reason, Resolution } from "./ai.ts";
import { Id, Timestamp } from "./common.ts";
import { ModelMapping } from "./mapping.ts";
import { providerUrl } from "./providers.ts";

const Positive = z.int().positive();
const Amount = z.int().nonnegative();
const Percent = Amount.max(100);
const Capability = z.union([
  GenerationCapability,
  z.enum(["speech.generate.v1", "dialogue.generate.v1", "sound.generate.v1", "music.generate.v1"]),
]);
export const CatalogItem = z.strictObject({
  capability: Capability,
  quality: Quality,
  isDefault: z.boolean(),
  aspectRatios: z.array(AspectRatio).max(32),
  resolutions: z.array(Resolution).max(32),
  durationsMs: z.array(Positive.max(600_000)).max(60),
  maxReferences: Amount.max(16),
  roles: z.array(AiAssetRole).max(5),
  allowAudio: z.boolean(),
  maxCount: Positive.max(16),
});
export type CatalogItem = z.infer<typeof CatalogItem>;
export const AiCatalog = z.object({ items: z.array(CatalogItem) }).meta({ id: "AiCatalog" });
export type AiCatalog = z.infer<typeof AiCatalog>;

export const PlannedAsset = z.strictObject({
  role: AiAssetRole,
  mimeType: z.enum(["image/png", "image/jpeg", "video/mp4"]),
  sizeBytes: Positive.max(64 * 1024 * 1024),
  durationMs: Positive.max(60_000).nullable().optional(),
  width: Positive.optional(),
  height: Positive.optional(),
  hasAudio: z.boolean().optional(),
});
export type PlannedAsset = z.infer<typeof PlannedAsset>;
export const QuoteInput = z
  .strictObject({
    request: AiRequest,
    requestKey: Id.optional(),
    preflight: z.boolean().optional(),
    plannedAssets: z.array(PlannedAsset).max(16).optional(),
  })
  .refine((q) => !q.plannedAssets || q.preflight, "Chỉ mô tả tệp khi ước tính")
  .meta({ id: "QuoteInput" });
export type QuoteInput = z.infer<typeof QuoteInput>;
export const AiQuote = z
  .object({
    quoteId: Id,
    requiredCredits: Positive,
    availableCredits: Amount,
    quality: Quality,
    refundPercent: Percent,
    expiresAt: Timestamp,
    preflight: z.boolean(),
  })
  .meta({ id: "AiQuote" });
export type AiQuote = z.infer<typeof AiQuote>;

export const StudioProvider = z.enum(["simulated", "vilao", "runway", "custom"]);
export type StudioProvider = z.infer<typeof StudioProvider>;
const Label = z.string().trim().min(1).max(80);
const Secret = z
  .string()
  .trim()
  .min(8)
  .max(4096)
  .regex(/^[!-~]+$/);
const BaseUrl = z
  .string()
  .trim()
  .max(300)
  .refine((v) => !!providerUrl(v), "URL phải là địa chỉ gốc dạng https, ví dụ https://api.example.com/v1");
export const NewConnection = z
  .strictObject({
    provider: StudioProvider,
    label: Label,
    /** Chỉ dùng cho `custom`. Không đổi được sau khi tạo vì khóa đã nhập chỉ dành cho địa chỉ này. */
    baseUrl: BaseUrl.optional(),
    secret: Secret.optional(),
    reason: Reason,
  })
  .refine((v) => (v.provider === "custom") === !!v.baseUrl, "Nhập URL khi tự khai báo API, bỏ trống với loại có sẵn");
export type NewConnection = z.infer<typeof NewConnection>;
export const ChangeConnection = z
  .strictObject({
    revision: Positive,
    label: Label.optional(),
    enabled: z.boolean().optional(),
    secret: Secret.optional(),
    reason: Reason,
  })
  .refine((v) => !!v.secret || !!v.label || v.enabled !== undefined, "Thiếu thay đổi");
export type ChangeConnection = z.infer<typeof ChangeConnection>;
export const Connection = z.object({
  id: Id,
  provider: StudioProvider,
  label: Label,
  /** Địa chỉ thật sự được gọi. null với kết nối mô phỏng. */
  baseUrl: z.string().nullable(),
  environment: z.string(),
  enabled: z.boolean(),
  revision: Positive,
  fingerprint: z.string().nullable(),
  changedAt: Timestamp,
  verification: z.enum(["simulated", "unverified"]),
});
export type Connection = z.infer<typeof Connection>;
/** `unlisted`: máy chủ có trả lời nhưng không cung cấp danh sách model, nên chưa xác nhận được khóa. */
export const ConnectionCheck = z.object({
  status: z.enum(["ok", "denied", "unlisted", "failed"]),
  httpStatus: z.int().nullable(),
  models: z.array(z.string()),
});
export type ConnectionCheck = z.infer<typeof ConnectionCheck>;

export const PriceFormula = z
  .strictObject({
    method: z.enum(["margin", "markup"]),
    basisPoints: Amount.max(100_000),
  })
  .refine((v) => v.method !== "margin" || v.basisPoints < 10_000, "Biên phải dưới 100%");
export type PriceFormula = z.infer<typeof PriceFormula>;
export const PriceRule = z.strictObject({
  unit: z.enum(["request", "image", "input_ms", "output_ms", "extension_ms", "character"]),
  per: Positive.max(1_000_000),
  costMicros: Amount.nullable(),
  manualCredits: Positive.nullable(),
  formula: PriceFormula.nullable(),
  /** Giá niêm yết bằng VND, khi có thì `costMicros` là số quy đổi theo tỷ giá của danh mục. */
  costVnd: Amount.max(1_000_000_000).optional(),
});
export type PriceRule = z.infer<typeof PriceRule>;
/** Làm tròn lên để giá vốn không bị tính thiếu. */
export const vndToMicros = (vnd: number, vndPerUsd: number) => Math.ceil((vnd * 1_000_000) / vndPerUsd);
export const ModelName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,199}$/, "Tên model không hợp lệ");
export const StudioModel = CatalogItem.extend({
  enabled: z.boolean(),
  providerAccountId: Id,
  model: ModelName,
  /** Bỏ trống với Runway, mô phỏng và model có bộ xử lý viết riêng. */
  mapping: ModelMapping.optional(),
  evidence: z.string().trim().max(500),
  price: PriceRule,
  refundPercent: Percent.nullable(),
});
export type StudioModel = z.infer<typeof StudioModel>;
/** Cho phép gửi yêu cầu tính phí bằng một model của một kết nối, cho một mục đích, theo đúng một cách gọi. */
export const AgentCalling = z.strictObject({
  outputField: z.enum(["max_tokens", "max_completion_tokens"]).default("max_tokens"),
  reasoningEffort: z.boolean().default(false),
  includeUsage: z.boolean().default(true),
  returnReasoning: z.boolean().default(false),
});
export type AgentCalling = z.infer<typeof AgentCalling>;
export function callingKey(c: AgentCalling) {
  return JSON.stringify([c.outputField, c.reasoningEffort, c.includeUsage, c.returnReasoning]);
}
export const ModelApproval = z.object({
  providerAccountId: Id,
  model: ModelName,
  capability: z.union([Capability, z.literal("agent.chat.v1")]),
  /** Kết quả của `callingKey` với Emotion, `mappingKey` với media. */
  mapping: z.string(),
  actor: z.string(),
  createdAt: Timestamp,
});
export type ModelApproval = z.infer<typeof ModelApproval>;
export const ApproveModel = z.strictObject({
  providerAccountId: Id,
  model: ModelName,
  capability: z.union([Capability, z.literal("agent.chat.v1")]),
  mapping: ModelMapping.optional(),
  calling: AgentCalling.optional(),
  approved: z.boolean(),
  reason: Reason,
});
export type ApproveModel = z.infer<typeof ApproveModel>;
export const AudienceLookup = z.strictObject({ email: z.email() });
export const AudienceUser = z.strictObject({ userId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) });
export const StudioAudience = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("all") }),
  z.strictObject({
    mode: z.literal("selected"),
    userIds: z.array(AudienceUser.shape.userId).max(100)
      .refine((ids) => new Set(ids).size === ids.length, "Mã người dùng bị trùng"),
  }),
]);
export const StudioCatalog = z.strictObject({
  audience: StudioAudience.optional(),
  enabled: z.boolean(),
  creditsPerUsd: Positive.max(1_000_000_000),
  formula: PriceFormula,
  providerRefunds: z.array(z.strictObject({ providerAccountId: Id, percent: Percent })).max(64),
  models: z.array(StudioModel).max(128),
  /** Tỷ giá người quản trị nhập, dùng cho các giá vốn niêm yết bằng VND. */
  vndPerUsd: Positive.min(1000).max(1_000_000).optional(),
}).refine(
  (c) =>
    c.models.every(
      ({ price }) =>
        price.costVnd === undefined ||
        (!!c.vndPerUsd && price.costMicros === vndToMicros(price.costVnd, c.vndPerUsd)),
    ),
  "Giá vốn VND không khớp tỷ giá",
);
export type StudioCatalog = z.infer<typeof StudioCatalog>;
const micros = Amount.max(1_000_000_000);
export const AgentModelSettings = AgentModel.extend({
  enabled: z.boolean(),
  providerAccountId: Id,
  model: ModelName,
  calling: AgentCalling.prefault({}),
  evidence: StudioModel.shape.evidence,
  price: z.strictObject({
    inputMicros: micros,
    cachedMicros: micros,
    outputMicros: micros,
    inputVnd: micros.optional(),
    cachedVnd: micros.optional(),
    outputVnd: micros.optional(),
  }),
}).strict();
export type AgentModelSettings = z.infer<typeof AgentModelSettings>;
export const AgentSettings = z.strictObject({
  enabled: z.boolean(),
  audience: StudioAudience,
  dailyMicros: Amount,
  maxOpenTurns: Positive.max(100).default(3),
  formula: PriceFormula.nullable(),
  vndPerUsd: Positive.min(1000).max(1_000_000).optional(),
  models: z.array(AgentModelSettings).max(16),
}).refine(
  (c) => c.models.every(({ price }) =>
    (["input", "cached", "output"] as const).every((key) => {
      const vnd = price[`${key}Vnd`];
      return vnd === undefined || (!!c.vndPerUsd && price[`${key}Micros`] === vndToMicros(vnd, c.vndPerUsd));
    }),
  ),
  "Giá quy đổi không khớp tỷ giá",
);
export type AgentSettings = z.infer<typeof AgentSettings>;
export const TrialPolicy = z.strictObject({
  enabled: z.boolean(),
  credits: Positive.max(1_000_000_000),
  limits: z.strictObject({
    image: Amount.max(1_000_000),
    video: Amount.max(1_000_000),
    audio: Amount.max(1_000_000),
    chat: Amount.max(1_000_000).default(0).optional(),
  }),
});
export type TrialPolicy = z.infer<typeof TrialPolicy>;
export const StudioSettings = z.discriminatedUnion("scope", [
  z.strictObject({ scope: z.literal("catalog"), value: StudioCatalog }),
  z.strictObject({ scope: z.literal("agent"), value: AgentSettings }),
  z.strictObject({ scope: z.literal("trial"), value: TrialPolicy }),
]);
export type StudioSettings = z.infer<typeof StudioSettings>;
export const StudioScope = z.enum(["catalog", "trial", "agent"]);
export type StudioScope = z.infer<typeof StudioScope>;
export const StudioVersion = z.object({
  id: Id,
  revision: Positive,
  actor: z.string(),
  createdAt: Timestamp,
  reason: Reason,
  settings: StudioSettings,
  published: z.boolean(),
});
export type StudioVersion = z.infer<typeof StudioVersion>;
export const StudioState = z.object({
  settings: StudioSettings,
  revision: Amount,
  draft: StudioVersion.nullable(),
  published: StudioVersion.nullable(),
});
export const SaveStudioDraft = z.strictObject({ revision: Amount, reason: Reason, settings: StudioSettings });
export const PublishStudio = z.strictObject({ revision: Positive, reason: Reason, version: Id });
export const PreviewPrice = z.strictObject({ catalog: StudioCatalog, index: Amount, units: Positive.max(10_000_000) });
export const PricePreview = z.object({
  credits: Positive,
  estimatedMicros: Amount.nullable(),
  suggestedCredits: Amount.nullable(),
  profitMicros: z.int().nullable(),
  refundPercent: Percent,
  refundCredits: Amount,
  riskCredits: Amount,
  priceSource: z.enum(["manual", "model", "default"]),
  refundSource: z.enum(["model", "provider", "default"]),
});
export type PricePreview = z.infer<typeof PricePreview>;
export const CreditPage = z.object({
  before: Id.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
export const WalletReport = z.object({
  next: Id.nullable(),
  accounts: Amount,
  balance: Amount,
  ledger: z.int(),
  held: Amount,
  licenses: z.object({ pro: Amount, trial: Amount, active: Amount }),
  entries: Amount,
  eligible: Amount,
  migrated: Amount,
  exceptions: z.array(z.object({ accountId: Id, issues: z.array(z.string()) })),
});
export type WalletReport = z.infer<typeof WalletReport>;
export const StudioAuditEntry = z.object({
  id: Id,
  actor: z.string(),
  action: z.string(),
  subject: z.string(),
  reason: z.string(),
  createdAt: Timestamp,
});
export const StudioPermissions = z.array(z.enum(["view", "edit", "secrets", "publish", "review"]));
export const WalletAuditRequest = z.strictObject({ after: Id.optional(), limit: Positive.max(100).optional() });
export const WalletMigrateRequest = WalletAuditRequest.extend({ apply: z.literal(true), reason: Reason });
