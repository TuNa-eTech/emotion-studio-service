import { admin } from "./helpers.ts";

/** Chỉ dùng với bản đã nối CMS của core. Dữ liệu cục bộ, không nhập khóa. */
export async function publishFixture(slug: string, speech = false) {
  const path = "/apps/" + slug + "/ai";
  const reason = "Kiểm thử giao tệp";
  const { id } = await admin<{ id: string }>(
    "POST",
    path + "/connections",
    {
      label: "Kiểm thử",
      provider: "simulated",
      reason,
    },
    201,
  );
  const model = {
    capability: speech ? "speech.generate.v1" : "image.generate.v1",
    quality: "Standard",
    isDefault: true,
    roles: [],
    allowAudio: false,
    maxCount: 1,
    maxReferences: 0,
    aspectRatios: [],
    resolutions: [],
    durationsMs: [],
    enabled: true,
    providerAccountId: id,
    model: "fixture",
    evidence: reason,
    refundPercent: null,
    price: { unit: "request", per: 1, costMicros: 27000, manualCredits: 320000, formula: null },
  };
  const settings = {
    scope: "catalog",
    value: {
      enabled: true,
      creditsPerUsd: 200000,
      formula: { method: "margin", basisPoints: 2000 },
      providerRefunds: [],
      models: [model],
    },
  };
  await publish(slug, settings);
}

export async function publish(slug: string, settings: { scope: string; value: object }) {
  const path = "/apps/" + slug + "/ai/settings/" + settings.scope;
  const reason = "Kiểm thử tích hợp";
  type State = { revision: number; draft: { id: string } };
  const { revision } = await admin<State>("GET", path);
  const next = await admin<State>("PUT", path, { reason, settings, revision });
  await admin("POST", path + "/publish", { revision: next.revision, version: next.draft.id, reason });
}
