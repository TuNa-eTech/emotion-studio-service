import type { BillingEnvironment, BillingProvider } from "@app-hub/contracts";
import type { Db } from "../../../db/client.ts";
import { readConnection } from "../secrets.ts";
import { dodoGateway } from "./dodo/gateway.ts";
import { polarConfig } from "./polar/config.ts";
import { polarGateway } from "./polar/gateway.ts";
import type { Gateway } from "./types.ts";

/** Tiền thật chỉ đi qua production. Mọi nơi khác chỉ dùng hệ thống thử của cổng. */
export const billingEnvironment = (env: Env): BillingEnvironment => (env.ENVIRONMENT === "production" ? "production" : "sandbox");

/** Một cổng đã cấu hình, hoặc null khi chưa kết nối ở môi trường này. */
export async function loadGateway(env: Env, db: Db, provider: BillingProvider): Promise<Gateway | null> {
  if (provider === "polar") {
    const config = polarConfig(env);
    return config && polarGateway(config);
  }
  const connection = await readConnection(env, db, billingEnvironment(env), provider);
  return connection && dodoGateway(connection);
}

/** Mọi cổng đã kết nối, kể cả cổng không còn bán: gia hạn, hoàn tiền và tranh chấp cũ vẫn phải được xử lý. */
export async function loadGateways(env: Env, db: Db): Promise<Gateway[]> {
  const gateways = await Promise.all([loadGateway(env, db, "polar"), loadGateway(env, db, "dodo")]);
  return gateways.filter((gateway) => gateway !== null);
}
