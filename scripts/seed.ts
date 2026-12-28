/** `pnpm db:seed`: nạp dữ liệu mẫu vào database local. Chạy lại nhiều lần không sao. */
import { environmentFor } from "../config/environments.ts";
import { APP, createHub, seed, TESTER } from "./lib/hub.ts";
import { isUp, withServers } from "./lib/servers.ts";

const environment = environmentFor("development");
const urls = { api: environment.apiOrigin, cms: environment.cmsOrigin };
async function run() {
  const hub = createHub(environment);
  const token = await seed(hub, new TextEncoder().encode("File cài đặt mẫu, không chạy được.\n"));
  const root = "/apps/" + APP + "/ai";
  const path = root + "/settings/agent";
  const state = await hub.admin<{ revision: number; published: unknown }>("GET", path);
  if (!state.published && !state.revision) {
    const reason = "Thử Emotion trên máy cục bộ";
    const connections = await hub.admin<{ id: string; enabled: boolean; provider: string }[]>(
      "GET",
      root + "/connections",
    );
    const account =
      connections.find((a) => a.enabled && a.provider === "simulated") ??
      (await hub.admin<{ id: string }>("POST", root + "/connections", {
        provider: "simulated",
        label: "Emotion " + crypto.randomUUID().slice(0, 8),
        reason,
      }));
    const settings = {
      scope: "agent",
      value: {
        enabled: true,
        audience: { mode: "all" },
        dailyMicros: 10000000,
        formula: null,
        models: [
          {
            id: "emotion-1",
            name: "Emotion 1",
            isDefault: true,
            vision: true,
            contextTokens: 200000,
            maxOutputTokens: 16000,
            efforts: ["low", "medium", "high"],
            defaultEffort: "medium",
            ceilingCredits: 10000,
            enabled: true,
            providerAccountId: account.id,
            model: "simulated",
            evidence: "Mô phỏng",
            price: { inputMicros: 100000, cachedMicros: 10000, outputMicros: 500000 },
          },
        ],
      },
    };
    const saved = await hub.admin<{ revision: number; draft: { id: string } }>("PUT", path, {
      settings,
      revision: 0,
      reason,
    });
    await hub.admin("POST", path + "/publish", { revision: saved.revision, version: saved.draft.id, reason });
  }
  return token;
}

// `pnpm dev` đang chạy thì dùng luôn; chưa chạy thì tự bật rồi tắt.
const running = await isUp(`${urls.cms}/api/me`);
const token = running ? await run() : await withServers(urls, {}, run);

console.log(`Đã có dữ liệu mẫu. Người dùng: ${TESTER}, mã đăng nhập: 000000\nBearer token: ${token}`);
