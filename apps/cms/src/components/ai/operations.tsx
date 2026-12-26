import {
  AdminAiJob,
  StudioAuditEntry,
  AdjustAiJob,
  AiAccess,
  AiJobStatus,
  ResolveAiJob,
  WalletReport,
} from "@app-hub/contracts";
import { useQuery } from "@tanstack/react-query";
import { useContext, useState } from "react";
import { z } from "zod";
import { Section } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request, ApiRequestError } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { usersQuery } from "@/lib/queries";
import {
  Studio,
  useRead,
  base,
  Result,
  Num,
  Reason,
  Choice,
  Check,
  Facts,
  Field,
  grid,
  row,
  useAction,
} from "./shared";
import { operations } from "./catalog";

// Đồng bộ với MediaSafety của nhánh media, chuyển sang import khi tích hợp.
const policy = z.strictObject({
  paused: z.boolean(),
  dailyMicros: z.int().min(0).max(1e12),
  maxConcurrent: z.int().positive().max(1000),
  maxPerMinute: z.int().positive().max(1000),
  unknownCostLimitMicros: z.int().positive().max(1e12).nullable(),
});
type Policy = z.infer<typeof policy>;
function Budget({ initial }: { initial: Policy }) {
  const { app, roles } = useContext(Studio);
  const [v, set] = useState(initial);
  const action = useAction();
  const path = base(app) + "safety";
  const patch = (p: Partial<Policy>) => set({ ...v, ...p });
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const reason = new FormData(e.currentTarget).get("reason");
        const emergency = (e.nativeEvent as SubmitEvent).submitter?.id === "pause";
        const next = emergency ? { ...initial, paused: true } : v;
        void action.run(
          async () => {
            const input = policy.extend({ reason: z.string().trim().min(3).max(500) }).parse({ ...next, reason });
            const current = await request(policy, "GET", path);
            if (JSON.stringify(current) !== JSON.stringify(initial)) throw new ApiRequestError(409, "");
            await request(policy, "PUT", path, input);
          },
          "Đã lưu giới hạn",
          next.paused ? "Dừng tiếp nhận tác vụ mới?" : "Áp dụng giới hạn và cho phép nhận tác vụ mới?",
        );
      }}
    >
      <p>
        {initial.paused ? "Đang tạm dừng" : "Đang cho phép nhận tác vụ"} / Ngân sách hiện tại{" "}
        {initial.dailyMicros / 1e6} USD mỗi ngày
      </p>
      <fieldset className="space-y-4" disabled={!roles.includes("publish") || action.busy}>
        <Check title="Tạm dừng yêu cầu mới" value={v.paused} set={(paused) => patch({ paused })} />
        <div className={grid}>
          <Num
            title="Trần ngày (USD)"
            max={1e6}
            scale={1e6}
            value={v.dailyMicros}
            set={(dailyMicros) => patch({ dailyMicros })}
          />
          <Num
            title="Tác vụ đồng thời"
            min={1}
            max={1000}
            value={v.maxConcurrent}
            set={(maxConcurrent) => patch({ maxConcurrent })}
          />
          <Num
            title="Yêu cầu mỗi phút"
            min={1}
            max={1000}
            value={v.maxPerMinute}
            set={(maxPerMinute) => patch({ maxPerMinute })}
          />
        </div>
        <Check
          title="Cho phép yêu cầu chưa rõ giá vốn"
          value={v.unknownCostLimitMicros !== null}
          set={(on) => patch({ unknownCostLimitMicros: on ? NaN : null })}
        />
        {v.unknownCostLimitMicros !== null && (
          <Num
            title="Giới hạn mỗi lần chưa rõ vốn (USD)"
            min={0.000001}
            max={1e6}
            scale={1e6}
            value={v.unknownCostLimitMicros}
            set={(unknownCostLimitMicros) => patch({ unknownCostLimitMicros })}
          />
        )}
        <Reason />
        <p>Nhập tối thiểu 3 ký tự. Dừng khẩn cấp giữ nguyên giới hạn đã lưu.</p>
        <div className={row}>
          <Button>Lưu giới hạn</Button>
          {!initial.paused && (
            <Button id="pause" formNoValidate variant="destructive">
              Dừng khẩn cấp
            </Button>
          )}
        </div>
      </fieldset>
      {action.feedback}
    </form>
  );
}
export function Safety() {
  const { app } = useContext(Studio);
  const q = useRead(app, "safety", policy);
  return (
    <Section title="An toàn và ngân sách">
      <Result query={q}>{(v) => <Budget initial={v} key={q.dataUpdatedAt} />}</Result>
    </Section>
  );
}
function Access({ id }: { id: string }) {
  const { app } = useContext(Studio);
  const q = useRead(app, "users/" + encodeURIComponent(id) + "/access", AiAccess);
  return (
    <Result query={q}>
      {(a) => (
        <>
          <Facts
            items={{
              Gói: a.plan,
              "Dịch vụ": a.enabled ? "Bật" : "Tắt",
              "Khả dụng": a.availableCredits,
              "Trong kỳ": a.periodCredits,
              "Nạp thêm": a.topUpCredits,
              "Cấp tay": a.manualCredits,
              "Đang giữ": a.heldCredits,
              "Đã khóa": a.lockedCredits,
              "Hết hạn": a.expiredCredits,
              "Kết thúc kỳ": formatDate(a.periodEnd),
            }}
          />
          {a.quotas.map((x) => (
            <p key={x.kind}>
              {{ image: "Ảnh", audio: "Âm thanh", video: "Video" }[x.kind]} / dùng {x.used}/{x.limit}, giữ {x.held}, đặt
              lại {formatDate(x.resetsAt)}
            </p>
          ))}
        </>
      )}
    </Result>
  );
}
export function Wallet() {
  const { app } = useContext(Studio);
  const users = useQuery(usersQuery);
  const [user, pick] = useState("");
  const [pages, set] = useState<string[]>([]);
  const after = pages.at(-1);
  const audit = useQuery({
    queryKey: ["studio", app, "wallets", after],
    queryFn: () => request(WalletReport, "POST", base(app) + "wallets/audit", { after, limit: 100 }),
    retry: false,
  });
  return (
    <>
      <Section title="Tra cứu ví">
        <Result query={users}>
          {(list) =>
            list.length ? (
              <Choice
                title="Tài khoản"
                value={user}
                set={pick}
                options={{ "": "Chọn người dùng", ...Object.fromEntries(list.map((u) => [u.id, u.email])) }}
              />
            ) : (
              "Chưa có tài khoản."
            )
          }
        </Result>
        {user && <Access id={user} />}
      </Section>
      <Section title="Đối chiếu sổ theo từng nhóm ví">
        <Result query={audit}>
          {(a) => (
            <>
              <Facts
                items={{
                  "Số ví": a.accounts,
                  "Số dư": a.balance,
                  "Tổng sổ": a.ledger,
                  Giữ: a.held,
                  "Bút toán": a.entries,
                  "Sai lệch": a.exceptions.length,
                }}
              />
              {a.exceptions.map((x) => (
                <p key={x.accountId}>
                  {x.accountId} / {x.issues.join(", ")}
                </p>
              ))}
              <div className={row}>
                <Button variant="outline" disabled={!pages.length} onClick={() => set(pages.slice(0, -1))}>
                  Nhóm trước
                </Button>
                <Button variant="outline" disabled={!a.next} onClick={() => a.next && set([...pages, a.next])}>
                  Nhóm sau
                </Button>
                <Button variant="outline" onClick={() => void audit.refetch()}>
                  Đối chiếu lại
                </Button>
              </div>
            </>
          )}
        </Result>
      </Section>
    </>
  );
}
const states: Record<AiJobStatus, string> = {
  queued: "Đang chờ",
  running: "Đang chạy",
  needs_review: "Cần kiểm tra",
  failed: "Thất bại",
  succeeded: "Thành công",
};
function Review({ j }: { j: AdminAiJob }) {
  const { app } = useContext(Studio);
  const [requestKey] = useState(() => crypto.randomUUID());
  const action = useAction();
  const review = j.status === "needs_review";
  const [outcome, select] = useState<"" | "unbilled" | "billed_failure">("");
  if (!j.version || (!review && !j.chargedCredits)) return null;
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const reason = data.get("reason");
        const amount = Number(data.get("amount"));
        const message = review
          ? outcome === "unbilled"
            ? "Xác nhận không tính phí và hoàn đủ"
            : "Xác nhận có phí, hoàn theo tỷ lệ " + j.refundPercent + "%"
          : "Hoàn thêm " + amount + " credit";
        void action.run(
          () =>
            request(
              AdminAiJob,
              "POST",
              base(app) + "jobs/" + j.id + (review ? "/resolve" : "/adjustments"),
              review ? ResolveAiJob.parse({ outcome, reason }) : AdjustAiJob.parse({ requestKey, amount, reason }),
            ),
          "Đã cập nhật tác vụ",
          message + " cho tác vụ " + j.id + "?",
        );
      }}
    >
      {review ? (
        <Choice
          title="Kết luận theo bằng chứng"
          value={outcome}
          set={select}
          options={{
            "": "Chưa kết luận",
            unbilled: "Nhà cung cấp không tính phí",
            billed_failure: "Đã tính phí nhưng không giao được",
          }}
        />
      ) : (
        <Field title="Số credit hoàn thêm">
          <Input name="amount" type="number" required min={1} max={j.chargedCredits ?? 0} />
        </Field>
      )}
      <Reason />
      <Button disabled={action.busy}>{review ? "Ghi kết luận" : "Hoàn sau thu"}</Button>
      {action.feedback}
    </form>
  );
}
export function Jobs() {
  const { app, roles } = useContext(Studio);
  const [status, select] = useState<AiJobStatus | "">("needs_review");
  const [term, search] = useState("");
  const audit = useRead(app, "audit", z.array(StudioAuditEntry));
  const q = useRead(app, "jobs" + (status ? "?status=" + status : ""), z.array(AdminAiJob));
  return (
    <Section title="Tác vụ và đối soát">
      <div className={row}>
        <Choice title="Trạng thái" value={status} set={select} options={{ "": "Tất cả (200 gần nhất)", ...states }} />
        <Field title="Lọc theo email hoặc mã">
          <Input type="search" value={term} onChange={(e) => search(e.target.value)} />
        </Field>
        <Button
          variant="outline"
          onClick={() => {
            void q.refetch();
            void audit.refetch();
          }}
        >
          Kiểm tra lại
        </Button>
      </div>
      <Result query={q}>
        {(items) => {
          const list = items.filter((j) =>
            [j.user.email, j.id, j.providerRequestId].some((v) => v?.toLowerCase().includes(term.trim().toLowerCase())),
          );
          return list.length
            ? list.map((j) => (
                <details key={j.id + j.status + j.chargedCredits} className="space-y-4 border-t">
                  <summary>
                    {states[j.status]} / {operations[j.capability as keyof typeof operations] ?? j.capability} /{" "}
                    {formatDate(j.createdAt)} / {j.user.email}
                  </summary>
                  <Facts
                    items={{
                      "Mã tác vụ": j.id,
                      "Nhà cung cấp": j.provider,
                      "Mã đối chiếu": j.providerRequestId,
                      "Kết nối": j.providerAccountId,
                      Model: j.model,
                      "Chất lượng": j.quality,
                      "Phiên bản": j.version,
                      "Kết thúc": formatDate(j.finishedAt),
                      "Giữ ban đầu": j.heldCredits,
                      "Thu ròng": j.chargedCredits,
                      "Đã hoàn": j.refundedCredits,
                      "Tỷ lệ hoàn (%)": j.refundPercent,
                      Lỗi: j.error ?? "Chưa có",
                    }}
                  />
                  <Result query={audit}>
                    {(events) =>
                      events
                        .filter((a) => a.subject === j.id)
                        .map((a) => (
                          <p key={a.id}>
                            {formatDate(a.createdAt)} / {a.actor} / {a.reason}
                          </p>
                        ))
                    }
                  </Result>
                  {j.status === "needs_review" && (
                    <p>Chỉ kết luận khi có bằng chứng tính phí. Nếu chưa rõ, giữ tác vụ ở trạng thái cần kiểm tra.</p>
                  )}
                  {roles.includes("review") && <Review j={j} />}
                </details>
              ))
            : "Không có tác vụ trong nhóm này. Chọn trạng thái khác để tra cứu.";
        }}
      </Result>
    </Section>
  );
}
