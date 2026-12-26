import { type ConnectionCheck, ModelName } from "@app-hub/contracts";
import { json, record } from "./bounded-json.ts";

/** `GET /models` theo chuẩn OpenAI. Không theo chuyển hướng vì khóa nằm trong header. */
export async function listModels(
  baseUrl: string,
  apiKey: string,
  transport: typeof fetch = fetch,
): Promise<ConnectionCheck> {
  let httpStatus: number | null = null;
  try {
    const response = await transport(baseUrl + "/models", {
      headers: { Authorization: "Bearer " + apiKey },
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    httpStatus = response.status;
    if (!response.ok) {
      await response.body?.cancel();
      const status =
        httpStatus === 401 || httpStatus === 403
          ? "denied"
          : httpStatus === 404 || httpStatus === 405
            ? "unlisted"
            : "failed";
      return { status, httpStatus, models: [] };
    }
    const { data } = await json(response, 4 * 1024 * 1024);
    if (!Array.isArray(data)) return { status: "unlisted", httpStatus, models: [] };
    const names = data.flatMap((item) => ModelName.safeParse(record(item).id).data ?? []);
    return { status: "ok", httpStatus, models: [...new Set(names)].sort().slice(0, 1000) };
  } catch {
    return { status: "failed", httpStatus, models: [] };
  }
}
