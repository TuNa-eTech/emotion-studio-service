import { WithReason } from "@app-hub/contracts";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, type ReactNode } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { request, ApiRequestError } from "@/lib/api";

export const Context = createContext({ app: "", edit: false, secrets: false, publish: false, review: false });
export const money = (n: number | null, currency = "USD") =>
  n === null ? "Chưa có" : (n / 100).toFixed(2) + " " + currency.toUpperCase();
export const date = (s: string | null) => (s ? new Date(s).toLocaleString("vi-VN") : "—");
export const number = (n: number) => n.toLocaleString("vi-VN");
export const field =
  "h-10 w-full min-w-0 rounded-lg border bg-card px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring";
export const row = "flex flex-wrap items-center gap-3";
export const block = "space-y-3 border-t py-5";
export const grid = "grid gap-4 sm:grid-cols-2 xl:grid-cols-3";
export const empty = <p className="py-6 text-muted-foreground">Chưa có dữ liệu.</p>;

export function useBilling<T extends z.ZodType>(schema: T, path: string, enabled = true) {
  const { app } = useContext(Context);
  return useQuery({
    queryKey: ["studio", app, "billing", path],
    queryFn: () => request(schema, "GET", "/apps/" + app + "/billing/" + path),
    enabled,
    retry: false,
  });
}
export function Loading({ query }: { query: { isError: boolean; refetch: () => unknown } }) {
  return query.isError ? (
    <p role="alert">
      Không tải được dữ liệu hoặc thiếu quyền truy cập.{" "}
      <Button variant="outline" onClick={() => query.refetch()}>
        Thử lại
      </Button>
    </p>
  ) : (
    <p role="status">Đang tải…</p>
  );
}
export function Action<T extends z.ZodType>({
  label,
  path,
  method = "POST",
  schema,
  body,
  children,
  result,
  plain = false,
  primary = false,
  disabled = false,
}: {
  label: string;
  path: string;
  method?: "POST" | "PATCH" | "PUT";
  schema: T;
  body?: (data: FormData, reason: string) => unknown;
  children?: ReactNode;
  result?: (value: z.infer<T>) => ReactNode;
  plain?: boolean;
  primary?: boolean;
  disabled?: boolean;
}) {
  const { app } = useContext(Context);
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: (data: FormData) => {
      const reason = plain ? "" : WithReason.parse({ reason: data.get("reason") }).reason;
      return request(
        schema,
        method,
        "/apps/" + app + "/billing/" + path,
        plain ? undefined : body ? body(data, reason) : { reason },
      );
    },
    retry: false,
    networkMode: "always",
    // Biểu mẫu có thể chứa khóa API, nên không giữ lại sau khi rời màn hình.
    gcTime: 0,
    onSuccess: async () => {
      if (!path.endsWith("/check")) await client.invalidateQueries({ queryKey: ["studio", app, "billing"] });
    },
  });
  return (
    <div className="space-y-2">
      <form
        className="space-y-3"
        onChange={() => {
          if (!mutation.isPending) mutation.reset();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!mutation.isPending) mutation.mutate(new FormData(e.currentTarget));
        }}
      >
        <fieldset disabled={mutation.isPending || disabled} className="min-w-0 space-y-3">
          {children}
          <div className={row}>
            {!plain && (
              <label className="min-w-0 flex-1 basis-48">
                Lý do
                <input name="reason" className={field} required minLength={3} maxLength={500} />
              </label>
            )}
            <Button type="submit" className="self-end" variant={primary ? "default" : "outline"}>
              {mutation.isPending ? "Đang xử lý…" : label}
            </Button>
          </div>
        </fieldset>
      </form>
      {mutation.isError && (
        <p role="alert" className="text-destructive">
          {mutation.error instanceof ApiRequestError
            ? mutation.error.status === 409
              ? "Dữ liệu đã thay đổi. Tải lại trước khi tiếp tục."
              : mutation.error.message
            : mutation.error instanceof z.ZodError
              ? "Kiểm tra lại các giá trị và lý do (ít nhất 3 ký tự)."
              : "Chưa xác nhận được kết quả. Kiểm tra kết nối và tải lại."}
        </p>
      )}
      {mutation.isSuccess && <div role="status">{result ? result(mutation.data) : "Đã cập nhật."}</div>}
    </div>
  );
}
