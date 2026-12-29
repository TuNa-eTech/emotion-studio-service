import { formatNumber } from "@/lib/format";
import {
  AgentProbe,
  ApiError,
  ApproveModel,
  ModelApproval,
  ProbeCheck,
  type AgentModelSettings,
} from "@app-hub/contracts";
import { useContext, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiRequestError, request } from "@/lib/api";
import { base, Check, Field, Studio, useAction } from "./shared";
import { tokens } from "./agent-turns";
import { useApprovals } from "./setup";
import { hasApproval, probeResult } from "./agent-rules";
import { formatUsd } from "./usd";
const labels = { passed: "Đạt", failed: "Chưa đạt", warning: "Lưu ý", skipped: "Bỏ qua" };
export function AgentTest({
  m,
  dailyMicros,
  reservedMicros,
  simulated,
  valid,
}: {
  m: AgentModelSettings;
  dailyMicros: number;
  reservedMicros?: number;
  simulated: boolean;
  valid: boolean;
}) {
  const { app, roles } = useContext(Studio);
  const [checks, set] = useState<ProbeCheck[]>([]);
  const [phase, finish] = useState<"idle" | "running" | "done">("idle");
  const [accepted, accept] = useState(false);
  const [reason, write] = useState("");
  const action = useAction();
  const approvals = useApprovals(app);
  const matches =
    approvals.data?.filter(
      (a) => a.providerAccountId === m.providerAccountId && a.model === m.model && a.capability === "agent.chat.v1",
    ) ?? [];
  const approved = hasApproval(m, matches);
  const result = phase === "done" ? probeResult(m, checks) : "incomplete";
  const passed = result === "passed" || result === "warning";
  const insufficient = reservedMicros !== undefined && reservedMicros > dailyMicros;
  const test = async () => {
    set([]);
    finish("running");
    accept(false);
    write("");
    const input = AgentProbe.parse({ model: m, dailyMicros, requestKey: crypto.randomUUID() });
    const response = await fetch("/api/apps/" + app + "/studio/agent/tests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      redirect: "manual",
    });
    if (!response.ok || !response.body) {
      const parsed = ApiError.safeParse(await response.json().catch(() => null));
      throw new ApiRequestError(
        response.status,
        parsed.success ? parsed.data.error.message : "Không chạy được, hãy tải lại trang.",
      );
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let rest = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const parts = (rest + value).split("\n\n");
      rest = parts.pop()!;
      for (const part of parts) {
        if (!part.startsWith("data: ")) throw new Error();
        const item = JSON.parse(part.slice(6));
        if (item) {
          const step = ProbeCheck.parse(item);
          set((prev) => [...prev, step]);
        }
      }
    }
    if (rest.trim()) throw new Error();
    finish("done");
  };
  const approve = () =>
    request(
      z.array(ModelApproval),
      "POST",
      base(app) + "approvals",
      ApproveModel.parse({
        model: m.model,
        providerAccountId: m.providerAccountId,
        capability: "agent.chat.v1",
        calling: m.calling,
        approved: !approved,
        reason,
      }),
    );
  return (
    <div className="space-y-3">
      <p>
        {approved
          ? "Đã duyệt cách gọi này."
          : matches.length
            ? "Cách gọi đã thay đổi. Chạy thử và duyệt lại."
            : simulated
              ? "Mô phỏng không bắt buộc duyệt."
              : "Chưa duyệt. Hãy chạy thử trước."}
      </p>
      {reservedMicros !== undefined && (
        <p>
          Chạy thử dự phòng {formatUsd(reservedMicros)} USD từ ngân sách ngày, không trừ ví khách.
          {insufficient && " Chưa đủ ngân sách để thử."}
        </p>
      )}
      {!roles.includes("publish") && !approved && <p>Người có quyền công bố sẽ chạy thử và duyệt bản nháp.</p>}
      {roles.includes("publish") && (
        <>
          <Button
            type="button"
            disabled={
              action.busy ||
              !valid ||
              insufficient ||
              !reservedMicros ||
              !dailyMicros ||
              !m.model ||
              !m.price.inputMicros ||
              !m.price.outputMicros
            }
            onClick={() =>
              void action.run(
                test,
                "Đã nhận phản hồi chạy thử",
                simulated
                  ? "Chạy thử mô phỏng, không mất tiền?"
                  : "Dự phòng " +
                      formatUsd(reservedMicros ?? null) +
                      " USD cho tối đa 10 lần gọi, mỗi lần tối đa 2.048 token đầu ra. Phí thực tế có thể khác. Chạy thử?",
              )
            }
          >
            Chạy thử
          </Button>
          <div aria-live="polite">
            {checks.map((c) => (
              <div key={c.name} className="border-t py-2">
                <strong>
                  {c.name} · {labels[c.status]}
                </strong>
                <p>{c.note}</p>
                {c.calls > 0 && (
                  <p>
                    {formatNumber(c.ms)} ms · Phần đầu {c.firstMs === null ? "—" : formatNumber(c.firstMs)} ms ·{" "}
                    {tokens(c)} · {formatUsd(c.costMicros)} USD {c.estimated && "(ước tính)"}
                  </p>
                )}
              </div>
            ))}
          </div>
          {result === "failed" && <p role="alert">Chưa đạt. Sửa các bước lỗi trước khi thử lại.</p>}
          {phase !== "idle" && !action.busy && result === "incomplete" && (
            <p role="alert">Chưa xác nhận đủ kết quả. Kiểm tra Nhật ký trước khi thử lại để tránh tính phí thêm.</p>
          )}
          {result === "warning" && !approved && (
            <Check title="Tôi đã kiểm tra các lưu ý và phần phí ước tính" value={accepted} set={accept} />
          )}
          {(approved || passed) && (
            <>
              <Field title="Lý do duyệt hoặc thu hồi">
                <Input maxLength={500} value={reason} onChange={(e) => write(e.target.value)} />
              </Field>
              <Button
                type="button"
                variant="outline"
                disabled={
                  action.busy ||
                  !reason.trim() ||
                  (!approved && (!valid || !approvals.isSuccess || !passed || (result === "warning" && !accepted)))
                }
                onClick={() =>
                  void action.run(
                    async () => {
                      await approve();
                      write("");
                      finish("idle");
                      set([]);
                    },
                    "Đã cập nhật phê duyệt",
                    approved ? "Thu hồi cách gọi này?" : "Duyệt cách gọi này?",
                  )
                }
              >
                {approved ? "Thu hồi duyệt" : "Duyệt model"}
              </Button>
            </>
          )}
          {action.feedback}
        </>
      )}
    </div>
  );
}
