import {
  billingProviderNames,
  BillingOrderPage,
  BillingOrderDetail,
  BillingIssue,
  BillingEvent,
  BillingSubscription,
  ReconcileResult,
  ResolveIssue,
  SetDisputeFee,
} from "@app-hub/contracts";
import { useContext, useState } from "react";
import { Button } from "@/components/ui/button";
import { Context, Loading, useBilling, Action, row, grid, block, field, empty, date, money, number } from "./shared";

const kinds = { pro: "Pro", topup: "Nạp thêm" };
const states = { waiting: "Chờ cấp", granted: "Đã cấp", review: "Cần kiểm tra", not_granted: "Không cấp" };
function options(values: Record<string, string>) {
  return Object.entries(values).map(([key, label]) => (
    <option key={key} value={key}>
      {label}
    </option>
  ));
}
function Detail({ id }: { id: string }) {
  const { review } = useContext(Context);
  const query = useBilling(BillingOrderDetail, "orders/" + id);
  const o = query.data;
  if (!o || query.isError) return <Loading query={query} />;
  const amount = (v: number | null) => money(v, o.currency);
  const l = o.lot;
  return (
    <div className="space-y-4 py-3">
      <p>
        {o.user?.email ?? "Chưa khớp tài khoản"} / {o.user?.id}
        <br />
        {o.billingReason} / {o.units ?? "Chưa rõ"} đơn vị / Bảng giá {o.offerVersion ?? "Chưa rõ"}
        <br />
        Tạo {date(o.createdAt)}, thu {date(o.paidAt)}
        <br />
        Kỳ {date(o.periodStart)} đến {date(o.periodEnd)}
      </p>
      <dl className={grid}>
        {Object.entries({
          "Trước giảm": o.subtotalCents,
          "Giảm giá": o.discountCents,
          "Trước thuế": o.netCents,
          Thuế: o.taxCents,
          Tổng: o.totalCents,
          "Hoàn tiền": o.refundedCents,
          ["Phí " + billingProviderNames[o.provider]]: o.feeCents,
          "Phí dự kiến": o.estimatedFeeCents,
        }).map(([k, v]) => (
          <div key={k}>
            <dt className="text-muted-foreground">{k}</dt>
            <dd>{amount(v)}</dd>
          </div>
        ))}
      </dl>
      {o.fees.map((f) => (
        <p key={f.observedAt}>
          Ghi nhận phí {amount(f.feeCents)} lúc {date(f.observedAt)}
        </p>
      ))}
      <p>
        {number(o.credits)} credit / Đã thu hồi {number(o.reversedCredits)}, chưa thu hồi {number(o.unrecoveredCredits)}
      </p>
      {l ? (
        <p>
          Lô {number(l.amount)} credit: còn {number(l.remaining)}, giữ {number(l.held)}, đã dùng {number(l.spent)}, thu
          hồi {number(l.reversed)}, hết hạn {number(l.expired)}.
        </p>
      ) : (
        <p>Chưa có dữ liệu lô credit.</p>
      )}
      {o.adjustments.map((a) => (
        <div key={a.id} className={block}>
          <strong>
            {a.kind === "refund" ? "Hoàn tiền" : "Tranh chấp"} / {a.status}
          </strong>
          <p>
            {a.polarId} / {date(a.createdAt)} / {a.reason}
            <br />
            {amount(a.amountCents)}, thuế {amount(a.taxCents)}, phí {amount(a.feeCents)}
          </p>
          {review && a.kind === "dispute" && (
            <Action
              path={"adjustments/" + a.id + "/fee"}
              method="PUT"
              schema={BillingOrderDetail}
              label="Lưu phí"
              body={(data, reason) =>
                SetDisputeFee.parse({ feeCents: Math.round(Number(data.get("fee")) * 100), reason })
              }
            >
              <label>
                Phí tranh chấp theo bảng kê (USD)
                <input className={field} name="fee" type="number" min="0" max="10000" step="0.01" required />
              </label>
            </Action>
          )}
        </div>
      ))}
      {o.issues.map((i) => (
        <p key={i.id}>
          {i.status} / {i.message} {i.resolution}
        </p>
      ))}
      {review && (
        <Action
          path={"orders/" + id + "/resync"}
          schema={BillingOrderDetail}
          label="Đối soát lại đơn"
          result={(v) => states[v.fulfillment]}
        />
      )}
    </div>
  );
}
export function Orders() {
  const [filters, setFilters] = useState("");
  const [pages, setPages] = useState<string[]>([]);
  const [selected, select] = useState("");
  const cursor = pages.at(-1);
  const query = useBilling(
    BillingOrderPage,
    "orders?limit=25&" + filters + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
  );
  const page = query.data;
  const next = page?.next;
  return (
    <div className="space-y-5">
      <form
        className={grid}
        onSubmit={(e) => {
          e.preventDefault();
          const params = new URLSearchParams();
          for (const [key, value] of new FormData(e.currentTarget))
            if (typeof value === "string" && value.trim())
              params.set(key, key === "from" || key === "to" ? new Date(value).toISOString() : value.trim());
          setFilters(params.toString());
          setPages([]);
          select("");
        }}
      >
        <label>
          Email
          <input type="email" name="email" className={field} />
        </label>
        <label>
          Mã người dùng
          <input name="userId" maxLength={100} className={field} />
        </label>
        <label>
          Cổng
          <select name="provider" className={field}>
            <option value="">Tất cả</option>
            {options(billingProviderNames)}
          </select>
        </label>
        <label>
          Nguồn
          <select name="kind" className={field}>
            <option value="">Tất cả</option>
            {options(kinds)}
          </select>
        </label>
        <label>
          Trạng thái cấp
          <select name="fulfillment" className={field}>
            <option value="">Tất cả</option>
            {options(states)}
          </select>
        </label>
        <label>
          Từ
          <input type="datetime-local" name="from" className={field} />
        </label>
        <label>
          Đến trước
          <input type="datetime-local" name="to" className={field} />
        </label>
        <Button type="submit">Tìm đơn</Button>
      </form>
      {query.isError || !page ? (
        <Loading query={query} />
      ) : (
        <>
          {!page.items.length && empty}
          {page.items.map((o) => (
            <div key={o.id} className={block}>
              <button
                className="grid w-full cursor-pointer gap-2 text-left hover:underline md:grid-cols-[2fr_1fr_1fr]"
                aria-expanded={selected === o.id}
                onClick={() => select(selected === o.id ? "" : o.id)}
              >
                <span>
                  <strong>{o.user?.email ?? "Chưa khớp tài khoản"}</strong>
                  <br />
                  {billingProviderNames[o.provider]} / {o.polarOrderId}
                </span>
                <span>
                  {o.kind ? kinds[o.kind] : "Chưa rõ"} / {o.status}
                  <br />
                  {states[o.fulfillment]}
                </span>
                <span>
                  {money(o.totalCents, o.currency)}
                  <br />
                  {date(o.createdAt)}
                </span>
              </button>
              {selected === o.id && <Detail id={o.id} />}
            </div>
          ))}
        </>
      )}
      <div className={row}>
        <Button variant="outline" disabled={!pages.length} onClick={() => setPages(pages.slice(0, -1))}>
          Trước
        </Button>
        Trang {pages.length + 1}
        <Button variant="outline" disabled={!next} onClick={() => next && setPages([...pages, next])}>
          Sau
        </Button>
      </div>
    </div>
  );
}
function ProviderFilter({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label>
      Cổng
      <select className={field} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Tất cả</option>
        {options(billingProviderNames)}
      </select>
    </label>
  );
}
export function Subscriptions() {
  const q = useBilling(BillingSubscription.array(), "subscriptions");
  const [provider, setProvider] = useState("");
  if (!q.data || q.isError) return <Loading query={q} />;
  const items = q.data.filter((s) => !provider || s.provider === provider);
  return (
    <div className="space-y-4">
      <ProviderFilter value={provider} onChange={setProvider} />
      {!items.length && empty}
      {items.map((s) => (
        <div className={block} key={s.id}>
          <strong>
            {s.user?.email ?? "Chưa khớp tài khoản"} / {s.status}
          </strong>
          <p>
            {billingProviderNames[s.provider]} / {s.polarSubscriptionId} / Bảng giá {s.offerVersion ?? "Chưa rõ"}
          </p>
          <p>
            {date(s.periodStart)} đến {date(s.periodEnd)}{" "}
            {s.endedAt ? " / Đã dừng " + date(s.endedAt) : s.cancelAtPeriodEnd ? " / Hủy cuối kỳ" : ""}
          </p>
        </div>
      ))}
    </div>
  );
}
export function Issues() {
  const { review } = useContext(Context);
  const [status, set] = useState("open");
  const q = useBilling(BillingIssue.array(), "issues?status=" + status);
  return (
    <div className="space-y-4">
      <label>
        Hồ sơ
        <select className={field} value={status} onChange={(e) => set(e.target.value)}>
          <option value="open">Cần xem xét</option>
          <option value="resolved">Đã xử lý</option>
        </select>
      </label>
      {q.isError || !q.data ? (
        <Loading query={q} />
      ) : !q.data.length ? (
        empty
      ) : (
        q.data.map((i) => (
          <div key={i.id} className={block}>
            <strong>
              {i.kind} / {date(i.createdAt)}
            </strong>
            <p>
              {i.polarId} {i.message}
            </p>
            {i.orderId && (
              <details>
                <summary className="cursor-pointer underline">Xem đơn liên quan</summary>
                <Detail id={i.orderId} />
              </details>
            )}
            {i.status === "resolved" ? (
              <p>
                {i.resolvedBy} / {date(i.resolvedAt)} / {i.resolution}
              </p>
            ) : (
              review && (
                <Action
                  path={"issues/" + i.id + "/resolve"}
                  schema={BillingIssue}
                  label="Xử lý"
                  body={(d, reason) => ResolveIssue.parse({ action: d.get("action"), reason })}
                  result={(v) => (v.status === "open" ? "Vẫn còn lỗi, cần kiểm tra tiếp." : "Đã xử lý.")}
                >
                  <label>
                    Thao tác
                    <select name="action" className={field}>
                      <option value="retry">Chạy lại sau khi sửa lỗi</option>
                      <option value="dismiss">Chấp nhận hiện trạng và đóng</option>
                    </select>
                  </label>
                </Action>
              )
            )}
          </div>
        ))
      )}
    </div>
  );
}
export function Events({connected}: {connected: boolean}) {
  const [status, set] = useState("");
  const q = useBilling(BillingEvent.array(), "events" + (status ? "?status=" + status : ""));
  const names = { pending: "Đang chờ", processed: "Đã xử lý", ignored: "Bỏ qua", failed: "Lỗi" };
  return (
    <div className="space-y-5">
      <h2 className="text-lg font-semibold">Đối soát các cổng đã kết nối</h2>
      <Action
        disabled={!connected}
        schema={ReconcileResult}
        path="reconcile"
        label="Đọc trang tiếp theo"
        result={(r) =>
          "Đã quét " +
          r.scanned +
          ", thay đổi " +
          r.changed +
          ", xử lý " +
          r.processed +
          ". " +
          (r.done ? "Đã hết trang." : "Còn trang tiếp theo.")
        }
      />
      <label>
        Lịch sử tiếp nhận
        <select className={field} value={status} onChange={(e) => set(e.target.value)}>
          <option value="">Tất cả</option>
          {options(names)}
        </select>
      </label>
      {q.isError || !q.data ? (
        <Loading query={q} />
      ) : !q.data.length ? (
        empty
      ) : (
        q.data.map((e) => (
          <div className={block} key={e.id}>
            <strong>
              {e.type} / {names[e.status]}
            </strong>
            <p>
              {billingProviderNames[e.provider]} / {e.source} / {e.polarId ?? e.id}
              <br />
              Nhận {date(e.receivedAt)}, xử lý {date(e.processedAt)} / {e.attempts} lần
            </p>
            {e.error && <p>{e.error}</p>}
            {(e.status === "failed" || e.status === "pending") && (
              <Action
                disabled={!connected}
                schema={BillingEvent}
                path={"events/" + e.id + "/retry"}
                label="Xử lý lại"
                result={(r) => names[r.status]}
              />
            )}
          </div>
        ))
      )}
    </div>
  );
}
