import type { InsightOverview, InsightTotals, InsightFilter } from "@app-hub/contracts";
import { useState, type ReactNode } from "react";
import { AlertCircle, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatNumber as num, formatRate } from "@/lib/format";
import { usd } from "./tools";

export const plans: Record<NonNullable<InsightFilter["plan"]>, string> = {
  free: "Free",
  trial: "Dùng thử",
  pro: "Pro",
  unknown: "Chưa rõ gói",
};
export const funding: Record<NonNullable<InsightFilter["funding"]>, string> = {
  trial: "Quà dùng thử",
  gift: "Tặng / bù",
  manual: "Mua ngoài hệ thống",
  pro: "Gói Pro",
  topup: "Nạp thêm",
  uncharged: "Không thu credit",
  unknown: "Chưa rõ nguồn",
};
export const statuses: Record<string, string> = {
  queued: "Xếp hàng",
  running: "Đang chạy",
  succeeded: "Thành công",
  failed: "Thất bại",
  needs_review: "Chờ kiểm tra",
  cancelled: "Đã hủy",
  unknown: "Chưa xác định",
};
export const kinds: Record<string, string> = {
  "agent.chat.v1": "Tin nhắn Emotion",
  "video.generate.v1": "Tạo video",
  "image.generate.v1": "Tạo ảnh",
  "image.edit.v1": "Chỉnh ảnh",
  "speech.generate.v1": "Tạo giọng nói",
  "video.edit.v1": "Chỉnh video",
  "video.extend.v1": "Nối dài video",
  "dialogue.generate.v1": "Tạo hội thoại",
  "sound.generate.v1": "Tạo hiệu ứng âm thanh",
  "music.generate.v1": "Tạo nhạc",
};
export function display(labels: Record<string, string>, value: string) {
  return Object.hasOwn(labels, value) ? labels[value] : value;
}
export function signed(value: number | null) {
  return (
    <span
      className={
        value === null ? "text-muted-foreground" : value < 0 ? "text-destructive" : value > 0 ? "insight-positive" : ""
      }
    >
      {usd(value)}
    </span>
  );
}
export function Figures({ values }: { values: Record<string, ReactNode> }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 xl:grid-cols-4">
      {Object.entries(values).map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className="mt-0.5">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Reliability({ totals: t, cash }: { totals: InsightTotals; cash: boolean }) {
  const warnings = [
    t.missing && num(t.missing) + " lượt thiếu giá vốn",
    t.unknownRevenue && num(t.unknownRevenue) + " lượt chưa rõ doanh thu",
    t.unknownFees && num(t.unknownFees) + " lượt thiếu phí",
    t.running && num(t.running) + " lượt đang chạy",
    t.pending && "đang dự phòng " + usd(t.pending),
    cash && t.incompleteOrders && num(t.incompleteOrders) + " đơn thiếu dữ liệu đối soát",
  ].filter(Boolean);
  const estimates = t.estimated > 0 || t.estimatedFees > 0 || (cash && t.estimatedOrders > 0);
  if (!warnings.length && !estimates && t.profit !== null && (!cash || t.afterCost !== null)) return null;
  return (
    <div
      role="status"
      className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-amber-950 dark:bg-amber-400/10 dark:text-amber-100"
    >
      <AlertCircle className="mt-0.5 size-4" />
      <p>
        {warnings.length > 0 && <>{warnings.join(", ")}. </>}
        {(t.profit === null || (cash && t.afterCost === null)) && "Dấu — là chưa đủ dữ liệu để kết luận. "}
        {estimates && "Số tạm tính gồm chi phí hoặc phí thanh toán ước tính."}
      </p>
    </div>
  );
}

export function Summary({
  totals: t,
  cash,
  coverage,
  daily,
  children,
}: {
  totals: InsightTotals;
  cash: boolean;
  coverage?: InsightOverview;
  daily: InsightOverview["daily"];
  children?: ReactNode;
}) {
  const tentative = (t.estimated || t.estimatedFees) && t.profit !== null;
  const top = [
    [
      "Lãi đóng góp" + (tentative ? " tạm tính" : ""),
      signed(t.profit),
      "Tỷ suất " + (t.profit === null || !t.revenue ? "—" : formatRate(t.profit / t.revenue)),
    ],
    [
      t.unknownRevenue ? "Doanh thu đã biết" : "Doanh thu phân bổ",
      usd(t.revenue),
      (t.unknownFees ? "Phí đã biết " : "Phí phân bổ ") + usd(t.fee),
    ],
    ["Giá vốn đã biết", usd(t.cost), "Ước tính " + usd(t.estimated)],
    ["Giá vốn gói Free", usd(t.freeCost), "Theo gói khi gửi yêu cầu"],
  ];
  return (
    <>
      <dl className="panel grid grid-cols-2 xl:grid-cols-4">
        {top.map(([title, value, note]) => (
          <div key={String(title)} className="min-w-0 p-4 sm:p-5">
            <dt>{title}</dt>
            <dd className="my-1 text-lg tracking-tight sm:text-xl">{value}</dd>
            <dd className="text-xs leading-5 text-muted-foreground">
              <span className="font-normal">{note}</span>
            </dd>
          </div>
        ))}
      </dl>
      <Reliability totals={t} cash={cash} />
      <Trend daily={daily} />
      {children}
      <div className="panel grid gap-5 p-4 sm:p-5">
        {cash && (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-1">
              <h3 className="section-title">Dòng tiền trong kỳ</h3>
              <span className="text-muted-foreground">
                {num(t.orders)} đơn · {num(t.estimatedOrders)} đơn ước tính phí
              </span>
            </div>
            <Figures
              values={{
                [t.incompleteOrders ? "Tiền thu đã biết" : "Tiền thu"]: usd(t.gross),
                "Hoàn tiền": usd(t.refund),
                [t.incompleteOrders ? "Phí đã biết" : "Phí thanh toán"]: usd(t.cashFee),
                "Thu sau hoàn và phí": usd(t.net),
              }}
            />
            <p className="flex flex-wrap justify-between gap-2 border-t pt-3">
              Tiền còn lại sau giá vốn AI
              <strong className="text-base font-semibold">{signed(t.afterCost)}</strong>
            </p>
          </>
        )}
        <h3 className="section-title">Chi phí phục vụ</h3>
        <Figures
          values={{
            "Theo số liệu dịch vụ": usd(t.confirmed),
            "Dự phòng": usd(t.pending),
            "Quà dùng thử và tặng": usd(t.subsidy),
            "Lượt không thu credit": usd(t.unchargedCost),
          }}
        />
        <p className="text-muted-foreground">
          Chi phí Free tính theo gói. Chi phí quà tính theo nguồn credit. Hai số có thể trùng nhau.
        </p>
        <h3 className="section-title">Mức sử dụng</h3>
        {coverage && (
          <Figures
            values={{
              "Người dùng": num(coverage.users),
              "Có hoạt động": num(coverage.active),
              "Có đơn hàng": num(coverage.buyers),
            }}
          />
        )}
        <Figures
          values={{
            "Yêu cầu qua Emotion": num(t.requests),
            "Tin nhắn": num(t.chat),
            "Tác vụ media": num(t.media),
            "Lần gọi dịch vụ": num(t.calls),
            "Thành công": num(t.succeeded),
            "Thất bại": num(t.failed),
            "Tỷ lệ thành công": t.succeeded + t.failed ? formatRate(t.succeeded / (t.succeeded + t.failed)) : "—",
            Token: num(t.tokens),
            "Credit đã thu": num(t.credits),
            "Credit đã hoàn": num(t.returnedCredits),
            "Credit đang giữ": num(t.heldCredits),
            "Đang chạy": num(t.running),
          }}
        />
        <p className="text-muted-foreground">
          Mỗi tin nhắn hoặc tác vụ tính một yêu cầu, có thể gọi dịch vụ nhiều lần. Tỷ lệ thành công chỉ xét yêu cầu
          thành công hoặc thất bại. Giá vốn tin nhắn tính theo ngày gọi dịch vụ.
        </p>
      </div>
    </>
  );
}

const metrics = {
  finance: [
    ["revenue", "Doanh thu phân bổ"],
    ["cost", "Giá vốn"],
    ["profit", "Lãi đóng góp"],
  ],
  usage: [
    ["requests", "Yêu cầu"],
    ["calls", "Lần gọi dịch vụ"],
    ["failed", "Thất bại"],
  ],
} as const;
const compact = new Intl.NumberFormat("vi-VN", { notation: "compact", maximumSignificantDigits: 3 });
const shortDay = (s: string) => s.slice(8) + "/" + s.slice(5, 7);
function Trend({ daily }: { daily: InsightOverview["daily"] }) {
  const [mode, setMode] = useState<keyof typeof metrics>("finance");
  const [index, setIndex] = useState<number>();
  if (!daily.length) return null;
  const current = Math.min(index ?? daily.length - 1, daily.length - 1);
  const active = daily[current]!;
  const series = metrics[mode];
  const values = daily.flatMap(({ totals }) => series.map(([k]) => totals[k] ?? 0));
  const peak = values.reduce((max, n) => Math.max(n, max), 0);
  const low = values.reduce((min, n) => Math.min(n, min), 0);
  const high = peak === low ? (mode === "finance" ? 1_000_000 : 1) : peak;
  const axis = (n: number) => compact.format(mode === "finance" ? n / 1_000_000 : n);
  const x = (i: number) => (daily.length === 1 ? 50 : (i / (daily.length - 1)) * 100);
  const y = (n: number) => (100 * (high - n)) / (high - low);
  return (
    <section className="panel space-y-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="section-title">Theo ngày phát sinh · {mode === "finance" ? "USD" : "lượt"}</h3>
        <div className="flex gap-1">
          {(["finance", "usage"] as const).map((m) => (
            <Button
              key={m}
              size="sm"
              variant={mode === m ? "secondary" : "ghost"}
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
            >
              {m === "finance" ? "Tài chính" : "Sử dụng"}
            </Button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {series.map(([k, label], i) => (
          <div key={k} className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs text-subtle">
              <span className={"size-2 shrink-0 rounded-full insight-ink-" + i} aria-hidden="true" />
              {label}
            </div>
            <strong className="mt-1 block font-semibold">
              {mode === "finance" ? usd(active.totals[k]) : num(active.totals[k] ?? 0)}
            </strong>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{num(daily.length)} ngày có dữ liệu</span>
        <div className="flex items-center gap-2">
          <Button
            size="icon"
            variant="outline"
            aria-label="Ngày trước"
            disabled={!current}
            onClick={() => setIndex(current - 1)}
          >
            <ChevronLeft />
          </Button>
          <span className="font-medium text-foreground">{active.day} UTC</span>
          <Button
            size="icon"
            variant="outline"
            aria-label="Ngày sau"
            disabled={current === daily.length - 1}
            onClick={() => setIndex(current + 1)}
          >
            <ChevronRight />
          </Button>
        </div>
      </div>
      <div className="relative mr-2 ml-14 h-36 border-y bg-muted/30 focus-within:outline-2 focus-within:outline-ring sm:h-44">
        <div aria-hidden="true">
          <span className="absolute top-0 -left-16 w-14 text-right text-xs text-subtle">{axis(high)}</span>
          <span className="absolute bottom-0 -left-16 w-14 text-right text-xs text-subtle">{axis(low)}</span>
          <svg className="absolute inset-0 size-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
            <path d={"M0 " + y(0) + " H100"} stroke="var(--border)" vectorEffect="non-scaling-stroke" />
            {series.map(([key], i) => {
              const line = daily
                .map(({ totals }, p) => {
                  const value = totals[key];
                  if (value === null) return "";
                  const start = p === 0 || daily[p - 1]!.totals[key] === null;
                  return (start ? "M" : "L") + x(p) + " " + y(value) + "l0 0";
                })
                .join(" ");
              return (
                <path
                  key={key}
                  d={line}
                  stroke={"var(--series-" + i + ")"}
                  strokeWidth="2.5"
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
          </svg>
          <div
            className="absolute h-full border-l border-dashed border-muted-foreground"
            style={{ left: x(current) + "%" }}
          />
          {series.map(([k], i) => {
            const n = active.totals[k];
            return n === null ? null : (
              <span
                key={k}
                className={"absolute size-2.5 -translate-1/2 rounded-full ring-2 ring-card insight-ink-" + i}
                style={{ left: x(current) + "%", top: y(n) + "%" }}
              />
            );
          })}
        </div>
        <input
          type="range"
          aria-label="Chọn ngày trên biểu đồ"
          aria-valuetext={active.day}
          className="absolute inset-0 size-full cursor-crosshair opacity-0"
          min={0}
          max={daily.length - 1}
          value={current}
          onChange={(e) => setIndex(Number(e.target.value))}
          onPointerMove={(e) => {
            if (e.pointerType !== "mouse") return;
            const b = e.currentTarget.getBoundingClientRect();
            setIndex(
              Math.max(
                0,
                Math.min(daily.length - 1, Math.round(((e.clientX - b.left) * (daily.length - 1)) / b.width)),
              ),
            );
          }}
        />
      </div>
      {daily.length > 1 && (
        <div aria-hidden="true" className="mr-2 ml-14 flex justify-between text-xs text-muted-foreground">
          {daily.map((point, i) =>
            i === 0 || i === daily.length - 1 || (daily.length > 3 && i === Math.floor(daily.length / 2)) ? (
              <span key={point.day}>{shortDay(point.day)}</span>
            ) : null,
          )}
        </div>
      )}
    </section>
  );
}
