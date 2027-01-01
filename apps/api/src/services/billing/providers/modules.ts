import type { BillingProvider } from "@app-hub/contracts";
import { dodoModule } from "./dodo/module.ts";
import { polarModule } from "./polar/module.ts";
import type { ProviderModule } from "./types.ts";

/** Thêm cổng mới thì thêm một dòng ở đây và một dòng trong `registry.ts`. */
const modules: Record<BillingProvider, ProviderModule> = { polar: polarModule, dodo: dodoModule };
export const moduleOf = (provider: BillingProvider) => modules[provider];
export const providerName = (provider: BillingProvider) => modules[provider].name;
