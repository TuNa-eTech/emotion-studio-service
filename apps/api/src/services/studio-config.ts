import { validateAgent } from "./agent/config.ts";
import { inAudience } from "./studio-audience.ts";
import { inArray } from "drizzle-orm";
import { user } from "../db/schema/index.ts";
import {
  type AiCatalog,
  type AiRequest,
  type CatalogItem,
  type StudioCatalog,
  type StudioModel,
  type StudioScope,
  type StudioProvider,
  callStyles,
  isMapped,
  isVisual,
} from "@app-hub/contracts";
import { preview, unsupported } from "../ai/pricing.ts";
import type { Db } from "../db/client.ts";
import { AppError } from "../lib/errors.ts";
import { connections, loadCredential } from "./connections.ts";
import { approvals, type Approved } from "./model-approvals.ts";
import { media } from "./media-port.ts";
import { appendVersion, published, readVersion } from "./studio-versions.ts";

export { loadCredential };
type ProviderAccount = Awaited<ReturnType<typeof connections>>[number];

function publicItem(model: StudioModel): CatalogItem {
  const {
    capability,
    quality,
    isDefault,
    aspectRatios,
    resolutions,
    durationsMs,
    maxReferences,
    roles,
    allowAudio,
    maxCount,
  } = model;
  return {
    capability,
    quality,
    isDefault,
    aspectRatios,
    resolutions,
    durationsMs,
    maxReferences,
    roles,
    allowAudio,
    maxCount,
  };
}

const includes = <T>(allowed: T[], value: T | undefined) => value === undefined || allowed.includes(value);
export function compatible(model: CatalogItem, request: AiRequest) {
  if (request.capability !== model.capability) return false;
  if (!isVisual(request)) {
    return (
      !("durationMs" in request.input) ||
      !model.durationsMs.length ||
      model.durationsMs.includes(request.input.durationMs)
    );
  }
  const { aspectRatio, resolution, durationMs, count, includeAudio, assets = [] } = request.input;
  return (
    includes(model.aspectRatios, aspectRatio) &&
    includes(model.resolutions, resolution) &&
    includes(model.durationsMs, durationMs) &&
    (count ?? 1) <= model.maxCount &&
    (!includeAudio || model.allowAudio) &&
    assets.length <= model.maxReferences &&
    assets.every((a) => model.roles.includes(a.role))
  );
}

/** Kiểm tra từng tổ hợp được công bố bằng chính bộ kiểm tra của adapter, không gửi yêu cầu ra ngoài. */
function probes(model: StudioModel) {
  const cap = model.capability;
  const text = "Thử",
    voice = "alloy";
  const examples: AiRequest[] = [];
  if (cap === "speech.generate.v1") return [{ capability: cap, input: { text, voice } }] satisfies AiRequest[];
  if (cap === "dialogue.generate.v1")
    return [{ capability: cap, input: { turns: [{ voice, text }] } }] satisfies AiRequest[];
  const durations = model.durationsMs.length ? model.durationsMs : [undefined];
  if (cap === "music.generate.v1" || cap === "sound.generate.v1") {
    for (const d of durations) examples.push({ capability: cap, input: { text, durationMs: d ?? 5000 } });
    return examples;
  }
  const aspects = model.aspectRatios.length ? model.aspectRatios : [undefined];
  const resolutions = model.resolutions.length ? model.resolutions : [undefined];
  const roleSets: CatalogItem["roles"][] = [];
  if (cap === "image.generate.v1" || cap === "video.generate.v1") roleSets.push([]);
  for (const role of model.roles) {
    const roles: CatalogItem["roles"] = role === "last" ? ["first", "last"] : [role];
    if ((cap === "video.edit.v1" || cap === "video.extend.v1") && role !== "source") roles.unshift("source");
    if (roles.length > model.maxReferences) throw unsupported();
    roleSets.push(roles);
    if ((role === "reference" || role === "video_reference") && roles.length < model.maxReferences) {
      roleSets.push([...roles, ...Array.from({ length: model.maxReferences - roles.length }, () => role)]);
    }
  }
  if (!roleSets.length || aspects.length * resolutions.length * durations.length * roleSets.length > 512)
    throw unsupported();
  for (const aspectRatio of aspects)
    for (const resolution of resolutions)
      for (const durationMs of durations) {
        for (const roles of roleSets) {
          const assets = roles.map((role) => ({ role, assetId: "00000000-0000-4000-a000-000000000001" }));
          examples.push({
            capability: cap,
            input: {
              prompt: text,
              quality: model.quality,
              aspectRatio,
              resolution,
              durationMs,
              ...(model.maxCount > 1 && { count: model.maxCount }),
              ...(model.allowAudio && { includeAudio: true }),
              ...(assets.length > 0 && { assets }),
            },
          });
        }
      }
  return examples;
}

function compatibleAdapter(provider: StudioProvider, model: StudioModel) {
  return probes(model).every((request) => media.supportsMedia({ provider, model: model.model, mapping: model.mapping, request }));
}

const purposes: Record<StudioModel["capability"], string> = {
  "image.generate.v1": "tạo ảnh",
  "image.edit.v1": "sửa ảnh",
  "video.generate.v1": "tạo video",
  "video.edit.v1": "sửa video",
  "video.extend.v1": "nối video",
  "speech.generate.v1": "lời đọc",
  "dialogue.generate.v1": "hội thoại",
  "sound.generate.v1": "âm thanh",
  "music.generate.v1": "nhạc",
};
const reject = (m: StudioModel, problem: string) =>
  new AppError("unsupported_options", `${m.model} (${purposes[m.capability]}, ${m.quality}): ${problem}`);

function validateOptions(m: StudioModel) {
  const cap = m.capability,
    unit = m.price.unit;
  const image = cap.startsWith("image."),
    video = cap.startsWith("video.");
  const source = cap === "video.edit.v1" || cap === "video.extend.v1";
  const references = m.roles.some((r) => r === "reference" || r === "video_reference");
  const problems: [boolean, string][] = [
    [m.model.includes("..") || m.model.includes("://"), "tên model không hợp lệ"],
    [!!m.mapping && !callStyles(cap).includes(m.mapping.style), "cách gọi không dùng được cho mục đích này"],
    [!!m.mapping?.fixedDuration && (!video || m.durationsMs.length !== 1), "thời lượng cố định cần đúng một giá trị"],
    [
      new Set(m.roles).size !== m.roles.length ||
        (m.maxReferences > m.roles.length && !references) ||
        (m.maxReferences === 0) !== (m.roles.length === 0) ||
        (cap !== "image.edit.v1" && source !== m.roles.includes("source")) ||
        (m.roles.includes("last") && !m.roles.includes("first")) ||
        (cap === "image.edit.v1" && !m.roles.includes("reference") && !m.roles.includes("source")) ||
        (image && m.roles.some((r) => r !== "reference" && r !== "source")),
      "loại tệp đầu vào hoặc số tệp tối đa chưa hợp lệ",
    ],
    [
      (image && (m.allowAudio || m.durationsMs.length > 0)) ||
        (!image && m.maxCount > 1) ||
        (!video &&
          !image &&
          (m.roles.length > 0 || m.allowAudio || m.aspectRatios.length > 0 || m.resolutions.length > 0)),
      "có tùy chọn không dùng cho mục đích này",
    ],
    [m.maxCount > 1 && unit !== "image", "cho tạo nhiều ảnh thì cần tính giá theo ảnh"],
    [
      (unit === "image" && !image) ||
        (unit === "extension_ms" && cap !== "video.extend.v1") ||
        (unit === "input_ms" && !source) ||
        (unit === "character" && !["speech.generate.v1", "dialogue.generate.v1"].includes(cap)) ||
        (unit === "output_ms" && !video && !["sound.generate.v1", "music.generate.v1"].includes(cap)) ||
        (["request", "image"].includes(unit) && m.price.per !== 1),
      "đơn vị tính giá không hợp với mục đích này",
    ],
    [
      video && (unit === "output_ms" || unit === "extension_ms") && !m.durationsMs.length,
      "tính giá theo thời lượng thì cần chọn ít nhất một thời lượng",
    ],
  ];
  const problem = problems.find(([wrong]) => wrong);
  if (problem) throw reject(m, problem[1]);
}

async function validateCatalog(env: Env, db: Db, appId: string, catalog: StudioCatalog) {
  if (catalog.audience?.mode === "selected" && catalog.audience.userIds.length) {
    const ids = catalog.audience.userIds;
    const found = await db.select({ id: user.id }).from(user).where(inArray(user.id, ids));
    if (found.length !== ids.length) throw new AppError("invalid_state", "Kiểm tra lại mã người dùng trong nhóm thử");
  }
  if (!catalog.enabled) return;
  const rows = await connections(env, db, appId);
  const approved = await approvals(env, db, appId);
  const models = catalog.models.filter((m) => m.enabled);
  const rules = catalog.providerRefunds.map((r) => r.providerAccountId);
  if (!models.length) throw new AppError("invalid_state", "Bật ít nhất một model trước khi mở dịch vụ AI");
  if (new Set(rules).size !== rules.length || rules.some((id) => !rows.some((a) => a.id === id))) throw unsupported();
  for (const model of models) {
    const account = rows.find((a) => a.id === model.providerAccountId && a.enabled);
    if (!account) throw new AppError("invalid_state", `Kết nối của ${model.model} đang tắt hoặc không còn`);
    validateOptions(model);
    if (model.mapping && !isMapped(account.provider, model.model, model.mapping))
      throw reject(model, "kết nối này không dùng cách gọi tự chọn");
    if (!compatibleAdapter(account.provider, model))
      throw reject(model, "có lựa chọn mà nhà cung cấp này chưa hỗ trợ");
    if (model.price.manualCredits === null && model.price.costMicros === null)
      throw reject(model, "chưa có giá vốn hoặc giá bán");
    preview(catalog, model, model.price.per);
    if (!approved(model, account.provider)) throw reject(model, "chưa được duyệt");
    for (const request of probes(model)) {
      const options = models.filter((m) => compatible(m, request));
      const defaults = options.filter((m) => m.isDefault);
      if (
        defaults.length !== 1 ||
        options.filter((m) => m.quality === model.quality).length !== 1 ||
        defaults[0]!.maxReferences < model.maxReferences
      ) {
        throw new AppError(
          "invalid_state",
          `Mục đích ${purposes[model.capability]} cần đúng một model mặc định, và mỗi model một tên chất lượng riêng`,
        );
      }
    }
  }
  for (const providerAccountId of new Set(models.map((m) => m.providerAccountId))) {
    const account = rows.find((a) => a.id === providerAccountId)!;
    await loadCredential(env, db, { appId, providerAccountId, provider: account.provider });
  }
}

export async function publishStudio(
  env: Env,
  db: Db,
  appId: string,
  scope: StudioScope,
  actor: string,
  input: { revision: number; version: string; reason: string },
) {
  const version = await readVersion(db, appId, scope, input.version);
  if (!version.published && version.revision !== input.revision) throw new AppError("conflict", "Bản nháp đã thay đổi");
  if (version.settings.scope === "agent") await validateAgent(env, db, appId, version.settings.value);
  if (version.settings.scope === "catalog") await validateCatalog(env, db, appId, version.settings.value);
  return appendVersion(db, {
    appId,
    actor,
    revision: input.revision,
    settings: version.settings,
    reason: input.reason,
    published: true,
  });
}

export function activeModels(catalog: StudioCatalog, accounts: ProviderAccount[], approved: Approved) {
  if (!catalog.enabled) return [];
  const options = catalog.models.flatMap((model) => {
    const account = accounts.find((a) => a.id === model.providerAccountId);
    if (
      !model.enabled ||
      !account?.enabled ||
      !approved(model, account.provider) ||
      !compatibleAdapter(account.provider, model)
    )
      return [];
    return [{ model, account }];
  });
  return options.filter(
    ({ model }) =>
      model.isDefault ||
      probes(model).every((request) => options.some((o) => o.model.isDefault && compatible(o.model, request))),
  );
}

export async function catalogFor(env: Env, db: Db, appId: string, userId: string): Promise<AiCatalog> {
  const version = await published(db, appId, "catalog");
  if (version?.settings.scope !== "catalog" || !inAudience(version.settings.value, userId)) return { items: [] };
  const options = activeModels(
    version.settings.value,
    await connections(env, db, appId),
    await approvals(env, db, appId),
  );
  return { items: options.map(({ model }) => publicItem(model)) };
}

export async function canSubmit(
  env: Env,
  db: Db,
  input: {
    appId: string;
    providerAccountId: string;
    provider: string;
    model: string;
    capability: string;
  },
) {
  const v = await published(db, input.appId, "catalog");
  if (v?.settings.scope !== "catalog") return false;
  const accounts = await connections(env, db, input.appId);
  return activeModels(v.settings.value, accounts, await approvals(env, db, input.appId)).some(
    ({ account, model }) =>
      account.id === input.providerAccountId &&
      account.provider === input.provider &&
      model.model === input.model &&
      model.capability === input.capability,
  );
}
