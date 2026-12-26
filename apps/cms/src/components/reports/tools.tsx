import {
  CostImport,
  CostPreview,
  ReportRule,
  ReportResult,
  type FinancialReport,
} from "@app-hub/contracts";
import { useState } from "react";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request } from "@/lib/api";
export const usd = (v: number | null) =>
  v === null
    ? "—"
    : (v / 1000000).toLocaleString("vi-VN", {
        minimumFractionDigits: 3,
        maximumFractionDigits: 6,
      }) + " USD";
export const scopes = {
  app: "Ứng dụng",
  userId: "Người dùng",
  provider: "Dịch vụ",
  providerAccountId: "Tài khoản dịch vụ",
  model: "Model",
};
const states = {
  matched: "Khớp",
  duplicate: "Đã ghi",
  conflict: "Trùng mã, khác tiền",
  unmatched: "Không khớp",
};
type Props = { path: string; refresh: () => void };
function micros(value: string) {
  if (!/^\d+(?:[.,]\d{1,6})?$/.test(value))
    throw Error("Nhập USD không âm, tối đa 6 chữ số thập phân.");
  const [whole, part = ""] = value.split(/[.,]/);
  return Number(whole + part.padEnd(6, "0"));
}
function useTask() {
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  async function run(task: () => Promise<string>) {
    setBusy(true);
    setMessage("");
    try {
      setMessage(await task());
    } catch (e) {
      setMessage(
        e instanceof Error ? e.message : "Không thể lưu. Hãy tải lại.",
      );
    } finally {
      setBusy(false);
    }
  }
  return { busy, run, message };
}
export function ImportCosts({ path, refresh }: Props) {
  const [preview, set] = useState<{
    data: CostImport;
    result: z.infer<typeof CostPreview>;
  }>();
  const { busy, run, message } = useTask();
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold">Đối soát giá vốn</h2>
      <p>
        Dán tối đa 50 dòng từ bảng tính, các cột cách nhau bằng tab. Chỉ nhập
        lượt đã đóng có mã dịch vụ xác minh được.
      </p>
      <form
        className="space-y-3"
        onChange={() => set(undefined)}
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          void run(async () => {
            const lines = String(form.get("lines"))
              .trim()
              .split(/\r?\n/)
              .map((line, index) => {
                const fields = line.split("\t");
                if (fields.length !== 6)
                  throw Error("Kiểm tra 6 cột ở dòng " + (index + 1));
                const [
                  provider,
                  providerAccountId,
                  externalId,
                  jobId,
                  amount,
                  reference,
                ] = fields;
                return {
                  provider,
                  providerAccountId,
                  externalId,
                  jobId,
                  actualMicros: micros(amount!.trim()),
                  reference,
                };
              });
            const parsed = CostImport.safeParse({
              lines,
              reason: form.get("reason"),
            });
            if (!parsed.success)
              throw Error("Kiểm tra mã, lý do, số dòng và tác vụ trùng.");
            const result = await request(
              CostPreview,
              "POST",
              path + "preview",
              parsed.data,
            );
            set({ data: parsed.data, result });
            return "Đã kiểm tra " + lines.length + " dòng.";
          });
        }}
      >
        <fieldset disabled={busy} className="grid min-w-0 gap-3">
          <label>
            Dịch vụ, tài khoản dịch vụ, mã ngoài, tác vụ, USD, mã chứng từ
            <textarea
              name="lines"
              required
              rows={5}
              className="rounded-lg border border-input p-3"
            />
          </label>
          <label>
            Lý do
            <Input name="reason" required maxLength={256} />
          </label>
          <Button className="justify-self-start">Xem trước</Button>
        </fieldset>
      </form>
      <p role="status">{busy ? "Đang kiểm tra…" : message}</p>
      {preview && (
        <>
          <ol className="divide-y">
            {preview.result.rows.map((r) => (
              <li className="py-3" key={r.jobId}>
                {r.jobId} / {r.providerAccountId} / {r.externalId} —{" "}
                {states[r.state]}. Trước {usd(r.previous)}, sau{" "}
                {usd(r.actualMicros)}
              </li>
            ))}
          </ol>
          <p>Dòng không khớp, xung đột hoặc đã ghi sẽ được bỏ qua.</p>
          <Button
            disabled={
              busy || !preview.result.rows.some((r) => r.state === "matched")
            }
            onClick={() =>
              void run(async () => {
                const lines = preview.data.lines.filter(
                  (_, i) => preview.result.rows[i]?.state === "matched",
                );
                const data = { ...preview.data, lines };
                const check = await request(
                  CostPreview,
                  "POST",
                  path + "preview",
                  data,
                );
                if (
                  check.rows.some(
                    (r) =>
                      r.state !== "matched" ||
                      r.previous !==
                        preview.result.rows.find((a) => a.jobId === r.jobId)
                          ?.previous,
                  )
                )
                  throw Error("Chi phí đã đổi. Xem trước lại.");
                if (
                  !window.confirm(
                    "Ghi " + lines.length + " dòng khớp vào kỳ gốc?",
                  )
                )
                  return "";
                const done = await request(
                  ReportResult,
                  "POST",
                  path + "apply",
                  { ...data, revision: check.revision },
                );
                set(undefined);
                refresh();
                return "Đã ghi " + done.count + " dòng.";
              })
            }
          >
            Xác nhận dòng khớp
          </Button>
        </>
      )}
    </section>
  );
}
export function Rules({
  path,
  refresh,
  rules,
}: Props & { rules: FinancialReport["rules"] }) {
  const [scope, set] = useState<ReportRule["scope"]>("app");
  const { busy, run, message } = useTask();
  const save = async (r: ReportRule) => {
    if (
      !window.confirm(
        "Cập nhật ngưỡng " +
          usd(r.limitMicros) +
          " cho " +
          (r.target || "ứng dụng") +
          "?",
      )
    )
      return "";
    await request(ReportResult, "POST", path + "rules", r);
    refresh();
    return "Đã cập nhật cảnh báo.";
  };
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold">Ngưỡng thông báo</h2>
      <p>
        Mỗi phạm vi có một ngưỡng theo ngày và một theo tháng. Cảnh báo không
        chặn yêu cầu.
      </p>
      <form
        className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-5"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          void run(async () => {
            const parsed = ReportRule.safeParse({
              scope,
              target: form.get("target") ?? "",
              cycle: form.get("cycle"),
              limitMicros: micros(String(form.get("limit"))),
              enabled: true,
            });
            if (!parsed.success)
              throw Error("Kiểm tra mã phạm vi và ngưỡng lớn hơn 0.");
            return save(parsed.data);
          });
        }}
      >
        <label>
          Phạm vi
          <select
            value={scope}
            onChange={(e) => set(e.target.value as ReportRule["scope"])}
          >
            {Object.entries(scopes).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          Mã phạm vi
          <Input
            key={scope}
            name="target"
            required
            disabled={scope === "app"}
          />
        </label>
        <label>
          Chu kỳ
          <select name="cycle">
            <option value="day">Ngày</option>
            <option value="month">Tháng</option>
          </select>
        </label>
        <label>
          Ngưỡng USD
          <Input name="limit" required inputMode="decimal" />
        </label>
        <Button disabled={busy}>Lưu ngưỡng</Button>
      </form>
      <p role="status">{message}</p>
      {rules.map((r) => (
        <div
          className="flex flex-wrap items-center justify-between gap-3 border-t py-2"
          key={JSON.stringify(r)}
        >
          {scopes[r.scope]} {r.target} / {r.cycle === "day" ? "ngày" : "tháng"}{" "}
          / {usd(r.limitMicros)}
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void run(() => save({ ...r, enabled: !r.enabled }))}
          >
            {r.enabled ? "Tắt" : "Bật"}
          </Button>
        </div>
      ))}
    </section>
  );
}
