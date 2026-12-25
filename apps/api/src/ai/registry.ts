import type { ProviderId } from "./pricing.ts";
import type { AiProvider } from "./provider.ts";
import { simulated } from "./simulated.ts";

export type Providers = Partial<Record<ProviderId, AiProvider>>;

/** Production không có nhà cung cấp giả lập, để người dùng không mất credit cho kết quả giả. */
export function providersFor(env: Env): Providers {
  return env.ENVIRONMENT === "production" ? {} : { simulated };
}
