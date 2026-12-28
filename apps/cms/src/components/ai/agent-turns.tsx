import { providerStatusNote, TurnPage, type AgentUsage } from "@app-hub/contracts";
import { useQuery } from "@tanstack/react-query";
import { useContext, useState } from "react";
import { Section } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request } from "@/lib/api";
import { formatDate, formatNumber } from "@/lib/format";
import { Choice, Field, grid, row, Studio, Result, Facts } from "./shared";
import { Review } from "./operations";
import { formatUsd } from "./usd";

const failures = {
  provider_busy: "Dịch vụ đang bận",
  provider_failed: "Không nhận được câu trả lời hợp lệ",
  provider_timeout: "Quá thời gian chờ",
  closed: "Lượt đã dừng",
  context_too_long: "Nội dung quá dài",
  filtered: "Nội dung bị từ chối",
};
const features = { chat: "Trò chuyện", dna: "DNA", brand: "Thương hiệu" };
const states = { open: "Đang mở", closing: "Đang chốt", settled: "Đã quyết toán" };
const outcomes = { completed: "Hoàn tất", stopped: "Đã dừng", failed: "Lỗi" };
export const tokens = (u: AgentUsage) =>
  formatNumber(u.inputTokens) +
  " vào · " +
  formatNumber(u.cachedTokens) +
  " dùng lại · " +
  formatNumber(u.outputTokens) +
  " ra";
export function AgentTurns() {
  const { app, roles } = useContext(Studio);
  const [filters, set] = useState({ person: "", model: "", feature: "", state: "", estimated: "" });
  const [page, go] = useState(1);
  const change = (k: keyof typeof filters) => (s: string) => {
    set({ ...filters, [k]: s });
    go(1);
  };
  const params = new URLSearchParams({ page: String(page) });
  for (const [k, v] of Object.entries(filters)) if (v) params.set(k, v);
  const q = useQuery({
    queryKey: ["studio", app, "turns", filters, page],
    queryFn: () => request(TurnPage, "GET", "/apps/" + app + "/studio/agent/turns?" + params),
  });
  return (
    <Section title="Tin nhắn Emotion">
      <div className={grid}>
        <Field title="Email hoặc mã người dùng">
          <Input value={filters.person} onChange={(e) => change("person")(e.target.value)} />
        </Field>
        <Field title="Tên hoặc mã model">
          <Input value={filters.model} onChange={(e) => change("model")(e.target.value)} />
        </Field>
        <Choice title="Trạng thái" options={{ "": "Tất cả", ...states }} value={filters.state} set={change("state")} />
        <Choice
          title="Tính năng"
          options={{ "": "Tất cả", ...features }}
          value={filters.feature}
          set={change("feature")}
        />
        <Choice
          title="Thu theo ước tính"
          options={{ "": "Tất cả", yes: "Có", no: "Không" }}
          value={filters.estimated}
          set={change("estimated")}
        />
      </div>
      <Result query={q}>
        {({ items, more }) => (
          <>
            {!items.length && <p>Chưa có tin nhắn phù hợp.</p>}
            {items.map((t) => (
              <article key={t.id} className="space-y-3 border-t py-4">
                <strong>
                  {formatDate(t.createdAt)} · {t.email} · {features[t.feature]} · {t.name}
                </strong>
                <Facts
                  items={{
                    "Trạng thái": states[t.state],
                    "Kết thúc": t.outcome ? outcomes[t.outcome] : "—",
                    "Số lần gọi": t.calls.length,
                    Token: tokens(t),
                    "Chi phí": formatUsd(t.costMicros) + " USD",
                    Credit:
                      formatNumber(t.heldCredits) +
                      " đang giữ · " +
                      formatNumber(t.chargedCredits ?? 0) +
                      " đã thu · " +
                      formatNumber(t.adjustedCredits) +
                      " đã hoàn",
                  }}
                />
                <details>
                  <summary>Chi tiết và hoàn credit</summary>
                  <p>{t.id}</p>
                  {t.calls.map((c) => (
                    <div key={c.ordinal} className="border-t py-2">
                      <b>
                        Lần {c.ordinal} · {{ done: "Xong", failed: "Lỗi", running: "Đang chạy" }[c.status]}
                      </b>
                      <p>
                        {tokens(c)} · {formatUsd(c.costMicros)} USD ·{" "}
                        {c.httpStatus && c.httpStatus >= 400 && c.httpStatus < 500
                          ? "Bị từ chối"
                          : c.estimated
                            ? "Ước tính"
                            : "Có số liệu"}{" "}
                        · {c.billed ? "Tính phí" : c.status === "running" ? "Đang xử lý" : "Không tính phí"}
                      </p>
                      <p>
                        {formatNumber(c.durationMs)} ms · Mã yêu cầu {c.providerRequestId ?? "—"}{" "}
                        {c.httpStatus && " · HTTP " + c.httpStatus}
                      </p>
                      {c.failure && (
                        <p>
                          {c.failure === "context_too_long"
                            ? failures[c.failure]
                            : c.httpStatus && c.httpStatus >= 300
                              ? providerStatusNote(c.httpStatus)
                              : failures[c.failure]}
                        </p>
                      )}
                    </div>
                  ))}
                  {roles.includes("review") && t.chargedCredits !== null && t.chargedCredits > t.adjustedCredits && (
                    <>
                      <p>
                        Hoàn tối đa {formatNumber(t.chargedCredits - t.adjustedCredits)} credit. Không trả lại lượt
                        Trial.
                      </p>
                      <Review
                        agent
                        key={t.adjustedCredits}
                        j={{ id: t.id, status: "succeeded", chargedCredits: t.chargedCredits - t.adjustedCredits }}
                      />
                    </>
                  )}
                </details>
              </article>
            ))}
            <div className={row}>
              <Button disabled={page === 1} variant="outline" onClick={() => go(page - 1)}>
                Trang trước
              </Button>
              Trang {page}
              <Button disabled={!more} variant="outline" onClick={() => go(page + 1)}>
                Trang sau
              </Button>
            </div>
          </>
        )}
      </Result>
    </Section>
  );
}
