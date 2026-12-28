import type { Context } from "hono";
import { requireUser } from "../../auth/user.ts";
import type { AppEnv } from "../../lib/http.ts";
import { requireApp } from "../../services/apps.ts";
import { claimGrants } from "../../services/manual-grants.ts";

/** Lần truy cập đầu sau xác minh nhận đơn chờ của đúng ứng dụng, dù đi từ desktop hay web. */
export async function caller(c: Context<AppEnv>, slug: string) {
  const user = await requireUser(c.env, c.req.raw.headers);
  const app = await requireApp(c.var.db, slug);
  await claimGrants(c.var.db, app.id, user);
  return { user, app };
}

export async function owner(c: Context<AppEnv>, slug: string) {
  const { app, user } = await caller(c, slug);
  return { appId: app.id, userId: user.id };
}
