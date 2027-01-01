import {
  ManualSaleRate,
  ManualSalesImport,
  ManualSalesList,
  ManualSalesPreview,
  ReportResult,
  type ManualSalesQuery,
} from "@app-hub/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Result } from "@/components/ai/shared";
import { money, paymentAmount } from "@/components/grants/values";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request } from "@/lib/api";
import { formatNumber } from "@/lib/format";

type Sale = ManualSalesList["items"][number];
type Draft = { fee: string; rate: string };
type Preview = { input: ManualSalesImport; data: ManualSalesPreview };

const date = (n: number) => new Date(n).toISOString().slice(0, 16).replace("T", " ");
const rate = (n: number | null) => (n === null ? "Chưa ghi" : formatNumber(n) + " VND/USD");
const fee = (s: Sale, n: number | null) => (n === null ? "Chưa ghi" : money({ currency: s.currency, amountMinor: n }));
const draft = (s: Sale): Draft => ({
  rate: s.vndPerUsd?.toString() ?? "",
  fee:
    s.feeMinor === null
      ? ""
      : s.currency === "VND"
        ? String(s.feeMinor)
        : Math.floor(s.feeMinor / 100) + "." + String(s.feeMinor % 100).padStart(2, "0"),
});

function linesFor(items: Sale[], edits: Record<string, Draft>): ManualSalesImport["lines"] {
  const lines: ManualSalesImport["lines"] = [];
  for (const s of items) {
    const d = edits[s.requestKey];
    if (!d) continue;
    const feeMinor = paymentAmount(d.fee, s.currency);
    const vndPerUsd = s.currency === "VND" ? paymentAmount(d.rate, "VND") : null;
    if (!Number.isSafeInteger(feeMinor) || feeMinor < 0)
      throw Error("Kiểm tra phí đơn " + s.reference + ". Nhập 0 nếu không mất phí.");
    if (s.currency === "VND" && !ManualSaleRate.safeParse(vndPerUsd).success)
      throw Error("Kiểm tra tỷ giá đơn " + s.reference + ". Nhập số nguyên từ 1.000 đến 1.000.000.");
    if (s.vndPerUsd !== vndPerUsd || s.feeMinor !== feeMinor)
      lines.push({ requestKey: s.requestKey, revision: s.revision, feeMinor, vndPerUsd });
  }
  if (!lines.length) throw Error("Chưa có đơn nào thay đổi.");
  return lines;
}

export function ManualSales({ app, review }: { app: string; review: boolean }) {
  const path = "/apps/" + app + "/reports/manual-sales/";
  const client = useQueryClient();
  const [filter, setFilter] = useState<ManualSalesQuery>({ missing: true });
  const [edits, setEdits] = useState<Record<string, Draft>>({});
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [sharedRate, setSharedRate] = useState("");
  const query = useQuery({
    queryKey: ["reports", app, "manual-sales", filter],
    queryFn: () => request(ManualSalesList, "POST", path + "list", filter),
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
    // Giữ bản đang sửa để máy chủ kiểm tra phiên bản khi xác nhận.
    enabled: !Object.keys(edits).length,
  });
  const items = query.data?.items ?? [];
  function clear() {
    setEdits({});
    setReason("");
    setSharedRate("");
    setMessage("");
    setError("");
    setPreview(undefined);
  }
  function filterBy(next: ManualSalesQuery) {
    if (Object.keys(edits).length && !window.confirm("Bỏ thay đổi chưa ghi và tải lại danh sách?")) return;
    clear();
    setFilter(next);
    if (JSON.stringify(next) === JSON.stringify(filter)) void query.refetch();
  }
  function edit(s: Sale, value: Draft) {
    setMessage("");
    setError("");
    setPreview(undefined);
    const next = { ...edits };
    const initial = draft(s);
    if (initial.rate === value.rate && initial.fee === value.fee) delete next[s.requestKey];
    else next[s.requestKey] = value;
    setEdits(next);
  }
  async function submit() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (!preview) {
        if (!reason.trim()) throw Error("Nhập lý do đối soát.");
        const input = ManualSalesImport.parse({ lines: linesFor(items, edits), reason });
        const data = await request(ManualSalesPreview, "POST", path + "preview", input);
        setPreview({ input, data });
        return;
      }
      const done = await request(ReportResult, "POST", path + "apply", {
        ...preview.input,
        revision: preview.data.revision,
      });
      clear();
      setMessage("Đã đối soát " + done.count + " đơn.");
      await client.invalidateQueries({ queryKey: ["reports", app] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Chưa xác nhận được kết quả. Tải lại danh sách để kiểm tra.");
      setPreview(undefined);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-4 border-t pt-5">
      <h2 className="text-lg font-semibold">Đối soát đơn ngoài hệ thống</h2>
      <p>
        Tất cả các kỳ, gồm cả đơn chờ nhận. Số liệu mới áp dụng về ngày ghi đơn. Biên nhận gốc và ví của khách giữ
        nguyên.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          filterBy({ missing: data.get("mode") === "missing", search: String(data.get("search") ?? "").trim() });
        }}
      >
        <fieldset disabled={busy} className="grid min-w-0 items-end gap-3 sm:grid-cols-[2fr_1fr_auto]">
          <label>
            Mã đơn hoặc email đầy đủ
            <Input name="search" maxLength={320} />
          </label>
          <label>
            Trạng thái
            <select name="mode" defaultValue="missing">
              <option value="missing">Thiếu phí hoặc tỷ giá</option>
              <option value="all">Tất cả đơn chưa hủy</option>
            </select>
          </label>
          <Button variant="outline">Tìm đơn</Button>
        </fieldset>
      </form>
      {message && <p role="status">{message}</p>}
      <Result query={query}>
        {({ items, next }) => (
          <div className="space-y-4">
            {!items.length ? (
              <p role="status">Không có đơn phù hợp.</p>
            ) : (
              <form
                className="space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  void submit();
                }}
              >
                <fieldset disabled={busy || !!preview} className="min-w-0 space-y-3">
                  {review && (
                    <p>
                      Chỉ các dòng đã sửa được ghi, tối đa 50 đơn mỗi lần. Nhập phí theo tiền tệ của đơn, nhập 0 nếu
                      không mất phí.
                    </p>
                  )}
                  {review && items.filter((s) => s.currency === "VND" && !s.vndPerUsd).length > 1 && (
                    <div className="flex flex-wrap items-end gap-3">
                      <label>
                        Tỷ giá chung (VND/USD)
                        <Input inputMode="numeric" value={sharedRate} onChange={(e) => setSharedRate(e.target.value)} />
                      </label>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!ManualSaleRate.safeParse(paymentAmount(sharedRate, "VND")).success}
                        onClick={() => {
                          const values = { ...edits };
                          for (const s of items) {
                            const row = values[s.requestKey] ?? draft(s);
                            if (s.currency === "VND" && !s.vndPerUsd && !row.rate)
                              values[s.requestKey] = { ...row, rate: sharedRate };
                          }
                          setEdits(values);
                          setMessage("");
                          setError("");
                        }}
                      >
                        Điền tỷ giá còn trống trên trang
                      </Button>
                    </div>
                  )}
                  {items.map((s) => {
                    const value = edits[s.requestKey] ?? draft(s);
                    return (
                      <div
                        key={s.requestKey}
                        className="grid gap-3 border-t py-3 sm:grid-cols-2 lg:grid-cols-[2fr_2fr_1fr_1fr]"
                      >
                        <div>
                          <strong>
                            {s.reference} · {money(s)}
                          </strong>
                          <p>{s.email}</p>
                          <p>
                            {date(s.createdAt)} · {s.channel}
                          </p>
                          {!s.receivedAt && <p>Chờ nhận</p>}
                        </div>
                        <div>
                          <p>Phí {fee(s, s.feeMinor)}</p>
                          {s.currency === "VND" && <p>Tỷ giá {rate(s.vndPerUsd)}</p>}
                          {s.updatedAt && (
                            <p className="text-xs text-muted-foreground">
                              {s.actor} · {date(s.updatedAt)} · {s.reason}
                            </p>
                          )}
                        </div>
                        {review && (
                          <>
                            <label>
                              Phí ({s.currency})
                              <Input
                                aria-label={`Phí đơn ${s.reference} (${s.currency})`}
                                inputMode={s.currency === "VND" ? "numeric" : "decimal"}
                                value={value.fee}
                                onChange={(e) => edit(s, { ...value, fee: e.target.value })}
                              />
                            </label>
                            {s.currency === "VND" && (
                              <label>
                                Tỷ giá (VND/USD)
                                <Input
                                  aria-label={`Tỷ giá đơn ${s.reference}`}
                                  inputMode="numeric"
                                  value={value.rate}
                                  onChange={(e) => edit(s, { ...value, rate: e.target.value })}
                                />
                              </label>
                            )}
                          </>
                        )}
                      </div>
                    );
                  })}
                  {review && (
                    <label>
                      Lý do đối soát
                      <Input required value={reason} maxLength={256} onChange={(e) => setReason(e.target.value)} />
                    </label>
                  )}
                </fieldset>
                {error && (
                  <p role="alert" className="text-destructive">
                    {error}
                  </p>
                )}
                {review && preview && (
                  <div className="space-y-3 rounded-xl bg-muted/50 p-4" role="status">
                    <h3 className="font-semibold">Kiểm tra {preview.data.rows.length} đơn trước khi ghi</h3>
                    {preview.data.rows.map((s) => (
                      <p key={s.requestKey}>
                        <strong>{s.reference}</strong> · Phí {fee(s, s.feeMinor)} → {fee(s, s.nextFee)}
                        {s.currency === "VND" && " · Tỷ giá " + rate(s.vndPerUsd) + " → " + rate(s.nextRate)}
                      </p>
                    ))}
                    <p>{preview.input.reason}</p>
                  </div>
                )}
                {review && (
                  <div className="flex flex-wrap gap-3">
                    <Button disabled={busy || !Object.keys(edits).length}>
                      {busy ? "Đang xử lý…" : preview ? "Xác nhận đối soát" : "Xem trước đối soát"}
                    </Button>
                    {preview && (
                      <Button type="button" disabled={busy} variant="outline" onClick={() => setPreview(undefined)}>
                        Sửa lại
                      </Button>
                    )}
                    {Object.keys(edits).length > 0 && (
                      <Button type="button" variant="outline" disabled={busy} onClick={() => filterBy(filter)}>
                        Bỏ sửa và tải lại
                      </Button>
                    )}
                  </div>
                )}
              </form>
            )}
            <div className="flex flex-wrap gap-3">
              {filter.before && (
                <Button variant="outline" disabled={busy} onClick={() => filterBy({ ...filter, before: undefined })}>
                  Về đầu danh sách
                </Button>
              )}
              {next && (
                <Button variant="outline" disabled={busy} onClick={() => filterBy({ ...filter, before: next })}>
                  Đơn cũ hơn
                </Button>
              )}
            </div>
          </div>
        )}
      </Result>
    </section>
  );
}
