import type { StudioPermissions } from "@app-hub/contracts";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { createContext, useContext, useState, useRef, type ReactNode } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ApiRequestError, request } from "@/lib/api";

export const Studio = createContext<{ app: string; roles: z.infer<typeof StudioPermissions> }>({ app: "", roles: [] });
export const base = (app: string) => "/apps/" + app + "/ai/";
export function useRead<T extends z.ZodType>(app: string, path: string, schema: T) {
  return useQuery({
    queryKey: ["studio", app, path],
    queryFn: () => request(schema, "GET", base(app) + path),
    staleTime: 0,
    refetchOnWindowFocus: path === "permissions",
    gcTime: 0,
    retry: false,
  });
}
function message(e: unknown) {
  if (e instanceof ApiRequestError)
    return e.status === 409 ? "Dữ liệu đã thay đổi. Tải lại và kiểm tra trước khi tiếp tục." : e.message;
  if (e instanceof z.ZodError) return "Kiểm tra dữ liệu ở " + e.issues[0]?.path.join(" / ") + ".";
  return "Chưa xác nhận được kết quả. Kiểm tra kết nối và tải lại.";
}
export function Result<T>({ query, children }: { query: UseQueryResult<T>; children: (data: T) => ReactNode }) {
  if (query.isError)
    return (
      <div role="alert" className="space-y-3">
        <p>{message(query.error)}</p>
        <Button variant="outline" onClick={() => void query.refetch()}>
          Thử lại
        </Button>
      </div>
    );
  if (query.isPending)
    return (
      <div role="status" className="h-24 rounded-lg bg-muted p-5">
        Đang tải…
      </div>
    );
  return children(query.data);
}
// Không chuyển khóa dịch vụ vào bộ nhớ đệm mutation hoặc thông báo lỗi.
export function useAction() {
  const { app } = useContext(Studio);
  const client = useQueryClient();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(work: () => Promise<unknown>, success = "", confirmText = "", secret = false) {
    if (lock.current || (confirmText && !window.confirm(app + " / " + confirmText))) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await work();
      if (success) {
        toast.success(success);
        await client.invalidateQueries({ queryKey: ["studio", app] });
      }
    } catch (e) {
      setError(secret ? "Không lưu được kết nối. Kiểm tra khóa, quyền và phiên bản hiện tại." : message(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return {
    run,
    busy,
    feedback: error ? (
      <p role="alert" className="text-destructive">
        {error}
      </p>
    ) : busy ? (
      <p role="status">Đang xử lý…</p>
    ) : null,
  };
}
export const grid = "grid gap-4 sm:grid-cols-2 xl:grid-cols-3";
export const row = "flex flex-wrap items-center gap-3";
export function Field({ title, children }: { title: string; children: ReactNode }) {
  return (
    <label className="grid min-w-0 content-start gap-2 font-medium">
      {title}
      {children}
    </label>
  );
}
export function Reason() {
  return (
    <Field title="Lý do thay đổi">
      <Input
        name="reason"
        required
        pattern=".*\S.*"
        maxLength={500}
        autoComplete="off"
        placeholder="Không ghi khóa hoặc dữ liệu riêng tư"
      />
    </Field>
  );
}
export function Num({
  title,
  value,
  set,
  min = 0,
  max,
  scale = 1,
}: {
  title: string;
  value: number | null;
  set: (n: number) => void;
  min?: number;
  max?: number;
  scale?: number;
}) {
  return (
    <Field title={title}>
      <Input
        type="number"
        min={min}
        max={max}
        step={1 / scale}
        required
        value={value === null || Number.isNaN(value) ? "" : value / scale}
        onChange={(e) => set(Math.round(e.target.valueAsNumber * scale))}
      />
    </Field>
  );
}
export function Check({ title, value, set }: { title: string; value: boolean; set: (v: boolean) => void }) {
  return (
    <label className="flex min-h-10 items-center gap-2">
      <input
        className="size-4 accent-primary focus-visible:outline-2"
        type="checkbox"
        checked={value}
        onChange={(e) => set(e.target.checked)}
      />
      {title}
    </label>
  );
}
export function Choice<T extends string>({
  title,
  value,
  set,
  options,
}: {
  title: string;
  value: T;
  set: (v: T) => void;
  options: Partial<Record<T, string>>;
}) {
  return (
    <Field title={title}>
      <NativeSelect className="w-full min-w-0" required value={value} onChange={(e) => set(e.target.value as T)}>
        {Object.keys(options).map((k) => (
          <option key={k} value={k}>
            {options[k as T]}
          </option>
        ))}
      </NativeSelect>
    </Field>
  );
}
export function Facts({ items }: { items: Record<string, ReactNode> }) {
  return (
    <dl className={grid}>
      {Object.entries(items).map(([k, v]) => (
        <div key={k}>
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="font-semibold tabular-nums">
            {typeof v === "number" ? v.toLocaleString("vi-VN") : (v ?? "Chưa rõ")}
          </dd>
        </div>
      ))}
    </dl>
  );
}
