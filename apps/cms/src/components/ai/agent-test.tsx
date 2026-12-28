import { formatNumber } from "@/lib/format";
import {
  AgentProbe,
  ApiError,
  ApproveModel,
  ModelApproval,
  ProbeCheck,
  callingKey,
  type AgentModelSettings,
} from "@app-hub/contracts";
import { useContext, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiRequestError, request } from "@/lib/api";
import { base, Field, Studio, useAction } from "./shared";
import { tokens } from "./agent-turns";
import { useApprovals } from "./setup";
import { formatUsd } from "./usd";
const labels = { passed: "Đạt", failed: "Chưa đạt", warning: "Lưu ý", skipped: "Bỏ qua" };
export function AgentTest({
  m,
  dailyMicros,
  reservedMicros,
  simulated,
}: {
  m: AgentModelSettings;
  dailyMicros: number;
  reservedMicros?: number;
  simulated: boolean;
}) {
  const { app, roles } = useContext(Studio);
  const [checks, set] = useState<ProbeCheck[]>([]);
  const [complete, finish] = useState(false);
  const [reason, write] = useState("");
  const action = useAction();
  const matches =
    useApprovals(app).data?.filter(
      (a) => a.providerAccountId === m.providerAccountId && a.model === m.model && a.capability === "agent.chat.v1",
    ) ?? [];
  const approved = matches.some((a) => a.mapping === callingKey(m.calling));
  const test = async () => {
    set([]);
    finish(false);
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
        const item = JSON.parse(part.slice(6));
        if (item) {
          const step = ProbeCheck.parse(item);
          set((prev) => [...prev, step]);
        }
      }
    }
    finish(true);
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
      {roles.includes("publish") && (
        <>
          <Button
            type="button"
            disabled={
              action.busy ||
              !reservedMicros ||
              !dailyMicros ||
              !m.model ||
              !m.price.inputMicros ||
              !m.price.outputMicros
            }
            onClick={() =>
              void action.run(
                test,
                "Đã chạy thử",
                simulated
                  ? "Chạy thử mô phỏng, không mất tiền?"
                  : "Nhà cung cấp sẽ tính phí tối đa khoảng " +
                      formatUsd(reservedMicros ?? null) +
                      " USD cho tối đa 10 lần gọi, mỗi lần tối đa 2.048 token đầu ra. Chạy thử?",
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
          {(approved || complete) && (
            <>
              <Field title="Lý do duyệt hoặc thu hồi">
                <Input value={reason} onChange={(e) => write(e.target.value)} />
              </Field>
              <Button
                type="button"
                variant="outline"
                disabled={action.busy || !reason.trim() || (!approved && checks.some((c) => c.status === "failed"))}
                onClick={() =>
                  void action.run(
                    approve,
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
