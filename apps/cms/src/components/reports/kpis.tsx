import type { FinancialReport } from "@app-hub/contracts";

type Kpis = FinancialReport["kpis"];
const labels = {
  paid: "Pro trả tiền",
  trial: "Trial",
  manual: "Cấp tay",
  simulated: "Mô phỏng",
  unknown: "Chưa rõ nguồn",
};
const percent = new Intl.NumberFormat("vi-VN", { style: "percent", maximumFractionDigits: 2 });
const seconds = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 3 });
const duration = (ms: number | null) => (ms === null ? "Chưa có mẫu" : seconds.format(ms / 1000) + " giây");
function Rate({ value }: { value: Kpis["activation"] }) {
  return (
    <span className="flex flex-wrap items-baseline gap-x-2">
      <strong className="font-semibold">
        {value.ratio === null ? "Chưa đủ dữ liệu" : percent.format(value.ratio)}
      </strong>
      <span className="text-muted-foreground">
        ({value.numerator}/{value.denominator})
      </span>
    </span>
  );
}

export function KpiPanel({ data: k }: { data: Kpis }) {
  const sandbox = k.environment === "sandbox";
  const through = new Date(k.cutoffExclusive - 1).toISOString().slice(0, 19).replace("T", " ");
  const rows = [
    ["Mua Pro", k.conversion, "Tài khoản có đơn đầu sau khi bắt đầu thanh toán Pro lần đầu trong kỳ."],
    [
      "Kích hoạt",
      k.activation,
      "Khách mua lần đầu có tác vụ trả phí thành công trong kỳ Pro đầu đã quan sát trọn vẹn.",
    ],
    ["Nạp sau khi thiếu", k.shortageTopup, "Người dùng Pro nạp sau lần thiếu credit trong khoảng đã chọn."],
    ["Gia hạn", k.renewal, "Kỳ đến hạn có đơn kế tiếp đã thu trên số kỳ đã rõ kết quả."],
  ] as const;
  return (
    <>
      <section className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">Hành trình Pro</h2>
          <span>{sandbox ? "Môi trường thử, dữ liệu thử" : "Môi trường thật"} / USD</span>
        </div>
        <p>Quan sát đến {through} UTC. Mỗi tỷ lệ ghi số đạt trên số đủ điều kiện.</p>
        <dl className="divide-y border-y">
          {rows.map(([title, value, note]) => (
            <div
              key={title}
              className="grid grid-cols-2 items-baseline gap-2 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,3fr)]"
            >
              <dt className="font-medium">{title}</dt>
              <dd>
                <Rate value={value} />
              </dd>
              <dd className="col-span-2 text-muted-foreground md:col-span-1">
                <span className="font-normal">{note}</span>
              </dd>
            </div>
          ))}
        </dl>
        <p>
          Kỳ đầu chưa kết thúc của {k.incomplete} khách. Thiếu thông tin kỳ đầu của {k.missingPeriod} khách. Có{" "}
          {k.paidTopupUsers} người nạp trong kỳ đã chọn.
        </p>
        <p>
          Trong {k.due} kỳ đến hạn, {k.renewal.numerator} đã gia hạn, {k.canceled} có cờ hủy cuối kỳ, {k.paymentIssues}{" "}
          có vấn đề thanh toán và {k.pending} còn chờ. Kỳ chờ chưa tính vào tỷ lệ.
        </p>
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Hiệu quả tạo nội dung</h2>
        <p>
          Thành công và hoàn credit tính trên tác vụ đã kết thúc. Thời gian từ khi tạo đến khi thành công. Số chờ kiểm
          tra theo trạng thái hiện tại.
        </p>
        {!k.services.length && <p>Chưa có tác vụ trong khoảng đã chọn.</p>}
        {k.services.map((row) => (
          <div key={row.segment} className="border-t py-3">
            <h3 className="font-semibold">
              {sandbox && row.segment === "paid" ? "Pro thanh toán thử" : labels[row.segment]} ({row.jobs} tác vụ)
            </h3>
            <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
              <div>
                <dt>Thành công</dt>
                <dd>
                  <Rate value={row.success} />
                </dd>
              </div>
              <div>
                <dt>Hoàn credit</dt>
                <dd>
                  <Rate value={row.refund} />
                </dd>
              </div>
              <div>
                <dt>Trung vị (P50)</dt>
                <dd>{duration(row.p50Ms)}</dd>
              </div>
              <div>
                <dt>Phân vị 95</dt>
                <dd>{duration(row.p95Ms)}</dd>
              </div>
              <div>
                <dt>Mẫu thời gian</dt>
                <dd>{row.samples}</dd>
              </div>
              <div>
                <dt>Chờ kiểm tra</dt>
                <dd>{row.needsReview}</dd>
              </div>
            </dl>
          </div>
        ))}
      </section>
    </>
  );
}
