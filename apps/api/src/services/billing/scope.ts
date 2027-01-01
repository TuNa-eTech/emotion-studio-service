import { and, eq, ne, or, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { billingEnvironment } from "./providers/registry.ts";

/**
 * Dòng thuộc môi trường đang chạy. Với Polar còn phải đúng tổ chức đang cấu hình, vì dữ liệu cũ của tổ chức khác
 * vẫn nằm trong D1. Cổng nhập khóa trong CMS không đổi sang tài khoản khác được khi đã có đơn, nên không cần lọc.
 */
export const inEnvironment = (
  env: Env,
  table: { environment: SQLiteColumn; provider: SQLiteColumn; organizationId: SQLiteColumn },
): SQL | undefined =>
  and(
    eq(table.environment, billingEnvironment(env)),
    or(ne(table.provider, "polar"), eq(table.organizationId, env.POLAR_ORGANIZATION_ID)),
  );
